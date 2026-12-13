//! `/btw`: a side question about a Claude conversation, answered without
//! joining it. A one-shot `claude -p` resumes the thread's session as a fork
//! that is never written to disk, so it sees the conversation while the
//! chat's history and any running turn are left alone.

use crate::chat::claude::parse_line;
use crate::chat::event::ChatEvent;
use crate::thread_brief::render;

/// What the fork is told with [question]; [earlier] are the side exchanges a
/// follow-up carries, as `(question, answer)`.
pub fn prompt(question: &str, earlier: &[(String, String)]) -> String {
    let mut out = render("side-question/intro", &[]);
    if !earlier.is_empty() {
        out.push_str("\n\n");
        out.push_str(&render("side-question/earlier", &[]));
        for (question, answer) in earlier {
            out.push_str("\n\n");
            let values = [("question", question.as_str()), ("answer", answer.as_str())];
            out.push_str(&render("side-question/earlier_exchange", &values));
        }
    }
    out.push_str("\n\n");
    out.push_str(&render("side-question/question", &[("question", question)]));
    out
}

/// [prompt] for a question typed into a side chat's composer (side2). The
/// fork reads a slash only at the head of its own prompt, which the question
/// never is, so [command], the slash command the question opens with, goes
/// as the `$name` it is when it is one of [skills], and as words that say
/// to run it otherwise. Every `$name` is pointed at its SKILL.md.
pub fn composed_prompt(question: &str, earlier: &[(String, String)], command: Option<&str>, skills: &[crate::skills::Skill]) -> String {
    let opening = crate::teammate_chat::leading_command(question).filter(|(name, _)| command.is_some_and(|c| c.eq_ignore_ascii_case(name)));
    let (words, command) = match opening {
        Some((name, after)) if skills.iter().any(|s| s.user_invocable && (s.name == name || s.skill == name)) => (format!("${name}{after}"), None),
        Some((name, _)) => (question.to_string(), Some(name)),
        None => (question.to_string(), None),
    };
    let mut out = prompt(&crate::skills::point(&words, skills), earlier);
    if let Some(command) = command {
        out.push_str("\n\n");
        out.push_str(&render("side-question/command", &[("command", command)]));
    }
    out
}

/// The chat's launch flags the fork must not inherit, with how many values
/// each takes: it names its own session and output, and its prompt is on argv.
const CHAT_ONLY: [(&str, usize); 9] = [
    ("--input-format", 1),
    // Nobody answers on the fork's stdin: a tool that needs asking is refused.
    ("--permission-prompt-tool", 1),
    ("--output-format", 1),
    ("--include-partial-messages", 0),
    ("--verbose", 0),
    ("--forward-subagent-text", 0),
    ("--resume", 1),
    ("--fork-session", 0),
    ("--no-session-persistence", 0),
];

/// The argv that asks [prompt] of a fork of [session], built from the chat's
/// own [launch] flags so the fork has its settings, folders and model.
pub fn args(launch: &[String], session: &str, prompt: String) -> Vec<String> {
    let mut out = vec!["-p".to_string()];
    let mut at = 0;
    while at < launch.len() {
        let flag = launch[at].as_str();
        at += 1;
        if let Some((_, values)) = CHAT_ONLY.iter().find(|(name, _)| *name == flag) {
            at += values;
        } else if flag != "-p" && flag != "--print" {
            out.push(flag.to_string());
        }
    }
    let own = [
        "--resume",
        session,
        "--fork-session",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--forward-subagent-text",
        // Ends a variadic flag (`--add-dir` goes last), so it cannot take the prompt.
        "--",
    ];
    out.extend(own.map(String::from));
    out.push(prompt);
    out
}

/// What the fork has said so far.
#[derive(Default)]
pub struct Answer {
    /// The latest text the fork wrote: its answer once it is done.
    pub text: String,
    /// Why it failed, in the CLI's own words.
    pub error: String,
    /// A tool call ended the text block: the next text starts a new answer.
    closed: bool,
}

impl Answer {
    /// Takes one stdout line; true when what there is to show changed.
    pub fn take(&mut self, line: &str) -> bool {
        let mut changed = false;
        for event in parse_line(line, None) {
            match event {
                ChatEvent::AssistantTextDelta(text) => {
                    if self.closed {
                        self.text.clear();
                        self.closed = false;
                    }
                    self.text.push_str(&text);
                    changed = true;
                }
                ChatEvent::AssistantMessage(text) => {
                    if !text.trim().is_empty() {
                        self.text = text;
                        changed = true;
                    }
                    self.closed = false;
                }
                ChatEvent::ToolUseStarted { .. } => self.closed = true,
                ChatEvent::BackendError { message, is_fatal: true, .. } => {
                    self.error = message;
                    changed = true;
                }
                _ => {}
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fork_keeps_the_chats_flags_but_not_its_session_or_streams() {
        let launch: Vec<String> = [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--model",
            "opus",
            "--permission-prompt-tool",
            "stdio",
            "--resume",
            "old",
            "--add-dir",
            "/a",
            "/b",
        ]
        .map(String::from)
        .into();
        let argv = args(&launch, "s1", "Why?".into());
        assert_eq!(&argv[..6], ["-p", "--model", "opus", "--add-dir", "/a", "/b"]);
        assert_eq!(&argv[6..9], ["--resume", "s1", "--fork-session"]);
        assert!(!argv.contains(&"--input-format".to_string()) && !argv.contains(&"old".to_string()));
        assert!(!argv.contains(&"stdio".to_string()));
        assert_eq!(&argv[argv.len() - 2..], ["--", "Why?"]);
    }

    #[test]
    fn a_composed_question_points_at_its_skills_and_says_which_command_to_run() {
        let dir = std::env::temp_dir().join(format!("cs-side-composed-{}", std::process::id()));
        let repo = dir.join("app");
        // A name no operator's own folders hold, so it is not qualified as `app:`.
        let skill = repo.join(".claude").join("skills").join("cs-test-side-grill");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(skill.join("SKILL.md"), "---\nname: cs-test-side-grill\ndescription: Grill the plan.\n---\nAsk hard questions.\n").unwrap();
        let record = serde_json::json!({"id": "tm-1", "folders": [repo.to_string_lossy()]});
        let places = crate::teammate_chat::skill_places(&dir, record.as_object().unwrap(), &[]);
        let skills = crate::skills::scan(&places);
        let path = skill.join("SKILL.md").to_string_lossy().into_owned();
        let asked = |question: &str, command: Option<&str>| composed_prompt(question, &[], command, &skills);

        // Plain words are the `/btw` prompt, whatever they look like.
        assert_eq!(asked("Why two caches?", None), prompt("Why two caches?", &[]));
        assert_eq!(asked("/etc is odd", None), prompt("/etc is odd", &[]));

        // A `$name`, and a command that is a skill, are named plainly with the SKILL.md to read.
        for typed in ["$cs-test-side-grill my plan", "/cs-test-side-grill my plan"] {
            let said = asked(typed, typed.starts_with('/').then_some("cs-test-side-grill"));
            assert!(said.contains("Question: cs-test-side-grill my plan"), "{said}");
            assert!(said.contains(&path), "{said}");
            assert!(!said.contains("Skill tool"), "{said}");
        }

        // Any other command stays as typed, with the words that say to run it.
        let command = asked("/review the diff", Some("review"));
        assert!(command.contains("Question: /review the diff"));
        assert!(command.ends_with(&render("side-question/command", &[("command", "review")])));
        // A command the question does not open with is not one.
        assert_eq!(asked("see /review", Some("review")), prompt("see /review", &[]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn text_after_a_tool_call_replaces_what_came_before_it() {
        let mut answer = Answer::default();
        let delta = |text: &str| {
            format!(r#"{{"type":"stream_event","event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":"{text}"}}}}}}"#)
        };
        assert!(answer.take(&delta("Let me ")));
        assert!(answer.take(&delta("look.")));
        assert_eq!(answer.text, "Let me look.");
        let tool = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{}}]}}"#;
        answer.take(tool);
        answer.take(&delta("It is 4."));
        assert_eq!(answer.text, "It is 4.");
    }
}
