// The cards a tool step's result becomes, on the step's `card` (card1).
//
// - ticket_ready_for_review: the verdict, summary, steps to test and where
//   the ticket went
// - a command that failed only because the checkout was not set up
//   (`setup.rs`)
//
// While a call runs its card is one quiet line (`running`). A refused or
// failed review call stays a plain step.
//
// `team::fold_projected` calls [call] and [result] for every desk
// chat, a sub-agent's too. A setup card needs what one step cannot see (the
// raw command, the later steps, the turn's end), so the desk keeps a [Cards]
// beside its messages for those. The thread context card's read is
// `server/chat_cards.rs`.

pub mod review;
pub mod setup;

#[cfg(test)]
mod tests;

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::chat::ChatEvent;
use crate::link_chat::{Projected, Root};

/// The name after any server prefix (`mcp__server__tool`), as `ToolStepVM.bareName`.
fn bare(name: &str) -> &str {
    name.rsplit("__").next().unwrap_or(name)
}

/// Which card a call of [name] gets, if any.
fn kind_of(name: &str) -> Option<&'static str> {
    match bare(name) {
        review::TOOL => Some("readyForReview"),
        _ => None,
    }
}

fn card_of(extra: &Map<String, Value>) -> Option<&Map<String, Value>> {
    extra.get("card").and_then(Value::as_object)
}

fn running(extra: &Map<String, Value>) -> bool {
    card_of(extra).and_then(|c| c.get("running")).and_then(Value::as_bool) == Some(true)
}

/// A tool call crossed: [extra] is its step's, `tool` already set.
pub fn call(extra: &mut Map<String, Value>, name: &str, args: &Map<String, Value>) {
    let card = match kind_of(name) {
        Some("readyForReview") => json!({ "kind": "readyForReview", "running": true, "review": review::from_args(args) }),
        _ => return,
    };
    extra.insert("card".into(), card);
}

/// The call's raw result came: the card it answered with, or none.
pub fn result(extra: &mut Map<String, Value>, result: &str) {
    let Some(card) = card_of(extra) else { return };
    let kind = card.get("kind").and_then(Value::as_str).unwrap_or_default();
    let next = match kind {
        "readyForReview" => {
            let asked = card.get("review").and_then(Value::as_object).cloned().unwrap_or_default();
            review::answered(asked, result).map(|r| json!({ "kind": "readyForReview", "review": r }))
        }
        // A setup card is the desk's [Cards], never answered here.
        _ => return,
    };
    match next {
        Some(card) => extra.insert("card".into(), card),
        None => extra.remove("card"),
    };
}

/// A failed setup step not yet resolved, and what it ran.
#[derive(Clone, Debug)]
struct Open {
    id: String,
    failure: setup::Failure,
    command: String,
    /// The first later command that fetches this failure's packages.
    fetcher: Option<String>,
}

/// The most setup failures kept open for a later step to resolve.
const MAX_OPEN: usize = 64;

/// What a desk chat keeps beside its messages for its setup cards: the commands its shell steps ran, the setup failures a
/// later step may yet resolve, and the cards still running, which the turn's
/// end settles.
#[derive(Clone, Debug, Default)]
pub struct Cards {
    /// Where a command with no `cd` ran: the thread's first checkout.
    working_dir: Option<String>,
    /// The steps whose call has not answered, by tool id.
    pending: HashMap<String, String>,
    /// The raw command of each shell step not yet answered, by message id.
    shells: HashMap<String, String>,
    /// The raw result of a step, until its fitted output follows.
    raw: HashMap<String, String>,
    open: Vec<Open>,
}

impl Cards {
    pub fn new(roots: &[Root]) -> Self {
        Cards { working_dir: roots.first().map(|r| r.dir.clone()), ..Default::default() }
    }

    /// What the projector made of one item, before it is folded; [extras] is
    /// the desk's by message id. A step this changes that was folded before
    /// goes on [touched].
    pub fn projected(&mut self, out: &[Projected], extras: &mut HashMap<String, Map<String, Value>>, touched: &mut Vec<String>) {
        self.projected_with(out, extras, touched, &setup::on_disk);
    }

    pub(crate) fn projected_with(
        &mut self,
        out: &[Projected],
        extras: &mut HashMap<String, Map<String, Value>>,
        touched: &mut Vec<String>,
        exists: &dyn Fn(&str) -> bool,
    ) {
        for p in out {
            match p {
                Projected::ToolCall { message_id, tool_id, name, args, .. } => {
                    self.pending.insert(tool_id.clone(), message_id.clone());
                    if let Some(command) = setup::shell_command(name, args) {
                        self.shells.insert(message_id.clone(), command);
                    }
                }
                Projected::ToolResult { tool_id, result } => {
                    if let Some(id) = self.pending.remove(tool_id) {
                        if self.shells.contains_key(&id) {
                            self.raw.insert(id, result.clone());
                        }
                    }
                }
                Projected::ToolOutput { message_id, result, is_error } => {
                    let Some(command) = self.shells.remove(message_id) else { continue };
                    let raw = self.raw.remove(message_id).unwrap_or_else(|| result.clone());
                    if *is_error {
                        self.failed(message_id, command, &raw, extras, exists);
                    } else {
                        self.worked(&command, extras, touched, exists);
                    }
                }
                // A setup card reads the shell command from the call itself.
                Projected::Message(_) | Projected::ToolArgs { .. } => {}
            }
        }
    }

    /// A shell step failed: a setup card when it was setup.
    fn failed(&mut self, id: &str, command: String, output: &str, extras: &mut HashMap<String, Map<String, Value>>, exists: &dyn Fn(&str) -> bool) {
        let code = setup::exit_code(output);
        let Some(failure) = setup::classify(&command, code, output, self.working_dir.as_deref(), exists) else { return };
        let fixed = setup::fixed_on_disk(&failure, exists);
        let extra = extras.entry(id.to_string()).or_default();
        extra.insert("card".into(), setup::card(&failure, fixed, None));
        if !fixed {
            if self.open.len() >= MAX_OPEN {
                self.open.remove(0);
            }
            self.open.push(Open { id: id.to_string(), failure, command: setup::normalise(&command), fetcher: None });
        }
    }

    /// A shell step worked: the open failures it, or what is now on disk, resolves.
    fn worked(&mut self, command: &str, extras: &mut HashMap<String, Map<String, Value>>, touched: &mut Vec<String>, exists: &dyn Fn(&str) -> bool) {
        let same = setup::normalise(command);
        let mut keep = Vec::with_capacity(self.open.len());
        for mut open in std::mem::take(&mut self.open) {
            if open.fetcher.is_none() && setup::fetches_packages(open.failure.kind, command) {
                open.fetcher = Some(command.to_string());
            }
            let by = if open.command == same {
                Some(Some(command.to_string()))
            } else if setup::fixed_on_disk(&open.failure, exists) {
                Some(open.fetcher.clone())
            } else {
                None
            };
            match by {
                Some(by) => {
                    if let Some(extra) = extras.get_mut(&open.id) {
                        extra.insert("card".into(), setup::card(&open.failure, true, by.as_deref()));
                        touched.push(open.id.clone());
                    }
                }
                None => keep.push(open),
            }
        }
        self.open = keep;
    }

    /// The turn ended (the engine's `turn_end` record): a card still running
    /// was stopped, and is the plain step again; a setup failure whose
    /// packages are now on disk resolves.
    pub fn turn_ended(&mut self, extras: &mut HashMap<String, Map<String, Value>>, touched: &mut Vec<String>) {
        self.turn_ended_with(extras, touched, &setup::on_disk);
    }

    pub(crate) fn turn_ended_with(
        &mut self,
        extras: &mut HashMap<String, Map<String, Value>>,
        touched: &mut Vec<String>,
        exists: &dyn Fn(&str) -> bool,
    ) {
        for (_, id) in self.pending.drain() {
            if let Some(extra) = extras.get_mut(&id) {
                if running(extra) {
                    extra.remove("card");
                    touched.push(id);
                }
            }
        }
        self.shells.clear();
        self.raw.clear();
        let mut keep = Vec::with_capacity(self.open.len());
        for open in std::mem::take(&mut self.open) {
            if setup::fixed_on_disk(&open.failure, exists) {
                if let Some(extra) = extras.get_mut(&open.id) {
                    extra.insert("card".into(), setup::card(&open.failure, true, open.fetcher.as_deref()));
                    touched.push(open.id.clone());
                }
            } else {
                keep.push(open);
            }
        }
        self.open = keep;
    }

    /// One event the chat's parser tapped: a turn that completed, was aborted
    /// or died settles what it left running.
    pub fn event(&mut self, event: &ChatEvent, extras: &mut HashMap<String, Map<String, Value>>, touched: &mut Vec<String>) {
        let ends = match event {
            ChatEvent::TurnComplete { .. } | ChatEvent::TurnAborted { .. } | ChatEvent::AuthRequiredError { .. } => true,
            ChatEvent::BackendError { is_fatal, .. } => *is_fatal,
            _ => false,
        };
        if ends {
            self.turn_ended(extras, touched);
        }
    }
}
