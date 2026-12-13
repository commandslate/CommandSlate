//! `AskUserQuestion` and `ExitPlanMode` when a chat the engine runs puts them
//! to its permission prompt rather than to the ask hook (no CommandSlateMCP
//! was found, or the hook let one through). Each opens the operator's question in the
//! chat's pane, never a tool approval, and the answer goes back as the
//! hook's would.

use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use crate::questions::{self, Answer, Choice};

/// The chat shows "Answered" for a deny that
/// opens with it.
pub const ANSWERED_PREFIX: &str = "The operator answered via the CommandSlate dialog";

const QUESTIONS_OFF: &str = "Operator questions are turned off for this board. Do not ask; \
decide with your own best judgment and continue, noting the decision in your report.";

const PLAN_NOT_APPROVED: &str = "The operator did not approve the plan (no response in the \
CommandSlate dialog). Continue in plan mode; refine the plan or try again later.";

const BUSY: &str = "Another operator prompt is pending; try again.";

const DECLINED: &str = "The operator declined this.";

const POLL: Duration = Duration::from_millis(500);

/// The tools this module answers.
pub fn handles(tool: &str) -> bool {
    matches!(tool, "AskUserQuestion" | "ExitPlanMode")
}

/// What the harness is told.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Deny(String),
}

/// One question to put up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asking {
    pub question: String,
    pub multi: bool,
    pub choices: Vec<Choice>,
    pub kind: &'static str,
}

/// What a request needs: settled already, or questions to ask in turn.
#[derive(Debug, PartialEq, Eq)]
pub enum Plan {
    Decided(Decision),
    Ask(Vec<Asking>),
}

/// Malformed options are dropped, so a
/// question with none is free text.
fn questions_of(input: &Value) -> Vec<Asking> {
    let Some(list) = input.get("questions").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|raw| {
            let question = raw.get("question")?.as_str()?.trim();
            if question.is_empty() {
                return None;
            }
            let choices = raw
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|o| {
                    let label = o.get("label")?.as_str()?.trim();
                    let description = o.get("description").and_then(Value::as_str).map(str::trim);
                    (!label.is_empty()).then(|| Choice::new(label, description.filter(|d| !d.is_empty())))
                })
                .collect();
            Some(Asking { question: question.into(), multi: raw.get("multiSelect") == Some(&Value::Bool(true)), choices, kind: "question" })
        })
        .collect()
}

fn plan_choices() -> Vec<Choice> {
    vec![
        Choice::new("Approve plan", Some("Exit plan mode and start implementing.")),
        Choice::new("Revise plan", Some("Stay in plan mode; add guidance in the text box.")),
    ]
}

/// What [tool] needs, under the workspace's settings: questions off deny an
/// `AskUserQuestion`; `ExitPlanMode` is a plan approval while plan approval
/// is intercepted, else a yes or no unless the chat runs with full access.
pub fn plan(tool: &str, input: &Value, allow_questions: bool, intercept_plans: bool, full_access: bool) -> Plan {
    match tool {
        "AskUserQuestion" => {
            let asked = questions_of(input);
            if asked.is_empty() {
                Plan::Decided(Decision::Allow)
            } else if !allow_questions {
                Plan::Decided(Decision::Deny(QUESTIONS_OFF.into()))
            } else {
                Plan::Ask(asked)
            }
        }
        "ExitPlanMode" if intercept_plans => {
            Plan::Ask(vec![Asking { question: "Approve this plan?".into(), multi: false, choices: plan_choices(), kind: "plan-approval" }])
        }
        "ExitPlanMode" if full_access => Plan::Decided(Decision::Allow),
        _ => Plan::Ask(vec![Asking {
            question: format!("Allow the agent to use the tool \"{tool}\"?"),
            multi: false,
            choices: vec![Choice::new("Allow", None), Choice::new("Deny", None)],
            kind: "permission",
        }]),
    }
}

fn reason_line(question: &str, answer: &Answer) -> String {
    match answer {
        Answer::Answered { selected, free_text } => {
            let mut parts = Vec::new();
            if !selected.is_empty() {
                parts.push(format!("selected: {}", selected.join("; ")));
            }
            if let Some(text) = free_text {
                parts.push(format!("free text: {text}"));
            }
            let said = if parts.is_empty() { "no selection".to_string() } else { parts.join("; ") };
            format!("Q: {question} -> {said}")
        }
        Answer::Dismissed => format!(
            "Q: {question} -> the operator saw this and declined to choose; \
proceed with your own best judgment and note it in your report."
        ),
        Answer::Timeout => format!(
            "Q: {question} -> the operator did not answer in time; proceed \
with your own best judgment and note the unanswered question in your report."
        ),
        Answer::Busy => format!(
            "Q: {question} -> another question is already pending for this \
pane; proceed with your own best judgment."
        ),
    }
}

/// The decision once every question in [answers] is settled.
pub fn decide(answers: &[(Asking, Answer)]) -> Decision {
    let Some((first, answer)) = answers.first() else {
        return Decision::Allow;
    };
    match first.kind {
        "plan-approval" => match answer {
            Answer::Answered { selected, .. } if selected.iter().any(|s| s == "Approve plan") => Decision::Allow,
            Answer::Answered { free_text, .. } => Decision::Deny(match free_text {
                Some(guidance) => format!("The operator asked for plan revisions via CommandSlate: {guidance}"),
                None => "The operator asked for plan revisions via CommandSlate.".into(),
            }),
            Answer::Busy => Decision::Deny(BUSY.into()),
            _ => Decision::Deny(PLAN_NOT_APPROVED.into()),
        },
        "permission" => match answer {
            Answer::Answered { selected, .. } if selected.iter().any(|s| s == "Allow") => Decision::Allow,
            Answer::Busy => Decision::Deny(BUSY.into()),
            _ => Decision::Deny(DECLINED.into()),
        },
        _ => {
            let lines: Vec<String> = answers.iter().map(|(q, a)| reason_line(&q.question, a)).collect();
            Decision::Deny(format!("{ANSWERED_PREFIX} (do not re-ask in the terminal). {}", lines.join(" | ")))
        }
    }
}

/// `ToolStepVM.operatorAnswers`: the operator's answers a step's deny
/// carries, each `{question, answer, kind}`: a `choice` per option picked,
/// the operator's own `text`, or `dismissed` / `timeout` when they did not
/// choose. Empty when the step is not one.
pub fn answers(result: &str) -> Vec<Value> {
    let Some(body) = result.strip_prefix(ANSWERED_PREFIX) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for part in body.split(" | ") {
        let Some(at) = part.find("Q: ") else { continue };
        let Some((question, said)) = part[at + 3..].split_once(" -> ") else { continue };
        let (question, said) = (question.trim(), said.trim());
        if question.is_empty() || said.is_empty() {
            continue;
        }
        let (choices, text) = if let Some(rest) = said.strip_prefix("selected: ") {
            match rest.split_once("; free text: ") {
                Some((picked, text)) => (Some(picked), Some(text)),
                None => (Some(rest), None),
            }
        } else if let Some(text) = said.strip_prefix("free text: ") {
            (None, Some(text))
        } else {
            let kind = if said.contains("did not answer in time") { "timeout" } else { "dismissed" };
            out.push(answer(question, said, kind));
            continue;
        };
        let picked = choices.into_iter().flat_map(|c| c.split("; ")).map(|c| (c, "choice"));
        out.extend(picked.chain(text.map(|t| (t, "text"))).filter(|(a, _)| !a.trim().is_empty()).map(|(a, kind)| answer(question, a.trim(), kind)));
    }
    out
}

/// [answers] for the board's own `ask_operator`, whose result is the JSON
/// the tool returns: each choice the operator picked, then their free text,
/// under [question]; or one `dismissed`, `timeout` (with its
/// `timeoutSeconds`) or `off` (questions are turned off) when nothing was
/// picked. Empty for a busy pane or a result that is not one.
pub fn ask_operator_answers(question: &str, result: &str) -> Vec<Value> {
    let Ok(Value::Object(body)) = serde_json::from_str::<Value>(result.trim()) else {
        return Vec::new();
    };
    let summary = body.get("summary").and_then(Value::as_str).unwrap_or_default();
    match body.get("status").and_then(Value::as_str) {
        Some("answered") => {}
        Some("dismissed") => return vec![answer(question, summary, "dismissed")],
        Some("questions_off") => return vec![answer(question, summary, "off")],
        Some("timeout") => {
            let mut out = answer(question, summary, "timeout");
            if let Some(seconds) = body.get("timeoutSeconds").filter(|s| s.is_number()) {
                out["timeoutSeconds"] = seconds.clone();
            }
            return vec![out];
        }
        _ => return Vec::new(),
    }
    let selected = body.get("selected").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(|c| (c, "choice"));
    let free_text = body.get("freeText").and_then(Value::as_str).map(|t| (t, "text"));
    selected.chain(free_text).map(|(a, kind)| (a.trim(), kind)).filter(|(a, _)| !a.is_empty()).map(|(a, kind)| answer(question, a, kind)).collect()
}

/// `ToolStepVM.operatorAsked`: what an `AskUserQuestion` or the board's
/// `ask_operator` put to the operator, read from its arguments, each
/// `{question, multi, options: [{label, description?}], tag?}`, the tag
/// `ask_operator`'s own `kind` when it is not the plain "question". None for
/// any other step.
pub fn asked(tool: &str, args: &serde_json::Map<String, Value>) -> Option<Value> {
    let tag = args.get("kind").and_then(Value::as_str).map(str::trim).filter(|k| !k.is_empty() && !k.eq_ignore_ascii_case("question"));
    let asking = if tool.eq_ignore_ascii_case("AskUserQuestion") {
        questions_of(&Value::Object(args.clone()))
    } else if tool.contains("commandslate-mcp") && tool.ends_with("__ask_operator") {
        let question = args.get("question").and_then(Value::as_str).map(str::trim).filter(|q| !q.is_empty())?;
        let input = serde_json::json!({"questions": [{
            "question": question,
            "multiSelect": args.get("mode").and_then(Value::as_str) == Some("multi"),
            "options": args.get("options").cloned().unwrap_or(Value::Null),
        }]});
        questions_of(&input)
    } else {
        return None;
    };
    let shown: Vec<Value> = asking
        .iter()
        .map(|a| {
            let options: Vec<Value> = a
                .choices
                .iter()
                .map(|c| match &c.description {
                    Some(d) => serde_json::json!({"label": c.label, "description": d}),
                    None => serde_json::json!({"label": c.label}),
                })
                .collect();
            let mut shown = serde_json::json!({"question": a.question, "multi": a.multi, "options": options});
            if let Some(tag) = tag.filter(|_| tool.ends_with("__ask_operator")) {
                shown["tag"] = tag.into();
            }
            shown
        })
        .collect();
    (!shown.is_empty()).then(|| Value::Array(shown))
}

fn answer(question: &str, answer: &str, kind: &str) -> Value {
    serde_json::json!({"question": question, "answer": answer, "kind": kind})
}

/// Puts [asking] up in [pane] and waits for its answer, its window to
/// close, or [gone]; one already waiting there is not interleaved with.
/// When [gone] (the turn was stopped or the chat ended) it is dismissed, so
/// it does not stay up for nobody.
fn round_trip(pane: &Path, asking: &Asking, timeout_seconds: i64, gone: &dyn Fn() -> bool) -> Answer {
    let now = questions::now_ms;
    if questions::pending_request(pane, now()).is_some() {
        return Answer::Busy;
    }
    let Ok(request) = questions::ask(pane, &asking.question, asking.multi, &asking.choices, timeout_seconds, asking.kind, now()) else {
        return Answer::Busy;
    };
    let deadline = now() + timeout_seconds * 1000;
    while now() < deadline {
        if let Some(answer) = questions::answered(pane, &request) {
            return answer;
        }
        if gone() {
            let _ = questions::answer(pane, &request, true, &[], "", now());
            return Answer::Dismissed;
        }
        std::thread::sleep(POLL);
    }
    Answer::Timeout
}

/// The whole of it for one request: blocking, so run off the async workers.
pub fn settle(workspace_dir: &Path, pane: &Path, tool: &str, input: &Value, full_access: bool, gone: &dyn Fn() -> bool) -> Decision {
    let settings = crate::workspace_settings::snapshot(workspace_dir);
    let allow_questions = settings.get("allow_operator_questions").and_then(Value::as_bool).unwrap_or(true);
    let intercept_plans = crate::workspace_settings::intercepts_plan_approval(workspace_dir);
    let asked = match plan(tool, input, allow_questions, intercept_plans, full_access) {
        Plan::Decided(decision) => return decision,
        Plan::Ask(asked) => asked,
    };
    let timeout = crate::workspace_settings::question_timeout_seconds(workspace_dir).unwrap_or(600);
    let mut answers = Vec::new();
    for asking in asked {
        let answer = round_trip(pane, &asking, timeout, gone);
        let stop = matches!(answer, Answer::Dismissed) && gone();
        answers.push((asking, answer));
        if stop {
            break;
        }
    }
    decide(&answers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    fn input() -> Value {
        json!({"questions": [
            {"question": "Which database?", "options": [{"label": "Postgres", "description": "the usual"}, {"label": " "}]},
            {"question": "Which parts?", "multiSelect": true, "options": [{"label": "API"}, {"label": "UI"}]},
        ]})
    }

    #[test]
    fn a_question_is_asked_unless_questions_are_off() {
        let Plan::Ask(asked) = plan("AskUserQuestion", &input(), true, false, false) else {
            panic!("not asked");
        };
        assert_eq!(asked.len(), 2);
        assert_eq!(asked[0].choices, [Choice::new("Postgres", Some("the usual"))]);
        assert!(asked[1].multi && asked[1].kind == "question");
        assert_eq!(plan("AskUserQuestion", &input(), false, false, false), Plan::Decided(Decision::Deny(QUESTIONS_OFF.into())));
        assert_eq!(plan("AskUserQuestion", &json!({}), true, false, false), Plan::Decided(Decision::Allow));
    }

    #[test]
    fn leaving_plan_mode_is_a_plan_approval_only_while_intercepted() {
        let Plan::Ask(asked) = plan("ExitPlanMode", &json!({"plan": "p"}), true, true, true) else {
            panic!("not asked");
        };
        assert_eq!(asked[0].kind, "plan-approval");
        assert_eq!(plan("ExitPlanMode", &json!({}), true, false, true), Plan::Decided(Decision::Allow));
        let Plan::Ask(asked) = plan("ExitPlanMode", &json!({}), true, false, false) else {
            panic!("not asked");
        };
        assert_eq!(asked[0].kind, "permission");
    }

    #[test]
    fn answers_go_back_as_the_hooks_do() {
        let Plan::Ask(asked) = plan("AskUserQuestion", &input(), true, false, false) else {
            panic!();
        };
        let answers =
            vec![(asked[0].clone(), Answer::Answered { selected: vec!["Postgres".into()], free_text: None }), (asked[1].clone(), Answer::Dismissed)];
        let Decision::Deny(why) = decide(&answers) else { panic!("allowed") };
        assert!(why.starts_with(ANSWERED_PREFIX), "{why}");
        assert!(why.contains("Q: Which database? -> selected: Postgres | Q: Which parts? -> the operator saw this"));
        let shown = super::answers(&why);
        assert_eq!(shown[0], json!({"question": "Which database?", "answer": "Postgres", "kind": "choice"}));
        assert_eq!(shown[1]["question"], "Which parts?");
        assert_eq!(shown[1]["kind"], "dismissed");
        assert!(super::answers("Exit code 1").is_empty());

        let both = format!("{ANSWERED_PREFIX}. Q: Which parts? -> selected: API; UI; free text: and docs; please");
        assert_eq!(
            super::answers(&both),
            vec![
                json!({"question": "Which parts?", "answer": "API", "kind": "choice"}),
                json!({"question": "Which parts?", "answer": "UI", "kind": "choice"}),
                json!({"question": "Which parts?", "answer": "and docs; please", "kind": "text"}),
            ]
        );

        let mcp =
            r#"{"status": "answered", "requestId": "q-4", "selected": ["Every CSV row"], "freeText": "staging, full features", "summary": "x"}"#;
        assert_eq!(
            super::ask_operator_answers("Who gets broadcasts?", mcp),
            vec![
                json!({"question": "Who gets broadcasts?", "answer": "Every CSV row", "kind": "choice"}),
                json!({"question": "Who gets broadcasts?", "answer": "staging, full features", "kind": "text"}),
            ]
        );
        let args = json!({"question": "Who gets broadcasts?", "mode": "multi", "options": [{"label": "Every row", "description": "All of the CSV"}, {"label": "Testers"}]});
        let args = args.as_object().unwrap();
        assert_eq!(
            super::asked("mcp__commandslate-mcp__ask_operator", args),
            Some(
                json!([{"question": "Who gets broadcasts?", "multi": true, "options": [{"label": "Every row", "description": "All of the CSV"}, {"label": "Testers"}]}])
            )
        );
        assert_eq!(super::asked("AskUserQuestion", input().as_object().unwrap()).unwrap()[0]["question"], "Which database?");
        assert!(super::asked("Bash", args).is_none());
        let tagged = json!({"question": "Ship it?", "kind": "release"});
        assert_eq!(super::asked("mcp__commandslate-mcp__ask_operator", tagged.as_object().unwrap()).unwrap()[0]["tag"], "release");

        let timeout = super::ask_operator_answers("q", r#"{"status": "timeout", "selected": [], "timeoutSeconds": 600, "summary": "No answer"}"#);
        assert_eq!(timeout, vec![json!({"question": "q", "answer": "No answer", "kind": "timeout", "timeoutSeconds": 600})]);
        assert_eq!(super::ask_operator_answers("q", r#"{"status": "dismissed", "selected": []}"#)[0]["kind"], "dismissed");
        assert_eq!(super::ask_operator_answers("q", r#"{"status": "questions_off", "selected": []}"#)[0]["kind"], "off");
        assert!(super::ask_operator_answers("q", r#"{"status": "busy", "pendingRequestId": "q-1"}"#).is_empty());
        assert!(super::ask_operator_answers("q", "not json").is_empty());

        let Plan::Ask(plans) = plan("ExitPlanMode", &json!({}), true, true, false) else { panic!() };
        let approve = Answer::Answered { selected: vec!["Approve plan".into()], free_text: None };
        assert_eq!(decide(&[(plans[0].clone(), approve)]), Decision::Allow);
        let revise = Answer::Answered { selected: vec!["Revise plan".into()], free_text: Some("smaller".into()) };
        assert_eq!(decide(&[(plans[0].clone(), revise)]), Decision::Deny("The operator asked for plan revisions via CommandSlate: smaller".into()));
        assert_eq!(decide(&[(plans[0].clone(), Answer::Timeout)]), Decision::Deny(PLAN_NOT_APPROVED.into()));
    }

    #[test]
    fn the_question_goes_up_in_the_pane_and_its_answer_comes_back() {
        let root = std::env::temp_dir().join(format!("cs-operator-tools-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let pane = root.join("pane");
        let asking = &questions_of(&input())[0];
        let answering = {
            let pane = pane.clone();
            std::thread::spawn(move || {
                for _ in 0..40 {
                    if let Some(request) = questions::pending_request(&pane, questions::now_ms()) {
                        let picked = ["Postgres".to_string()];
                        questions::answer(&pane, &request, false, &picked, "", questions::now_ms()).unwrap();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            })
        };
        let answer = round_trip(&pane, asking, 60, &|| false);
        answering.join().unwrap();
        assert_eq!(answer, Answer::Answered { selected: vec!["Postgres".into()], free_text: None });
        let seen = questions::pending(&pane, questions::now_ms());
        assert!(seen.is_none(), "answered, so no longer up");

        // A second ask while the first is unanswered is not interleaved.
        let first = questions::ask(&pane, "First?", false, &[], 60, "question", questions::now_ms()).unwrap();
        assert_eq!(round_trip(&pane, asking, 60, &|| false), Answer::Busy);
        questions::answer(&pane, &first, true, &[], "", questions::now_ms()).unwrap();

        // A stopped turn takes its question down.
        let stopped = Arc::new(AtomicBool::new(false));
        let flag = stopped.clone();
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            flag.store(true, Ordering::SeqCst);
        });
        assert_eq!(round_trip(&pane, asking, 60, &|| stopped.load(Ordering::SeqCst)), Answer::Dismissed);
        stopper.join().unwrap();
        assert!(questions::pending(&pane, questions::now_ms()).is_none());
        let _ = fs::remove_dir_all(&root);
    }
}
