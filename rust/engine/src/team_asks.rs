// One teammate asking another for a turn (`message_teammate`), and the
// answer that goes back. An ask is for work that is the other's job, or an
// answer only it has: a teammate may not ask one of its own role, nor
// itself. Every ask counts its hops from the developer's own message, and a
// turn already [MAX_HOPS] asks deep may not ask again, so two teammates
// cannot keep each other busy. An ask whose teammate is busy waits on its
// Home state (`HomeState::queue_ask`) until its turn is over. The answer
// goes back the same way, and an answer never asks for one.

use serde_json::{json, Map, Value};

use crate::team_automations::{fresh_id, HomeState, TRIGGER_TEXT_CHARS};

/// How many asks deep a turn may still ask: the developer's own turn is 0.
pub const MAX_HOPS: u64 = 2;

/// The teammate an ask is for, as the asker names it: its id or its name.
pub fn find<'a>(team: &'a [Value], named: &str) -> Option<&'a Map<String, Value>> {
    let named = named.trim();
    team.iter().filter_map(Value::as_object).find(|t| {
        let said = |k: &str| t.get(k).and_then(Value::as_str).unwrap_or_default();
        said("id") == named || said("name").eq_ignore_ascii_case(named)
    })
}

fn said<'a>(record: &'a Map<String, Value>, key: &str) -> &'a str {
    record.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default()
}

/// The names of the team but [except], for a refusal that says who there is.
pub fn others(team: &[Value], except: &str) -> String {
    let names: Vec<String> = team
        .iter()
        .filter_map(Value::as_object)
        .filter(|t| said(t, "id") != except)
        .map(|t| match said(t, "role") {
            "" => said(t, "name").to_string(),
            role => format!("{} ({role})", said(t, "name")),
        })
        .collect();
    if names.is_empty() {
        "You are the only teammate.".into()
    } else {
        format!("Your teammates: {}.", names.join(", "))
    }
}

/// How many asks deep the turn [state]'s teammate is on now: its running
/// run's hops, or 0 for the developer's own message.
pub fn hops_now(state: &HomeState) -> u64 {
    state
        .runs()
        .iter()
        .find(|r| r.get("status").and_then(Value::as_str) == Some("running"))
        .and_then(|r| r.get("hops").and_then(Value::as_u64))
        .unwrap_or(0)
}

/// Why [from] may not ask [to] now, or None when it may. [to_state] is
/// [to]'s Home state, for an ask from [from] already waiting or running.
pub fn refused(from: &Map<String, Value>, to: &Map<String, Value>, from_state: &HomeState, to_state: &HomeState) -> Option<String> {
    let (name, role) = (said(to, "name"), said(to, "role"));
    if said(from, "id") == said(to, "id") {
        return Some("That is you. Do the work yourself.".into());
    }
    if !role.is_empty() && role == said(from, "role") {
        return Some(format!(
            "{name} has the same job as you ({role}). Do it yourself; ask a teammate only for work that is its job or an answer only it has."
        ));
    }
    if hops_now(from_state) >= MAX_HOPS {
        return Some("This turn was itself asked for by a teammate, and the chain is as long as it may go. Put what you need in your reply instead; the developer sees it.".into());
    }
    let from_id = said(from, "id");
    let waiting = to_state
        .asks()
        .iter()
        .any(|a| a.get("fromId").and_then(Value::as_str) == Some(from_id) && a.get("kind").and_then(Value::as_str) == Some("ask"));
    let running = to_state
        .runs()
        .iter()
        .any(|r| r.get("status").and_then(Value::as_str) == Some("running") && r.get("askedBy").and_then(Value::as_str) == Some(from_id));
    if waiting || running {
        return Some(format!("You already asked {name}, and it has not answered yet. Wait for its answer, which comes to you as a turn."));
    }
    None
}

/// The ask [from] sends: its words and why, kept to the trigger's length.
/// With [take_over] the teammate owns the job and does it, not only answers.
pub fn ask(from: &Map<String, Value>, from_state: &HomeState, message: &str, reason: &str, want_reply: bool, take_over: bool) -> Value {
    json!({
        "id": fresh_id("ask"),
        "kind": "ask",
        "fromId": said(from, "id"),
        "fromName": said(from, "name"),
        "fromRole": said(from, "role"),
        "reason": reason.trim(),
        "text": message.trim().chars().take(TRIGGER_TEXT_CHARS).collect::<String>(),
        "hops": hops_now(from_state) + 1,
        "wantReply": want_reply,
        "takeOver": take_over,
    })
}

/// The answer to [run], an ask's run on [answerer] that ended with
/// [reply], for the teammate that asked; None when it wanted none.
pub fn answer(run: &Value, answerer: &Map<String, Value>, reply: &str, failed: bool) -> Option<(String, Value)> {
    let asker = run.get("askedBy").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    if run.get("wantReply").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let text = if failed { format!("Its turn failed: {}", reply.trim()) } else { reply.trim().to_string() };
    let answer = json!({
        "id": fresh_id("ask"),
        "kind": "answer",
        "fromId": said(answerer, "id"),
        "fromName": said(answerer, "name"),
        "fromRole": said(answerer, "role"),
        "text": text.chars().take(TRIGGER_TEXT_CHARS).collect::<String>(),
        "hops": run.get("hops").and_then(Value::as_u64).unwrap_or(1),
        "wantReply": false,
        "takeOver": took_over(run),
    });
    Some((asker.to_string(), answer))
}

/// Whether [ask], or the run or answer it became, handed the whole job over.
fn took_over(ask: &Value) -> bool {
    ask.get("takeOver").and_then(Value::as_bool) == Some(true)
}

fn ask_said<'a>(ask: &'a Value, key: &str) -> &'a str {
    ask.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Who sent [ask], as its turn names them: "Bob (builder)".
fn sender(ask: &Value) -> String {
    match ask_said(ask, "fromRole") {
        "" => ask_said(ask, "fromName").to_string(),
        role => format!("{} ({role})", ask_said(ask, "fromName")),
    }
}

/// The turn [ask] starts, as its teammate reads it.
pub fn turn_text(ask: &Value) -> String {
    let from = sender(ask);
    if ask_said(ask, "kind") == "answer" {
        let template = if took_over(ask) {
            include_str!("../../../prompts/teammates/teammate_answer_took_over.md")
        } else {
            include_str!("../../../prompts/teammates/teammate_answer.md")
        };
        return crate::teammate_chat::render_text(template, &[("from", &from), ("text", ask_said(ask, "text"))]);
    }
    let job = if took_over(ask) {
        crate::teammate_chat::render_text(
            include_str!("../../../prompts/teammates/teammate_ask_take_over.md"),
            &[("from", ask_said(ask, "fromName"))],
        )
    } else {
        include_str!("../../../prompts/teammates/teammate_ask_part.md").to_string()
    };
    let back = if ask.get("wantReply").and_then(Value::as_bool) == Some(true) {
        crate::teammate_chat::render_text(include_str!("../../../prompts/teammates/teammate_ask_reply.md"), &[("from", ask_said(ask, "fromName"))])
    } else {
        crate::teammate_chat::render_text(include_str!("../../../prompts/teammates/teammate_ask_no_reply.md"), &[])
    };
    crate::teammate_chat::render_text(
        include_str!("../../../prompts/teammates/teammate_ask.md"),
        &[("from", &from), ("reason", ask_said(ask, "reason")), ("job", job.trim()), ("back", back.trim()), ("text", ask_said(ask, "text"))],
    )
}

/// The Home run [ask]'s turn is kept as, before it is sent.
pub fn run_entry(ask: &Value, now_ms: i64) -> Value {
    let from = ask_said(ask, "fromName");
    let answer = ask_said(ask, "kind") == "answer";
    json!({
        "id": fresh_id("run"),
        "automationId": format!("mate-{}", ask_said(ask, "fromId")),
        "name": if answer { format!("Answer from {from}") } else { format!("Asked by {from}") },
        "trigger": format!("teammate: {from}"),
        "startedMs": now_ms,
        "status": "running",
        "late": false,
        "askedBy": if answer { "" } else { ask_said(ask, "fromId") },
        "wantReply": !answer && ask.get("wantReply").and_then(Value::as_bool) == Some(true),
        "hops": ask.get("hops").and_then(Value::as_u64).unwrap_or(1),
        "takeOver": !answer && took_over(ask),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mate(id: &str, name: &str, role: &str) -> Map<String, Value> {
        json!({"id": id, "name": name, "role": role}).as_object().cloned().unwrap()
    }

    fn running(hops: u64, asked_by: &str) -> HomeState {
        let mut state = HomeState::default();
        state.push_run(json!({"id": "run-1", "status": "running", "hops": hops, "askedBy": asked_by}));
        state
    }

    #[test]
    fn a_teammate_is_found_by_its_id_or_its_name() {
        let team = vec![json!({"id": "mate-b", "name": "Bob", "role": "builder"}), json!({"id": "mate-c", "name": "Carlos", "role": "scoper"})];
        assert_eq!(find(&team, "carlos").map(|t| said(t, "id")), Some("mate-c"));
        assert_eq!(find(&team, "mate-b").map(|t| said(t, "name")), Some("Bob"));
        assert!(find(&team, "Dana").is_none());
        assert_eq!(others(&team, "mate-b"), "Your teammates: Carlos (scoper).");
    }

    #[test]
    fn a_teammate_asks_only_another_role_and_not_past_the_chain() {
        let (bob, carlos, bea) = (mate("mate-b", "Bob", "builder"), mate("mate-c", "Carlos", "scoper"), mate("mate-e", "Bea", "builder"));
        let none = HomeState::default();
        assert!(refused(&bob, &carlos, &none, &none).is_none());
        assert!(refused(&bob, &bob, &none, &none).is_some());
        assert!(refused(&bob, &bea, &none, &none).unwrap().contains("same job"));
        // One ask deep may ask once more; two deep may not.
        assert!(refused(&bob, &carlos, &running(1, "mate-c"), &none).is_none());
        assert!(refused(&bob, &carlos, &running(2, "mate-c"), &none).unwrap().contains("chain"));
        // A second ask while the first waits or runs is refused.
        let mut waiting = HomeState::default();
        waiting.queue_ask(ask(&bob, &none, "Scope it", "it is scoping", true, false));
        assert!(refused(&bob, &carlos, &none, &waiting).unwrap().contains("already asked"));
        assert!(refused(&bob, &carlos, &none, &running(1, "mate-b")).unwrap().contains("already asked"));
    }

    #[test]
    fn an_ask_counts_its_hops_and_its_answer_goes_back_once() {
        let (bob, carlos) = (mate("mate-b", "Bob", "builder"), mate("mate-c", "Carlos", "scoper"));
        let sent = ask(&bob, &HomeState::default(), "  Scope the export page  ", "scoping is Carlos's job", true, false);
        assert_eq!(sent["hops"], 1);
        assert_eq!(sent["text"], "Scope the export page");
        let text = turn_text(&sent);
        assert!(text.contains("Bob (builder)") && text.contains("scoping is Carlos's job") && text.contains("Scope the export page"));

        let run = run_entry(&sent, 5);
        assert_eq!((run["askedBy"].as_str(), run["wantReply"].as_bool(), run["name"].as_str()), (Some("mate-b"), Some(true), Some("Asked by Bob")));
        let (to, back) = answer(&run, &carlos, "Here is the plan.", false).unwrap();
        assert_eq!((to.as_str(), back["kind"].as_str(), back["wantReply"].as_bool()), ("mate-b", Some("answer"), Some(false)));
        assert!(turn_text(&back).contains("Here is the plan."));
        // An answer's own run asks for nothing back.
        assert!(answer(&run_entry(&back, 6), &bob, "Thanks", false).is_none());
        // Nor does an ask that wanted no reply.
        let quiet = run_entry(&ask(&bob, &HomeState::default(), "FYI", "it is theirs", false, false), 7);
        assert!(answer(&quiet, &carlos, "Noted", false).is_none());
    }

    #[test]
    fn a_job_handed_over_is_the_teammates_to_see_through_and_its_answer_says_so() {
        let (bob, carlos) = (mate("mate-b", "Bob", "builder"), mate("mate-c", "Carlos", "scoper"));
        let part = turn_text(&ask(&bob, &HomeState::default(), "Scope it", "scoping is Carlos's job", true, false));
        assert!(part.contains("the part that is yours") && !part.contains("take it over"));
        let handed = ask(&bob, &HomeState::default(), "Add a Contributing section", "it is a docs job", true, true);
        assert!(turn_text(&handed).contains("take it over") && turn_text(&handed).contains("Bob leaves it to you"));
        let run = run_entry(&handed, 5);
        assert_eq!(run["takeOver"], true);
        let (_, back) = answer(&run, &carlos, "Started thread t-9.", false).unwrap();
        let told = turn_text(&back);
        assert!(told.contains("took over the job") && told.contains("Started thread t-9."));
        // The answer's own run hands nothing on.
        assert_eq!(run_entry(&back, 6)["takeOver"], false);
    }
}
