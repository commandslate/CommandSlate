// `readChatImage` (img1): a picture a message was sent with or the composer
// holds, probed, read and scaled by the engine so the renderer never reads
// the disk itself. A file that cannot be shown answers chatImage with its
// problem, so the client draws the same failure tile the probe would.
// Owned by the picture attachments sub-thread.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::*;
use crate::chat_images::{self, Fit};

/// The box asked for, in device pixels: width and height (one alone, a square).
fn requested_box(m: &Map<String, Value>) -> Option<(u32, u32)> {
    let int = |key: &str| m.get(key).and_then(Value::as_u64).map(|n| n.min(u64::from(u32::MAX)) as u32);
    match (int("width"), int("height")) {
        (Some(w), Some(h)) => Some((w, h)),
        (Some(side), None) | (None, Some(side)) => Some((side, side)),
        (None, None) => None,
    }
}

fn requested_fit(m: &Map<String, Value>) -> Fit {
    match m.get("fit").and_then(Value::as_str) {
        Some("contain") => Fit::Contain,
        _ => Fit::Cover,
    }
}

/// The chatImage reply for [path]: its probe's keys, and its data when it
/// can be shown.
pub(crate) fn chat_image_reply(path: &str, read: chat_images::Read) -> Value {
    let mut out = Map::new();
    out.insert("type".into(), json!("chatImage"));
    out.insert("path".into(), json!(path));
    read.probe.insert_into(&mut out);
    if let Some((bytes, mime)) = read.data {
        out.insert("mime".into(), json!(mime));
        out.insert("data".into(), json!(base64::engine::general_purpose::STANDARD.encode(bytes)));
    }
    Value::Object(out)
}

impl Engine {
    pub(super) async fn read_chat_image(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let path = m.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
        if path.trim().is_empty() {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "path is required"));
            return;
        }
        let (size, fit) = (requested_box(m), requested_fit(m));
        let p = path.clone();
        let reply =
            tokio::task::spawn_blocking(move || chat_image_reply(&p, chat_images::read(&PathBuf::from(&p), size, fit))).await.unwrap_or_else(|_| {
                chat_image_reply(
                    &path,
                    chat_images::Read {
                        probe: chat_images::Probe { problem: Some(chat_images::Problem::Unreadable), ..Default::default() },
                        data: None,
                    },
                )
            });
        let st = self.state.locked();
        self.reply(&st, cid, with_id(msg(reply), &rid));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_box_is_width_and_height() {
        let m = |v: Value| v.as_object().unwrap().clone();
        assert_eq!(requested_box(&m(json!({"width": 184, "height": 120}))), Some((184, 120)));
        assert_eq!(requested_box(&m(json!({"width": 300}))), Some((300, 300)));
        assert_eq!(requested_box(&m(json!({}))), None);
        assert_eq!(requested_fit(&m(json!({"width": 1, "height": 1}))), Fit::Cover);
        assert_eq!(requested_fit(&m(json!({"fit": "contain"}))), Fit::Contain);
    }

    #[test]
    fn a_missing_file_replies_its_problem_not_an_error() {
        let reply = chat_image_reply("/no/such/pic.png", chat_images::read(std::path::Path::new("/no/such/pic.png"), None, Fit::Cover));
        assert_eq!(reply["type"], "chatImage");
        assert_eq!(reply["problem"], "missing");
        assert!(reply.get("data").is_none());
    }
}
