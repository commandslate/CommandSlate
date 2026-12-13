// The thread's own outward tools (pr1): `push_branches` pushes its branches,
// `open_pull_requests` opens a pull or merge request per repo for the pane's
// thread, and `merge_pull_requests` merges them in the order given. Each goes through the pane's `slatectl` channel (`thread push`,
// `thread request open` / `thread request merge`)
// for the thread's own id, so the engine runs it as it does for the CLI: the
// operator approves a card in the app first, showing what will happen, unless
// the thread is on Auto-push and the operator typed the ask (ship1, decided by
// the engine from the turn, never here). The agent never pushes or merges itself; a teammate has its own
// `open_pull_request` for the threads it started (`builder.rs`).

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{error_json, json_out, opt_str, own_thread_record, Answer};
use crate::slatectl_catalog::PANE_DIR_ENV;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 3] = ["push_branches", "open_pull_requests", "merge_pull_requests"];

/// How long a call waits: for the operator's answer (the engine gives them
/// ten minutes) and, for an open, the pushes after it. A merge plan answers
/// on the yes and merges in the background.
const OPEN_TIMEOUT_MS: i64 = 11 * 60 * 1000;
const MERGE_TIMEOUT_MS: i64 = 11 * 60 * 1000;

pub fn definition(ctx: &Ctx, name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "push_branches" => (
            tool_text!("push_branches"),
            json!({
                "type": "object",
                "properties": {
                    "repo": {"type": "string", "description": "Only this repo, by folder name. Leave out for every repo of the thread with new commits."},
                },
            }),
        ),
        "open_pull_requests" => (
            tool_text!("open_pull_requests"),
            json!({
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "The requests' title; the thread's title when left out."},
                    "body": {"type": "string", "description": "The description: what changed and how it was tested. The thread's report when left out."},
                    "repo": {"type": "string", "description": "Only this repo, by folder name. Leave out for every repo the thread changed."},
                    "into": {"type": "string", "description": "The branch the requests target; each repo's base when left out."},
                    "draft": {"type": "boolean", "description": "Open them as drafts."},
                },
            }),
        ),
        "merge_pull_requests" => (
            tool_text!("merge_pull_requests"),
            json!({
                "type": "object",
                "properties": {
                    "order": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "description": "The repos whose requests to merge, by folder name, in the order agreed with the operator (or, on Auto-push with merges, the order you chose and stated).",
                    },
                    "method": {"type": "string", "enum": ["squash", "merge", "rebase"], "description": "How each is merged; squash when left out."},
                },
                "required": ["order"],
            }),
        ),
        _ => return None,
    };
    let description = format!("{description}\n\n{}", ship_mode(ctx));
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// ship1: the thread's shipping setting as the tools are listed, so the
/// agent says what will happen; a sub-thread's is its coordinator's. The
/// agent reads it, and only the operator's chip changes it.
fn ship_mode(ctx: &Ctx) -> String {
    let id = own_thread_record(ctx).and_then(|r| r.get("id").and_then(Value::as_str).map(String::from)).unwrap_or_default();
    let all: Vec<Value> = super::tools::records(ctx.workspace_root_dir()).into_iter().map(Value::Object).collect();
    crate::thread_brief::ship_rule_for(crate::threads::Ship::of_thread(&all, &id))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let mut asked = Map::new();
    let (command, timeout) = match name {
        "push_branches" => {
            match opt_str(args, "repo") {
                Ok(Some(v)) if !v.trim().is_empty() => {
                    asked.insert("repo".into(), json!(v.trim()));
                }
                Ok(_) => {}
                Err(e) => return Answer::Thrown(e),
            }
            ("thread.push", OPEN_TIMEOUT_MS)
        }
        "open_pull_requests" => {
            for key in ["title", "body", "repo", "into"] {
                match opt_str(args, key) {
                    Ok(Some(v)) if !v.trim().is_empty() => {
                        asked.insert(key.into(), json!(v.trim()));
                    }
                    Ok(_) => {}
                    Err(e) => return Answer::Thrown(e),
                }
            }
            if args.get("draft").and_then(Value::as_bool) == Some(true) {
                asked.insert("draft".into(), json!(true));
            }
            ("thread.request.open", OPEN_TIMEOUT_MS)
        }
        "merge_pull_requests" => {
            let order: Vec<&str> = args
                .get("order")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::trim).filter(|r| !r.is_empty()).collect())
                .unwrap_or_default();
            if order.is_empty() {
                return Answer::Failed(error_json("Give the order: the repos whose requests to merge, first to last, as agreed with the operator."));
            }
            asked.insert("repo".into(), json!(order));
            match opt_str(args, "method") {
                Ok(Some(m)) if !m.trim().is_empty() => {
                    asked.insert("method".into(), json!(m.trim()));
                }
                Ok(_) => {}
                Err(e) => return Answer::Thrown(e),
            }
            ("thread.request.merge", MERGE_TIMEOUT_MS)
        }
        _ => return Answer::Rpc(-32602, format!("Unknown tool: {name}")),
    };
    let Some(id) = own_thread_record(ctx).and_then(|r| r.get("id").and_then(Value::as_str).map(String::from)) else {
        return Answer::Failed(error_json("This pane has no CommandSlate thread, so it has no requests to open or merge."));
    };
    let Some(dir) = pane_dir(ctx) else {
        return Answer::Failed(error_json("This pane has no CommandSlate channel; start the thread's chat again."));
    };
    asked.insert("id".into(), json!(id));
    let (status, text, data) = crate::slatectl::ask(&ctx.data_root(), &dir, command, asked, ctx.cwd(), timeout);
    let body = json!({"status": status, "summary": text, "data": Value::Object(data)});
    if status == "ok" {
        Answer::Text(json_out(body))
    } else {
        Answer::Failed(json_out(body))
    }
}

/// The pane's `slatectl` channel: the one its chat was given, else its pane directory.
pub(super) fn pane_dir(ctx: &Ctx) -> Option<String> {
    let given = ctx.env(PANE_DIR_ENV).map(str::trim).filter(|d| !d.is_empty()).map(String::from);
    given.or_else(|| ctx.pane_id().map(|id| ctx.pane_dir(id)))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn ctx(env: &[(&str, &str)]) -> Ctx {
        let env: HashMap<String, String> = env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        Ctx::new(env, std::env::temp_dir().to_string_lossy().into_owned())
    }

    fn names(ctx: &Ctx) -> Vec<String> {
        super::super::tools::list(ctx).iter().filter_map(|t| t["name"].as_str().map(String::from)).collect()
    }

    #[test]
    fn a_threads_agent_is_offered_both_and_a_teammate_neither() {
        let agent = names(&ctx(&[]));
        assert!(NAMES.iter().all(|n| agent.contains(&n.to_string())), "{agent:?}");
        let teammate = names(&ctx(&[("WORKSPACE_ROLE", "teammate")]));
        assert!(NAMES.iter().all(|n| !teammate.contains(&n.to_string())), "{teammate:?}");
    }

    #[test]
    fn a_teammate_cannot_call_them_by_name() {
        let teammate = ctx(&[("WORKSPACE_ROLE", "teammate")]);
        for name in NAMES {
            let reply = super::super::tools::dispatch(&teammate, Some(name), &Map::new()).into_reply().unwrap();
            assert_eq!(reply["isError"], json!(true), "{reply}");
            assert!(reply["content"][0]["text"].as_str().unwrap().contains("only available to a thread's own agent"), "{reply}");
        }
    }

    #[test]
    fn a_merge_needs_an_order_and_nothing_goes_without_a_thread() {
        let agent = ctx(&[]);
        let reply = call(&agent, "merge_pull_requests", &Map::new()).into_reply().unwrap();
        assert!(reply["content"][0]["text"].as_str().unwrap().contains("Give the order"), "{reply}");
        let mut args = Map::new();
        args.insert("order".into(), json!(["infra", "gateway"]));
        let reply = call(&agent, "merge_pull_requests", &args).into_reply().unwrap();
        assert_eq!(reply["isError"], json!(true));
        assert!(reply["content"][0]["text"].as_str().unwrap().contains("no CommandSlate thread"), "{reply}");
    }
}
