// The backdrop tools: what is drawn behind the app, kept by `crate::backdrops`
// in the data root's `backdrops/`. The app rereads the folder within a
// couple of seconds, so a save shows without a restart.

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::Answer;
use crate::backdrops;
use crate::protocol::{dart_json, dart_json_indented};

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 2] = ["backdrop_list", "backdrop_save"];

pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "backdrop_list" => (
            tool_text!("backdrop_list"),
            json!({"type": "object", "properties": {"id": {"type": "string", "description": "Return this saved backdrop's whole JSON, with its HTML page, instead of the list."}}}),
        ),
        "backdrop_save" => (
            tool_text!("backdrop_save"),
            json!({
                "type": "object",
                "properties": {
                    "backdrop": {"type": "object", "description": "The backdrop JSON, as this description sets out."},
                    "apply": {"type": "boolean", "description": "Turn it on after saving (default true)."},
                    "apply_id": {"type": "string", "description": "Turn this on without saving anything: a saved id, \"off\" for none, or \"theme\" to follow the theme's own."},
                    "delete_id": {"type": "string", "description": "Remove this saved backdrop and its files."},
                },
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

fn text(value: Value) -> Answer {
    Answer::Text(dart_json(&value))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let root = ctx.data_root();
    match name {
        "backdrop_list" => {
            let saved = backdrops::saved(&root);
            if let Some(Value::String(id)) = args.get("id") {
                let Some(mut found) = saved.into_iter().find(|b| b["id"] == id.as_str()) else {
                    return text(json!({"error": format!("no saved backdrop \"{id}\"")}));
                };
                // The page comes back inline, so it can be read and changed.
                let owner = crate::look_plugins::owner_of(&root, crate::look_plugins::Kind::Backdrop, id);
                if let (Some(file), Some(owner)) = (found["html"]["file"].as_str(), owner) {
                    if let Ok(page) = std::fs::read_to_string(owner.backdrops_dir().join(file)) {
                        found["html"] = Value::String(page);
                    }
                }
                return Answer::Text(dart_json_indented(&found));
            }
            let listed: Vec<Value> = saved
                .iter()
                .map(|b| {
                    let kinds: Vec<&str> =
                        ["color", "css", "image", "video", "html"].into_iter().filter(|k| b.get(*k).is_some_and(|v| !v.is_null())).collect();
                    json!({"id": b["id"], "name": b["name"], "description": b.get("description").cloned().unwrap_or(Value::Null), "uses": kinds})
                })
                .collect();
            let on = backdrops::active(&root);
            text(json!({"active": on.unwrap_or_else(|| "theme".into()), "saved": listed, "folder": backdrops::dir(&root).to_string_lossy()}))
        }
        "backdrop_save" => {
            let spec = args.get("backdrop").filter(|b| !b.is_null());
            if let (None, Some(Value::String(id))) = (spec, args.get("delete_id")) {
                return match backdrops::remove(&root, id) {
                    Ok(()) => text(json!({"ok": true, "deleted": id})),
                    Err(e) => text(json!({"error": e})),
                };
            }
            if let (None, Some(Value::String(id))) = (spec, args.get("apply_id")) {
                let choice = if id == "theme" { None } else { Some(id.as_str()) };
                return match backdrops::choose(&root, choice) {
                    Ok(()) => text(json!({"ok": true, "active": id})),
                    Err(e) => text(json!({"error": e})),
                };
            }
            let spec = spec.cloned().unwrap_or(Value::Null);
            let id = match backdrops::save(&root, &spec) {
                Ok(id) => id,
                Err(errors) => return text(json!({"ok": false, "errors": errors})),
            };
            let apply = args.get("apply") != Some(&Value::Bool(false));
            if apply {
                if let Err(e) = backdrops::choose(&root, Some(&id)) {
                    return text(json!({"error": e}));
                }
            }
            let note = if apply {
                "It shows behind the app now. It is an installed plugin of its own: Settings > Plugins lists it, and uninstalling it there removes it."
            } else {
                "Saved as an installed plugin of its own (Settings > Plugins); the operator can turn it on in Settings > General > Backdrop."
            };
            let owner = crate::look_plugins::owner_of(&root, crate::look_plugins::Kind::Backdrop, &id).map(|o| o.id);
            text(json!({"ok": true, "id": id, "plugin": owner, "applied": apply, "folder": backdrops::dir(&root).to_string_lossy(), "note": note}))
        }
        _ => text(json!({"error": format!("unknown backdrop tool {name}")})),
    }
}
