// The render-only guard: what an agent's plugin_save and
// plugin_update_data must pass before anything is written. A plugin is untrusted
// agent JSON, and this keeps it to data our own controls draw: media only
// from https links that no input feeds (an Image also from a file a
// FileDrop copied into `dropped/`), Markdown only so deep, no function
// beyond the deck catalog's, no action with an effect other than opening an
// http(s) link or copying text, and sizes bounded before any schema check.
//
// The strict pass that follows (A2UI's `createSurface` under its strict
// config) is the part of a2ui_core 0.9.0 a plugin reaches: each component's
// header and calls, its catalog schema (`plugin_schema.rs`), the component
// graph, and the data model's paths, each failure worded as a2ui_core
// words it.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use serde_json::{json, Map, Value};

use super::dart_json::dart_string;
use super::plugin_schema;
use super::tools::{dart_len, dart_trim};
use crate::protocol::dart_json;

const MAX_COMPONENTS: usize = 300;
const MAX_DATA_MODEL_BYTES: usize = 131_072;
const MAX_DEPTH: usize = 24;
const MAX_STRING: usize = 8000;
const MAX_SVG_PATH: usize = 2000;
const MAX_ARRAY: usize = 1000;
const MAX_UPDATES: usize = 50;
const MAX_NAME: usize = 40;
const MAX_DESCRIPTION: usize = 200;
const MAX_MARKDOWN_DEPTH: usize = 16;
pub const CATALOG_ID: &str = "https://commandslate.ai/a2ui/catalogs/deck/v1/catalog.json";

pub const ICON_NAMES: [&str; 59] = [
    "accountCircle",
    "add",
    "arrowBack",
    "arrowForward",
    "attachFile",
    "calendarToday",
    "call",
    "camera",
    "check",
    "close",
    "delete",
    "download",
    "edit",
    "event",
    "error",
    "fastForward",
    "favorite",
    "favoriteOff",
    "folder",
    "help",
    "home",
    "info",
    "locationOn",
    "lock",
    "lockOpen",
    "mail",
    "menu",
    "moreVert",
    "moreHoriz",
    "notificationsOff",
    "notifications",
    "pause",
    "payment",
    "person",
    "phone",
    "photo",
    "play",
    "print",
    "refresh",
    "rewind",
    "search",
    "send",
    "settings",
    "share",
    "shoppingCart",
    "skipNext",
    "skipPrevious",
    "star",
    "starHalf",
    "starOff",
    "stop",
    "upload",
    "visibility",
    "visibilityOff",
    "volumeDown",
    "volumeMute",
    "volumeOff",
    "volumeUp",
    "warning",
];

/// The deck catalog as a2ui_core 0.9.0 resolves it: each component's schema
/// with its references inlined, the functions' argument schemas, the
/// properties that name other components, and what each component declares.
/// The deck catalog is fixed, and
/// `protocol/a2ui-deck-catalog.json` is its manifest.
struct Catalog {
    envelope: Map<String, Value>,
    components: Map<String, Value>,
    functions: Map<String, Value>,
    refs: Map<String, Value>,
    declared: HashMap<String, HashSet<String>>,
}

/// The deck catalog's component groups, each a file of its own beside
/// `plugin_catalog.json` so groups added side by side merge cleanly: each
/// component's schema refers to the shared `$defs` (`commonTypes_defs_*`),
/// and declares exactly its `properties`.
const CATALOG_GROUPS: &[&str] = &[
    // --- Inputs group ---
    include_str!("plugin_catalog_inputs.json"),
    // --- end Inputs group ---
];

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    let raw: Value = serde_json::from_str(include_str!("plugin_catalog.json")).unwrap_or(Value::Null);
    let map = |k: &str| raw.get(k).and_then(Value::as_object).cloned().unwrap_or_default();
    let mut components = map("components");
    let mut declared = map("declared");
    let mut refs = map("refs");
    // Each component group's own file adds its components and what they declare (and, if it has them, the properties naming children).
    for group in [
        // --- Display group ---
        include_str!("plugin_catalog_display.json"),
        // --- Interactive containers group ---
        include_str!("plugin_catalog_containers.json"),
        // --- Interactive (data) group ---
        include_str!("plugin_catalog_data.json"),
    ] {
        let raw: Value = serde_json::from_str(group).unwrap_or(Value::Null);
        let part = |k: &str| raw.get(k).and_then(Value::as_object).cloned().unwrap_or_default();
        components.extend(part("components"));
        declared.extend(part("declared"));
        refs.extend(part("refs"));
    }
    let mut declared: HashMap<String, HashSet<String>> =
        declared.into_iter().map(|(k, v)| (k, v.as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect())).collect();
    let shared: Map<String, Value> =
        components.values().filter_map(|c| c.get("$defs").and_then(Value::as_object)).flatten().map(|(k, v)| (k.clone(), v.clone())).collect();
    for group in CATALOG_GROUPS {
        let group: Value = serde_json::from_str(group).unwrap_or(Value::Null);
        for (name, schema) in group.get("components").and_then(Value::as_object).into_iter().flatten() {
            let mut schema = schema.clone();
            let props = schema.get("properties").and_then(Value::as_object).map(|p| p.keys().cloned().collect()).unwrap_or_default();
            declared.insert(name.clone(), props);
            schema["$defs"] = Value::Object(shared.clone());
            components.insert(name.clone(), schema);
        }
    }
    Catalog { envelope: map("envelope"), components, functions: map("functions"), refs, declared }
});

fn media_properties(component: &str) -> &'static [&'static str] {
    match component {
        "Image" => &["url"],
        "Video" => &["url", "posterUrl"],
        "AudioPlayer" => &["url"],
        _ => &[],
    }
}

/// The media properties that may also name a file a FileDrop copied, as
/// `dropped/<name>`: the app reads it from the workspace's dropped folder,
/// never from anywhere else on disk or the web.
fn dropped_file_properties(component: &str) -> &'static [&'static str] {
    match component {
        "Image" => &["url"],
        _ => &[],
    }
}

/// The prefix of every path a FileDrop writes; the client's `_lib/dropped.ts`.
const DROPPED_PREFIX: &str = "dropped/";

/// Whether [url] names one file straight inside `dropped/`: no other
/// folder, no `..`, no separator.
pub fn is_dropped_ref(url: &str) -> bool {
    url.strip_prefix(DROPPED_PREFIX)
        .is_some_and(|name| !name.is_empty() && name != "." && name != ".." && dart_len(name) <= 255 && !name.contains(['/', '\\', '\0']))
}

/// The property an input writes what the operator types, ticks, picks or
/// chooses into. A FileDrop is not one: it writes only what the app made.
/// A Canvas's frame writes its value, and may draw what the operator typed.
fn input_property(component: &str) -> Option<&'static str> {
    if component == "Canvas" {
        return Some("value");
    }
    matches!(
        component,
        "TextField" | "CheckBox" | "ChoicePicker" | "Slider" | "ColorInput"
            // --- Inputs group ---
            | "DateTimeInput" | "DateRange" | "Switch" | "Select" | "SegmentedControl" | "RadioGroup"
            | "NumberStepper" | "TagInput" | "RangeSlider" | "CodeEditor" | "MarkdownEditor" // --- end Inputs group ---
    )
    .then_some("value")
    .or_else(|| data_choice_property(component))
}

// --- Interactive (data) group ---
/// The property a data component writes the operator's pick, order or move
/// into: a Table's or Tree's selection, a SortableList's order, a Board's cards.
fn data_choice_property(component: &str) -> Option<&'static str> {
    match component {
        "Table" | "Tree" => Some("value"),
        "SortableList" => Some("items"),
        "Board" => Some("cards"),
        _ => None,
    }
}

pub fn is_plugin_id(id: Option<&Value>) -> bool {
    static ID: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[a-z][a-z0-9-]{0,39}$").unwrap());
    id.and_then(Value::as_str).is_some_and(|i| ID.is_match(i))
}

pub fn encoded_bytes(v: &Value) -> usize {
    dart_json(v).len()
}

/// `tooDeep`, else `listTooLong`, else None.
pub fn shape_problem(value: &Value) -> Option<&'static str> {
    let mut long = false;
    let mut stack = vec![(value, 0usize)];
    while let Some((at, level)) = stack.pop() {
        match at {
            Value::Object(m) => {
                if level + 1 > MAX_DEPTH {
                    return Some("tooDeep");
                }
                stack.extend(m.values().map(|v| (v, level + 1)));
            }
            Value::Array(a) => {
                if level + 1 > MAX_DEPTH {
                    return Some("tooDeep");
                }
                long |= a.len() > MAX_ARRAY;
                stack.extend(a.iter().map(|v| (v, level + 1)));
            }
            _ => {}
        }
    }
    long.then_some("listTooLong")
}

/// Every problem with plugin_save's [args], or none.
pub fn check_plugin(args: &Map<String, Value>) -> Vec<String> {
    let mut errors = Vec::new();
    if !is_plugin_id(args.get("id")) {
        errors.push("id: use lowercase letters, digits and dashes, starting with a letter, at most 40".into());
    }
    check_text(&mut errors, "name", args.get("name"), 1, MAX_NAME);
    if args.contains_key("description") {
        check_text(&mut errors, "description", args.get("description"), 0, MAX_DESCRIPTION);
    }
    if let Some(icon) = args.get("icon").filter(|i| !i.is_null()) {
        if !icon.as_str().is_some_and(|i| ICON_NAMES.contains(&i)) {
            errors.push("icon: not an Icon name; see plugin_guide".into());
        }
    }
    if let Some(p) = args.get("placement").filter(|p| !p.is_null()) {
        if !p.as_str().is_some_and(|p| crate::user_plugins::PLACEMENTS.contains(&p)) {
            errors.push("placement: must be \"deck\", \"chat\" or \"sidebar\"".into());
        }
    }
    let components = match args.get("components") {
        Some(Value::Array(c)) if !c.is_empty() => {
            if c.len() > MAX_COMPONENTS {
                errors.push(format!("components: over {MAX_COMPONENTS} components"));
            } else {
                for (i, comp) in c.iter().enumerate() {
                    if !comp.is_object() {
                        errors.push(format!("components[{i}]: must be an object"));
                        continue;
                    }
                    // A Canvas's html is held to its own cap (the schema's maxLength), not the string cap.
                    let without_html;
                    let limited = if comp.get("component").and_then(Value::as_str) == Some("Canvas") && comp.get("html").is_some_and(Value::is_string)
                    {
                        without_html = {
                            let mut c = comp.clone();
                            c.as_object_mut().unwrap().remove("html");
                            c
                        };
                        &without_html
                    } else {
                        comp
                    };
                    check_limits(&mut errors, limited, &format!("components[{i}]"), 1, true);
                }
            }
            c.clone()
        }
        _ => {
            errors.push("components: must be a non-empty list of components".into());
            Vec::new()
        }
    };
    let data = args.get("dataModel").filter(|d| !d.is_null());
    match data {
        Some(d) if !d.is_object() => errors.push("dataModel: must be an object".into()),
        Some(d) => check_data_model_limits(&mut errors, d, true),
        None => {}
    }
    if !errors.is_empty() {
        return errors;
    }
    let list: Vec<&Map<String, Value>> = components.iter().filter_map(Value::as_object).collect();
    for (i, c) in list.iter().enumerate() {
        check_component(&mut errors, c, &format!("components[{i}]"));
    }
    let empty = Value::Object(Map::new());
    let data = data.unwrap_or(&empty);
    check_templates(&mut errors, &list, data);
    check_media_paths(&mut errors, &list);
    if !errors.is_empty() {
        return errors;
    }
    strict(args.get("id").and_then(Value::as_str).unwrap_or_default(), &components, data)
}

/// [data] (the plugin's data model) with [updates]
/// applied in order, or every problem with them.
pub fn check_update(components: &[Value], data: &Value, plugin_id: &str, updates: Option<&Value>) -> Result<Value, Vec<String>> {
    let fail = |e: String| Err(vec![e]);
    let updates = match updates {
        Some(Value::Array(u)) if !u.is_empty() => u,
        _ => return fail("updates: must be a non-empty list".into()),
    };
    if updates.len() > MAX_UPDATES {
        return fail(format!("updates: at most {MAX_UPDATES} in one call"));
    }
    let mut errors = Vec::new();
    for (i, u) in updates.iter().enumerate() {
        let Some(u) = u.as_object() else {
            errors.push(format!("updates[{i}]: must be {{path, value}}"));
            continue;
        };
        if let Some(path) = u.get("path").filter(|p| !p.is_null()) {
            if !path.as_str().is_some_and(|p| p.starts_with('/')) {
                errors.push(format!("updates[{i}].path: must be a JSON Pointer starting with /"));
            }
        }
        check_limits(&mut errors, u.get("value").unwrap_or(&Value::Null), &format!("updates[{i}].value"), 0, true);
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut model = data.clone();
    for (i, u) in updates.iter().enumerate() {
        let u = u.as_object().cloned().unwrap_or_default();
        let path = u.get("path").and_then(Value::as_str).unwrap_or("/");
        let value = u.get("value").cloned().unwrap_or(Value::Null);
        if (path == "/" || path.is_empty()) && !value.is_object() {
            errors.push(format!("updates[{i}].value: the whole data model must be an object"));
            continue;
        }
        if let Err(why) = data_set(&mut model, path, value) {
            errors.push(format!("updates[{i}].path: {why}"));
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    if !model.is_object() {
        return fail("updates: the data model must stay an object".into());
    }
    check_data_model_limits(&mut errors, &model, true);
    if !errors.is_empty() {
        return Err(errors);
    }
    let list: Vec<&Map<String, Value>> = components.iter().filter_map(Value::as_object).collect();
    check_templates(&mut errors, &list, &model);
    if !errors.is_empty() {
        return Err(errors);
    }
    let strict = strict(plugin_id, components, &model);
    if !strict.is_empty() {
        return Err(strict);
    }
    Ok(model)
}

fn check_text(errors: &mut Vec<String>, key: &str, value: Option<&Value>, min: usize, max: usize) {
    let Some(Value::String(value)) = value else {
        errors.push(format!("{key}: must be text"));
        return;
    };
    let t = dart_trim(value);
    let len = dart_len(t);
    if len < min || len > max {
        errors.push(if min > 0 { format!("{key}: must be {min} to {max} characters") } else { format!("{key}: at most {max} characters") });
    }
    if t.chars().any(|c| (c as u32) < 0x20 || c as u32 == 0x7f) {
        errors.push(format!("{key}: no control characters"));
    }
}

fn check_data_model_limits(errors: &mut Vec<String>, data: &Value, strings: bool) {
    if shape_problem(data) == Some("tooDeep") {
        check_limits(errors, data, "dataModel", 0, strings);
        return;
    }
    if encoded_bytes(data) > MAX_DATA_MODEL_BYTES {
        errors.push("dataModel: over 128 KiB".into());
        return;
    }
    check_limits(errors, data, "dataModel", 0, strings);
}

/// Depth, string and list length, each kind reported once.
fn check_limits(errors: &mut Vec<String>, value: &Value, path: &str, depth: usize, strings: bool) {
    let mut seen = HashSet::new();
    let mut report = |kind: &'static str, message: String, errors: &mut Vec<String>| {
        if seen.insert(kind) {
            errors.push(message);
        }
    };
    fn walk(
        v: &Value,
        at: &str,
        level: usize,
        strings: bool,
        errors: &mut Vec<String>,
        report: &mut dyn FnMut(&'static str, String, &mut Vec<String>),
    ) {
        match v {
            Value::Object(m) => {
                if level + 1 > MAX_DEPTH {
                    report("depth", format!("{at}: nested deeper than {MAX_DEPTH} levels"), errors);
                    return;
                }
                for (key, value) in m {
                    if strings && dart_len(key) > MAX_STRING {
                        report("key", format!("{at}: a key is over {MAX_STRING} characters"), errors);
                    }
                    walk(value, &format!("{at}.{key}"), level + 1, strings, errors, report);
                }
            }
            Value::Array(a) => {
                if level + 1 > MAX_DEPTH {
                    report("depth", format!("{at}: nested deeper than {MAX_DEPTH} levels"), errors);
                    return;
                }
                if a.len() > MAX_ARRAY {
                    report("list", format!("{at}: a list is over {MAX_ARRAY} items"), errors);
                    return;
                }
                for (i, item) in a.iter().enumerate() {
                    walk(item, &format!("{at}[{i}]"), level + 1, strings, errors, report);
                }
            }
            Value::String(s) if strings && dart_len(s) > MAX_STRING => {
                report("string", format!("{at}: a string is over {MAX_STRING} characters"), errors);
            }
            _ => {}
        }
    }
    walk(value, path, depth, strings, errors, &mut report);
}

fn check_component(errors: &mut Vec<String>, c: &Map<String, Value>, at: &str) {
    let catalog = &*CATALOG;
    let ty = c.get("component");
    let known = ty.and_then(Value::as_str).filter(|t| catalog.components.contains_key(*t));
    match known {
        None => errors.push(match ty {
            Some(Value::String(t)) => format!("{at}.component: {t} is not in the deck catalog"),
            _ => format!("{at}.component: must name a component of the deck catalog"),
        }),
        Some(ty) => {
            let declared = catalog.declared.get(ty).cloned().unwrap_or_default();
            for key in c.keys() {
                if ["id", "component", "@accessibility"].contains(&key.as_str()) || declared.contains(key) {
                    continue;
                }
                if key == "@catalogId" {
                    if c.get(key).and_then(Value::as_str) != Some(CATALOG_ID) {
                        errors.push(format!("{at}.@catalogId: only the deck catalog is available"));
                    }
                } else if key == "@metadata" {
                    errors.push(format!("{at}.@metadata: not accepted in a plugin"));
                } else {
                    errors.push(format!("{at}.{key}: {ty} has no property {key}"));
                }
            }
            if ty == "Icon" {
                if let Some(Value::String(svg)) = c.get("name").and_then(|n| n.get("svgPath")) {
                    static SVG: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]*$").unwrap());
                    if dart_len(svg) > MAX_SVG_PATH {
                        errors.push(format!("{at}.name.svgPath: over {MAX_SVG_PATH} characters"));
                    } else if !SVG.is_match(svg) {
                        errors.push(format!("{at}.name.svgPath: only SVG path data is accepted"));
                    }
                }
            }
            for key in media_properties(ty) {
                let dropped_ok = dropped_file_properties(ty).contains(key);
                match c.get(*key) {
                    Some(Value::String(url)) if dropped_ok && url.starts_with(DROPPED_PREFIX) && !is_dropped_ref(url) => {
                        errors.push(format!("{at}.{key}: a dropped file is dropped/<name>, one file straight inside the folder"));
                    }
                    Some(Value::String(url)) if !is_media_url(url) && !(dropped_ok && is_dropped_ref(url)) => {
                        errors.push(format!(
                            "{at}.{key}: {}",
                            if dropped_ok {
                                "an Image loads only from an https link or a dropped/<name> file"
                            } else {
                                "media loads only from https links"
                            }
                        ));
                    }
                    Some(Value::Object(m)) if m.len() != 1 || !m.get("@path").is_some_and(Value::is_string) => {
                        errors.push(format!("{at}.{key}: a media URL is a literal https link or a plain {{\"@path\": ...}}"));
                    }
                    _ => {}
                }
            }
            if ty == "Text" {
                if let Some(Value::String(text)) = c.get("text") {
                    if markdown_depth(text) > MAX_MARKDOWN_DEPTH {
                        errors.push(format!("{at}.text: Markdown nested deeper than {MAX_MARKDOWN_DEPTH} levels"));
                    }
                }
            }
        }
    }
    check_calls(errors, &Value::Object(c.clone()), at);
}

// --- Interactive containers group

/// The app's own chords, on macOS and elsewhere, as `lib/keybindings.ts`
/// spells a chord (`ctrl+alt+shift+meta+key`): every default binding and the
/// window's and system's chords. A client test holds it to the app's list.
static APP_SHORTCUTS: LazyLock<[HashSet<String>; 2]> = LazyLock::new(|| {
    let raw: Value = serde_json::from_str(include_str!("plugin_catalog_containers.json")).unwrap_or(Value::Null);
    let list = |os: &str| raw["appShortcuts"][os].as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
    [list("mac"), list("other")]
});

/// A Hotkey's [keys] (`mod+shift+r`) in that form on macOS ([mac]) or elsewhere; None for a modifier named twice.
fn hotkey_chord(keys: &str, mac: bool) -> Option<String> {
    let mut parts: Vec<&str> = keys.split('+').collect();
    let key = parts.pop()?;
    let mut held = [false; 4]; // ctrl alt shift meta
    for part in parts {
        let at = match part {
            "mod" if mac => 3,
            "mod" | "ctrl" => 0,
            "alt" => 1,
            "shift" => 2,
            "meta" => 3,
            _ => return None,
        };
        if std::mem::replace(&mut held[at], true) {
            return None;
        }
    }
    let names = ["ctrl", "alt", "shift", "meta"];
    let mut out: Vec<&str> = names.iter().zip(held).filter(|(_, on)| *on).map(|(n, _)| *n).collect();
    out.push(key);
    Some(out.join("+"))
}

/// Why a Hotkey on [keys] is off for the operator, or None: it would type
/// into a field (a printable key needs mod, ctrl or meta, a navigation key
/// one of those or alt), or it is one of the app's own shortcuts. The client
/// skips such a Hotkey without a word, and one on a chord the operator has
/// rebound an action to, which only it can know.
fn hotkey_warning(keys: &str) -> Option<String> {
    let mut parts: Vec<&str> = keys.split('+').collect();
    let key = parts.pop().unwrap_or_default();
    let command = parts.iter().any(|p| matches!(*p, "mod" | "ctrl" | "meta"));
    let alt = parts.contains(&"alt");
    let navigation = matches!(
        key,
        "arrowup" | "arrowdown" | "arrowleft" | "arrowright" | "enter" | "space" | "backspace" | "delete" | "home" | "end" | "pageup" | "pagedown"
    );
    if (key.chars().count() == 1 && !command) || (navigation && !command && !alt) {
        return Some(format!("{keys} would type into a field, so this Hotkey is off and not shown; add mod (Cmd on macOS, Ctrl elsewhere)"));
    }
    let on: Vec<&str> = [(true, "macOS"), (false, "Windows and Linux")]
        .into_iter()
        .filter(|(mac, _)| hotkey_chord(keys, *mac).is_some_and(|c| APP_SHORTCUTS[usize::from(!*mac)].contains(&c)))
        .map(|(_, os)| os)
        .collect();
    (!on.is_empty()).then(|| {
        format!("{keys} is one of CommandSlate's own shortcuts on {}, so this Hotkey is off there and not shown; pick another, such as mod+shift+u or mod+alt+r", on.join(" and "))
    })
}

/// What plugin_save saves but warns of: a Hotkey the operator will never see or fire.
pub fn plugin_warnings(args: &Map<String, Value>) -> Vec<String> {
    let Some(Value::Array(components)) = args.get("components") else { return Vec::new() };
    components
        .iter()
        .enumerate()
        .filter_map(|(i, c)| {
            let c = c.as_object()?;
            (c.get("component")?.as_str()? == "Hotkey").then_some(())?;
            hotkey_warning(c.get("keys")?.as_str()?).map(|w| format!("components[{i}].keys: {w}"))
        })
        .collect()
}

fn known_function(name: Option<&Value>) -> bool {
    match name {
        Some(Value::String(n)) => n == "@index" || CATALOG.functions.contains_key(n),
        _ => false,
    }
}

fn check_calls(errors: &mut Vec<String>, v: &Value, at: &str) {
    match v {
        Value::Object(m) => {
            if m.contains_key("@call") {
                let name = m.get("@call");
                if !known_function(name) {
                    let shown = dart_string(name.unwrap_or(&Value::Null));
                    errors.push(format!("{at}.@call: no function \"{shown}\" in the deck catalog"));
                }
                if let Some(id) = m.get("catalogId").filter(|c| !c.is_null()) {
                    if id.as_str() != Some(CATALOG_ID) {
                        errors.push(format!("{at}.catalogId: only the deck catalog is available"));
                    }
                }
            }
            if let Some(Value::Object(call)) = m.get("functionCall") {
                let name = call.get("@call").and_then(Value::as_str);
                if !matches!(name, Some("openUrl" | "copyText")) {
                    errors.push(format!("{at}.functionCall: an action may call only openUrl or copyText"));
                } else if name == Some("openUrl") {
                    if let Some(Value::String(url)) = call.get("args").and_then(|a| a.as_object()).and_then(|a| a.get("url")) {
                        if !is_openable_url(url) {
                            errors.push(format!("{at}.functionCall.args.url: openUrl opens only http and https links"));
                        }
                    }
                }
            }
            for (key, value) in m {
                check_calls(errors, value, &format!("{at}.{key}"));
            }
        }
        Value::Array(a) => {
            for (i, item) in a.iter().enumerate() {
                check_calls(errors, item, &format!("{at}[{i}]"));
            }
        }
        Value::String(s) => {
            static CALL: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\$\{\s*([A-Za-z_@][A-Za-z0-9_]*)\s*\(").unwrap());
            for m in CALL.captures_iter(s) {
                if !known_function(Some(&Value::String(m[1].to_string()))) {
                    errors.push(format!("{at}: no function \"{}\" in the deck catalog", &m[1]));
                }
            }
        }
        _ => {}
    }
}

/// An integer parse that allows white space around it and a sign.
fn dart_int(s: &str) -> Option<i64> {
    let t = dart_trim(s);
    let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    t.parse::<i64>().ok()
}

/// An absolute list template path must hold a list
/// where the data has a value there.
fn check_templates(errors: &mut Vec<String>, components: &[&Map<String, Value>], data: &Value) {
    for (i, c) in components.iter().enumerate() {
        let Some(path) = c.get("children").and_then(|ch| ch.as_object()).and_then(|ch| ch.get("path")).and_then(Value::as_str) else {
            continue;
        };
        if !path.starts_with('/') {
            continue;
        }
        let mut at = Some(data);
        for raw in path.split('/').skip(1) {
            let key = raw.replace("~1", "/").replace("~0", "~");
            at = match at {
                Some(Value::Object(m)) => m.get(&key),
                Some(Value::Array(a)) => dart_int(&key).filter(|n| *n >= 0 && (*n as usize) < a.len()).map(|n| &a[n as usize]),
                _ => None,
            };
            if at.is_none_or(Value::is_null) {
                at = None;
                break;
            }
        }
        if at.is_some_and(|v| !v.is_array()) {
            errors.push(format!("components[{i}].children.path: {path} holds no list in the data model"));
        }
    }
}

/// A media URL bound to data an input writes would load
/// what the operator types, keystroke by keystroke, with no click.
fn check_media_paths(errors: &mut Vec<String>, components: &[&Map<String, Value>]) {
    let segments = |p: &str| -> Vec<String> { p.split('/').filter(|s| !s.is_empty()).map(String::from).collect() };
    let starts = |a: &[String], b: &[String]| b.len() <= a.len() && a[..b.len()] == *b;
    let ends = |a: &[String], b: &[String]| b.len() <= a.len() && a[a.len() - b.len()..] == *b;
    let meet = |a: &[String], b: &[String]| starts(a, b) || starts(b, a) || ends(a, b) || ends(b, a);
    let bound =
        |v: Option<&Value>| v.and_then(|v| v.get("@path")).filter(|_| v.is_some_and(Value::is_object)).and_then(Value::as_str).map(String::from);
    let inputs: Vec<Vec<String>> = components
        .iter()
        .filter_map(|c| {
            let key = input_property(c.get("component").and_then(Value::as_str)?)?;
            bound(c.get(key)).map(|p| segments(&p))
        })
        .collect();
    if inputs.is_empty() {
        return;
    }
    for (i, c) in components.iter().enumerate() {
        let ty = c.get("component").and_then(Value::as_str).unwrap_or_default();
        for key in media_properties(ty) {
            if let Some(path) = bound(c.get(*key)).map(|p| segments(&p)) {
                if inputs.iter().any(|input| meet(&path, input)) {
                    errors.push(format!("components[{i}].{key}: a media URL may not read data an input writes"));
                }
            }
        }
    }
}

/// `Uri.tryParse(url.trim())`'s scheme (lowercased) and host.
fn scheme_and_host(url: &str) -> Option<(String, String)> {
    let url = dart_trim(url);
    let colon = url.find(':')?;
    let scheme = &url[..colon];
    let mut chars = scheme.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphabetic()) || !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return Some((String::new(), String::new()));
    }
    let rest = &url[colon + 1..];
    let host = match rest.strip_prefix("//") {
        Some(after) => {
            let authority = after.split(['/', '?', '#']).next().unwrap_or_default();
            let authority = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
            if authority.starts_with('[') {
                authority.split(']').next().map(|h| format!("{h}]")).unwrap_or_default()
            } else {
                authority.split(':').next().unwrap_or_default().to_string()
            }
        }
        None => String::new(),
    };
    Some((scheme.to_ascii_lowercase(), host))
}

pub fn is_media_url(url: &str) -> bool {
    scheme_and_host(url).is_some_and(|(s, h)| s == "https" && !h.is_empty())
}

pub fn is_openable_url(url: &str) -> bool {
    scheme_and_host(url).is_some_and(|(s, h)| (s == "http" || s == "https") && !h.is_empty())
}

/// An upper bound on how deep [text] nests as Markdown, over UTF-16 code
/// units.
pub fn markdown_depth(text: &str) -> usize {
    let mut deepest = 0;
    for line in text.split('\n') {
        let u: Vec<u16> = line.encode_utf16().collect();
        let mut at = 0;
        let mut markers = 0;
        while let Some(end) = block_marker(&u, at) {
            if end <= at {
                break;
            }
            markers += 1;
            at = end;
        }
        if markers == 0 {
            continue;
        }
        let mut indent = 0;
        for c in &u {
            match c {
                0x20 => indent += 1,
                0x09 => indent += 4,
                _ => break,
            }
        }
        deepest = deepest.max(markers + indent / 2);
    }
    let u: Vec<u16> = text.encode_utf16().collect();
    let blank = |i: isize| -> bool {
        if i < 0 || i as usize >= u.len() {
            return true;
        }
        char::from_u32(u[i as usize] as u32).is_some_and(|c| c.is_whitespace() || c == '\u{feff}')
    };
    let (mut brackets, mut parens, mut emphasis) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < u.len() {
        let c = u[i];
        match c {
            0x5b => brackets += 1,
            0x5d => brackets = brackets.saturating_sub(1),
            0x28 => parens += 1,
            0x29 => parens = parens.saturating_sub(1),
            0x2a | 0x5f | 0x7e => {
                let mut end = i;
                while end < u.len() && u[end] == c {
                    end += 1;
                }
                let run = end - i;
                let opens = !blank(end as isize);
                let closes = !blank(i as isize - 1);
                if opens && !closes {
                    emphasis += run;
                } else if closes && !opens {
                    emphasis = emphasis.saturating_sub(run);
                }
                i = end - 1;
            }
            _ => {}
        }
        deepest = deepest.max(brackets).max(parens).max(emphasis);
        i += 1;
    }
    deepest
}

/// The end of a Markdown block marker at [at]: `[ \t]*` then `>`,
/// a bullet before white space or the end, or an ordinal like `1.`.
fn block_marker(u: &[u16], from: usize) -> Option<usize> {
    let mut k = from;
    while k < u.len() && (u[k] == 0x20 || u[k] == 0x09) {
        k += 1;
    }
    let gap = |i: usize| i >= u.len() || u[i] == 0x20 || u[i] == 0x09;
    let c = *u.get(k)?;
    if c == 0x3e {
        return Some(k + 1);
    }
    if matches!(c, 0x2d | 0x2a | 0x2b) && gap(k + 1) {
        return Some(k + 1);
    }
    let start = k;
    while k < u.len() && (0x30..=0x39).contains(&u[k]) && k - start < 9 {
        k += 1;
    }
    if k > start && k < u.len() && matches!(u[k], 0x2e | 0x29) && gap(k + 1) {
        return Some(k + 1);
    }
    None
}

// ---- the strict A2UI pass

fn escape(s: &str) -> String {
    s.replace('~', "~0").replace('/', "~1")
}

/// An envelope pointer as the paths the agent sent.
fn agent_path(pointer: &str) -> String {
    if pointer.is_empty() || pointer == "/" {
        return "components".into();
    }
    let mut segments: Vec<String> = pointer.split('/').filter(|s| !s.is_empty()).map(|s| s.replace("~1", "/").replace("~0", "~")).collect();
    if segments.first().is_some_and(|s| s == "createSurface") {
        segments.remove(0);
    }
    if segments.is_empty() {
        return "components".into();
    }
    let mut out = segments[0].clone();
    for s in &segments[1..] {
        if !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()) {
            out.push_str(&format!("[{s}]"));
        } else {
            out.push_str(&format!(".{s}"));
        }
    }
    out
}

/// One component's failure: a message with no details (at [path] below the
/// component), or a2ui detail lines (each a pointer below it and a message).
enum Failure {
    Plain { path: String, message: String },
    Details(Vec<(String, String)>),
}

/// Schema errors as (pointer, message), the
/// combinators last.
fn details(errors: &[plugin_schema::Error], base: &str) -> Vec<(String, String)> {
    static MISSING: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"Required property "([^"]+)""#).unwrap());
    let ordered = errors.iter().filter(|e| !e.kind.is_combinator()).chain(errors.iter().filter(|e| e.kind.is_combinator()));
    ordered
        .map(|e| {
            let mut pointer: String = format!("{base}{}", e.path.iter().map(|p| format!("/{}", escape(p))).collect::<String>());
            if e.kind == plugin_schema::Kind::RequiredPropertyMissing {
                if let Some(m) = e.details.as_deref().and_then(|d| MISSING.captures(d)) {
                    pointer = format!("{pointer}/{}", escape(&m[1]));
                }
            }
            if pointer.is_empty() {
                pointer = "/".into();
            }
            (pointer, e.to_error_string())
        })
        .collect()
}

fn uax31(s: &str, leading_at: bool) -> bool {
    static ID: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[\p{XID_Start}_]\p{XID_Continue}*$").unwrap());
    let candidate = if leading_at { s.strip_prefix('@').unwrap_or(s) } else { s };
    !candidate.is_empty() && ID.is_match(candidate)
}

/// Checks the call envelopes of one component property.
fn call_envelopes(node: &Value, id: &str, path: &str) -> Option<Failure> {
    match node {
        Value::Array(a) => a.iter().enumerate().find_map(|(i, v)| call_envelopes(v, id, &format!("{path}/{i}"))),
        Value::Object(m) => {
            if let Some(Value::String(name)) = m.get("@call") {
                let subject = format!("Function call '{name}' in component '{id}'");
                let plain = |suffix: &str, message: String| Some(Failure::Plain { path: format!("{path}{suffix}"), message });
                let args = m.get("args").filter(|a| !a.is_null());
                if args.is_some_and(|a| !a.is_object()) {
                    return plain("/args", format!("{subject} has non-object 'args'."));
                }
                if name.starts_with('@') {
                    if name != "@index" {
                        return plain(
                            "",
                            format!("{subject} names an unknown system function. The '@' namespace is reserved; only '@index' is defined."),
                        );
                    }
                    if m.contains_key("catalogId") {
                        return plain(
                            "/catalogId",
                            format!("{subject} names a catalogId, but '@index' is a system function and belongs to no catalog."),
                        );
                    }
                    if let Some(Value::Object(args)) = args {
                        if let Some(k) = args.keys().find(|k| *k != "offset") {
                            return plain(
                                &format!("/args/{}", escape(k)),
                                format!("{subject} has unknown argument '{k}'; '@index' takes only 'offset'."),
                            );
                        }
                    }
                } else {
                    if !uax31(name, false) {
                        return plain("", format!("{subject} does not name a valid UAX #31 identifier."));
                    }
                    if m.get("catalogId").is_some_and(|c| !c.is_null() && !c.is_string()) {
                        return plain("/catalogId", format!("{subject} has a non-string 'catalogId'."));
                    }
                }
            }
            m.iter().find_map(|(k, v)| call_envelopes(v, id, &format!("{path}/{}", escape(k))))
        }
        _ => None,
    }
}

/// Reserved keys and each call's arguments against its
/// function's schema.
fn nested(value: &Value, path: &str, id: &str) -> Option<Failure> {
    match value {
        Value::Array(a) => a.iter().enumerate().find_map(|(i, v)| nested(v, &format!("{path}/{i}"), id)),
        Value::Object(m) => {
            static RESERVED: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^@([^@]|$)").unwrap());
            for key in m.keys() {
                if RESERVED.is_match(key) && key != "@path" && key != "@call" {
                    return Some(Failure::Plain {
                        path: format!("{path}/{}", escape(key)),
                        message: format!(
                            "Unrecognized reserved protocol directive '{key}' in v1.0 dynamic object. Reserved keys must be in @path, @call, or escaped with prefix doubling (e.g. '@{key}')."
                        ),
                    });
                }
            }
            let name = if path.is_empty() { None } else { m.get("@call").and_then(Value::as_str).filter(|n| !n.is_empty()) };
            if let Some(name) = name {
                let empty = Map::new();
                let args = match m.get("args") {
                    None | Some(Value::Null) => &empty,
                    Some(Value::Object(a)) => a,
                    Some(_) => {
                        return Some(Failure::Plain {
                            path: format!("{path}/args"),
                            message: format!("Call to '{name}' passes 'args' that is not an object."),
                        })
                    }
                };
                if args.len() > 20 {
                    return Some(Failure::Plain {
                        path: path.into(),
                        message: format!("Function call '{name}' exceeds maximum allowed arguments count (20)"),
                    });
                }
                if !uax31(name, true) {
                    return Some(Failure::Plain { path: path.into(), message: format!("Function name '{name}' must be a valid UAX #31 identifier") });
                }
                for arg in args.keys() {
                    if !uax31(arg, true) {
                        return Some(Failure::Plain {
                            path: format!("{path}/args/{}", escape(arg)),
                            message: format!("Function argument '{arg}' in function '{name}' must be a valid UAX #31 identifier"),
                        });
                    }
                }
                for (k, v) in args {
                    if let Some(f) = nested(v, &format!("{path}/args/{}", escape(k)), id) {
                        return Some(f);
                    }
                }
                if !name.starts_with('@') {
                    let Some(schema) = CATALOG.functions.get(name) else {
                        let message = format!(
                            "In component '{id}': Unrecognized function '{name}': Catalog '{CATALOG_ID}' declares no function named '{name}'."
                        );
                        return Some(Failure::Details(vec![(path.into(), message)]));
                    };
                    let errors = plugin_schema::validate(schema, &Value::Object(args.clone()));
                    if !errors.is_empty() {
                        return Some(Failure::Details(details(&errors, &format!("{path}/args"))));
                    }
                }
                return None;
            }
            m.iter().find_map(|(k, v)| nested(v, &format!("{path}/{}", escape(k)), id))
        }
        _ => None,
    }
}

/// One component's checks, in a2ui_core's order.
fn component_failure(c: &Map<String, Value>) -> Option<Failure> {
    let Some(id) = c.get("id").and_then(Value::as_str) else {
        return Some(Failure::Plain { path: "/id".into(), message: "Component missing an 'id'.".into() });
    };
    let ty = c.get("component").and_then(Value::as_str).unwrap_or_default();
    if !uax31(id, false) {
        let message = format!("Component id '{id}' must be a valid UAX #31 identifier");
        return Some(Failure::Details(vec![("/id".into(), message)]));
    }
    for (key, value) in c {
        if let Some(f) = call_envelopes(value, id, &format!("/{}", escape(key))) {
            return Some(f);
        }
    }
    let schema = CATALOG.components.get(ty)?;
    let envelope = ["id", "component", "@catalogId", "catalogId", "@metadata", "metadata", "@accessibility", "accessibility", "@checks", "checks"];
    let checkable = CATALOG.declared.get(ty).is_some_and(|d| d.contains("@checks"));
    let target: Map<String, Value> = c
        .iter()
        .filter(|(k, _)| {
            let k = k.as_str();
            !(envelope.contains(&k) && (checkable || (k != "@checks" && k != "checks")))
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if let Some(f) = nested(&Value::Object(target.clone()), "", id) {
        return Some(f);
    }
    let errors = plugin_schema::validate(schema, &Value::Object(target));
    if !errors.is_empty() {
        return Some(Failure::Details(details(&errors, "")));
    }
    // The mixins a plugin may carry.
    let mut fields = vec![("@accessibility", "accessibility"), ("accessibility", "accessibility")];
    if checkable {
        fields.extend([("@checks", "checks"), ("checks", "checks")]);
    }
    for (wire, kind) in fields {
        let Some(value) = c.get(wire) else { continue };
        let base = format!("/{wire}");
        if let Some(f) = nested(value, &base, id) {
            return Some(f);
        }
        let errors = plugin_schema::validate(&CATALOG.envelope[kind], value);
        if !errors.is_empty() {
            return Some(Failure::Details(details(&errors, &base)));
        }
    }
    None
}

/// The component-relative path and the guard's `at`: each failure's lines.
fn failure_lines(index: usize, failure: Failure) -> Vec<String> {
    let component = format!("/components/{index}");
    match failure {
        Failure::Plain { path, message } => {
            let detail = if path.is_empty() { component.clone() } else { path };
            let at = if detail.starts_with("/components/") { agent_path(&detail) } else { agent_path(&format!("{component}{detail}")) };
            vec![format!("{at}: {message}")]
        }
        Failure::Details(lines) => lines
            .into_iter()
            .map(|(pointer, message)| {
                let at = if pointer.starts_with("/components/") {
                    agent_path(&pointer)
                } else if pointer == "/" {
                    agent_path(&component)
                } else {
                    agent_path(&format!("{component}{pointer}"))
                };
                format!("{at}: {message}")
            })
            .collect(),
    }
}

/// The ids component [c] points at, with the field each is named in.
fn references(c: &Map<String, Value>) -> Vec<(String, String)> {
    let ty = c.get("component").and_then(Value::as_str).unwrap_or_default();
    let Some(fields) = CATALOG.refs.get(ty) else { return Vec::new() };
    let names = |k: &str| -> Vec<String> {
        fields.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
    };
    let (single, list) = (names("single"), names("list"));
    let nested: HashMap<String, Vec<String>> = fields
        .get("nested")
        .and_then(Value::as_object)
        .map(|n| {
            n.iter().map(|(k, v)| (k.clone(), v.as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect())).collect()
        })
        .unwrap_or_default();
    fn pointers(value: &Value, path: &str, nested: &HashMap<String, Vec<String>>, out: &mut Vec<(String, String)>) {
        match value {
            Value::String(s) => out.push((s.clone(), path.into())),
            Value::Array(a) => {
                for (i, v) in a.iter().enumerate() {
                    pointers(v, &format!("{path}[{i}]"), nested, out);
                }
            }
            Value::Object(m) => {
                if let (Some(Value::String(template)), Some(Value::String(_))) = (m.get("componentId"), m.get("path")) {
                    out.push((template.clone(), format!("{path}.componentId")));
                    return;
                }
                let property = path.split('[').next().unwrap_or_default().split('.').next().unwrap_or_default();
                if let Some(allowed) = nested.get(property) {
                    if !path.contains('.') {
                        for (k, v) in m {
                            if allowed.contains(k) {
                                pointers(v, &format!("{path}.{k}"), nested, out);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for (key, value) in c {
        if single.contains(key) || list.contains(key) {
            pointers(value, key, &nested, &mut out);
        }
    }
    out
}

/// Checks a components update under the strict config: duplicate ids, the
/// root, dangling references, self-references and cycles, depth, and
/// components the root does not reach.
fn graph_failure(components: &[&Map<String, Value>]) -> Option<String> {
    let mut ids: Vec<String> = Vec::new();
    for c in components {
        if let Some(id) = c.get("id").and_then(Value::as_str) {
            if ids.iter().any(|i| i == id) {
                return Some(format!("Duplicate component ID: {id}"));
            }
            ids.push(id.to_string());
        }
    }
    if ids.is_empty() {
        return None;
    }
    let by_id: HashMap<&str, &Map<String, Value>> =
        components.iter().filter_map(|c| c.get("id").and_then(Value::as_str).map(|id| (id, *c))).collect();
    let refs = |id: &str| by_id.get(id).map(|c| references(c)).unwrap_or_default();
    let set: HashSet<&str> = ids.iter().map(String::as_str).collect();
    if !set.contains("root") {
        return Some("Missing root component: No component has id='root'".into());
    }
    let mut sorted: Vec<&str> = set.iter().copied().collect();
    sorted.sort();
    for id in &sorted {
        for (to, field) in refs(id) {
            if !set.contains(to.as_str()) {
                return Some(format!("Component '{id}' references non-existent component '{to}' in field '{field}'"));
            }
        }
    }
    for id in &ids {
        for (to, field) in refs(id) {
            if to == *id {
                return Some(format!("Self-reference detected: Component '{id}' references itself in field '{field}'"));
            }
        }
    }
    let mut visited: HashSet<String> = HashSet::new();
    let mut stack: Vec<String> = Vec::new();
    fn visit(
        id: &str,
        depth: usize,
        set: &HashSet<&str>,
        refs: &dyn Fn(&str) -> Vec<(String, String)>,
        visited: &mut HashSet<String>,
        stack: &mut Vec<String>,
    ) -> Option<String> {
        if depth > 50 {
            return Some("Global recursion limit exceeded: logical depth > 50".into());
        }
        visited.insert(id.to_string());
        stack.push(id.to_string());
        for (next, _) in refs(id) {
            if !set.contains(next.as_str()) {
                continue;
            }
            if stack.contains(&next) {
                return Some(format!("Circular reference detected involving component '{next}'"));
            }
            if !visited.contains(&next) {
                if let Some(f) = visit(&next, depth + 1, set, refs, visited, stack) {
                    return Some(f);
                }
            }
        }
        stack.pop();
        None
    }
    if let Some(f) = visit("root", 0, &set, &refs, &mut visited, &mut stack) {
        return Some(f);
    }
    let reachable = visited.clone();
    for id in &sorted {
        if !visited.contains(*id) {
            if let Some(f) = visit(id, 0, &set, &refs, &mut visited, &mut stack) {
                return Some(f);
            }
        }
    }
    let orphans: Vec<&&str> = sorted.iter().filter(|id| !reachable.contains(**id)).collect();
    orphans.first().map(|first| format!("Component '{first}' is not reachable from 'root'"))
}

/// A data-model path as A2UI writes one.
fn path_ok(path: &str) -> bool {
    static PATH: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^(?:(?:/(?:[^~/]|~[01])*)*|(?:[^~/]|~[01])+(?:/(?:[^~/]|~[01])*)*)$").unwrap());
    PATH.is_match(path)
}

/// Checks paths and recursion over the components: each binding's and
/// template's path.
fn path_failure(v: &Value) -> Option<String> {
    match v {
        Value::Array(a) => a.iter().find_map(path_failure),
        Value::Object(m) => {
            let path = if m.get("@path").is_some_and(Value::is_string) {
                m.get("@path")
            } else if m.get("path").is_some_and(Value::is_string) && m.get("componentId").is_some_and(Value::is_string) {
                m.get("path")
            } else {
                None
            };
            if let Some(Value::String(p)) = path {
                if !path_ok(p) {
                    return Some(format!("Invalid path syntax: '{p}'"));
                }
            }
            m.values().find_map(path_failure)
        }
        _ => None,
    }
}

/// The plugin as one strict `createSurface`, or every problem.
pub fn strict(_id: &str, components: &[Value], data: &Value) -> Vec<String> {
    if let Some(why) = path_failure(&Value::Array(components.to_vec())) {
        return vec![format!("components: {why}")];
    }
    let list: Vec<&Map<String, Value>> = components.iter().filter_map(Value::as_object).collect();
    for (i, c) in list.iter().enumerate() {
        if let Some(f) = component_failure(c) {
            return failure_lines(i, f);
        }
    }
    if let Some(why) = graph_failure(&list) {
        return vec![format!("components: {why}")];
    }
    // The data model goes in key by key, as `createSurface` sets it.
    let mut model = json!({});
    if let Value::Object(data) = data {
        for (key, value) in data {
            if key.is_empty() {
                if let Value::Object(root) = &mut model {
                    if value.is_null() {
                        root.remove("");
                    } else {
                        root.insert(String::new(), value.clone());
                    }
                }
                continue;
            }
            let pointer = format!("/{}", escape(key));
            if let Err(why) = data_set(&mut model, &pointer, value.clone()) {
                return vec![format!("{}: {why}", agent_path(&pointer))];
            }
        }
    }
    Vec::new()
}

/// JSON Pointer writes with a2ui_core's rules: missing parents made (a list before a numeric segment), a null deletes, lists
/// grow up to index 10000.
pub fn data_set(root: &mut Value, path: &str, value: Value) -> Result<(), String> {
    static BAD_ESCAPE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"~([^01]|$)").unwrap());
    if BAD_ESCAPE.is_match(path) {
        return Err(format!("Invalid escape sequence in path '{path}': '~' must be followed by '0' or '1'."));
    }
    let segments: Vec<String> = if path.is_empty() || path == "/" {
        Vec::new()
    } else {
        path.split('/').filter(|s| !s.is_empty()).map(|s| s.replace("~1", "/").replace("~0", "~")).collect()
    };
    for s in &segments {
        if ["__proto__", "constructor", "prototype"].contains(&s.as_str()) {
            return Err(format!("Forbidden path segment '{s}' in path '{path}'."));
        }
    }
    let index = |s: &str| -> Option<i64> {
        static NUM: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^(?:0|[1-9][0-9]*)$").unwrap());
        NUM.is_match(s).then(|| s.parse::<i64>().ok()).flatten()
    };
    if segments.is_empty() {
        *root = if value.is_null() { json!({}) } else { value };
        return Ok(());
    }
    if value.is_null() && !has(root, &segments, &index) {
        return Ok(());
    }
    if !root.is_object() && !root.is_array() {
        return Err(format!("Cannot set path '{path}': the data model root is a primitive value."));
    }
    let mut current = root;
    for i in 0..segments.len() - 1 {
        let segment = &segments[i];
        let next_numeric = index(&segments[i + 1]).is_some();
        let fresh = || if next_numeric { json!([]) } else { json!({}) };
        current = match current {
            Value::Object(m) => {
                if m.get(segment).is_none_or(Value::is_null) {
                    m.insert(segment.clone(), fresh());
                }
                m.get_mut(segment).unwrap()
            }
            Value::Array(a) => {
                let Some(n) = index(segment) else {
                    return Err(format!("Cannot use non-numeric segment '{segment}' on a list."));
                };
                if !(0..=10000).contains(&n) {
                    return Err(format!("List index out of bounds: {n} (max 10000)"));
                }
                let n = n as usize;
                while a.len() <= n {
                    a.push(Value::Null);
                }
                if a[n].is_null() {
                    a[n] = fresh();
                }
                &mut a[n]
            }
            _ => return Err(format!("Cannot set path '{path}': intermediate segment '{segment}' is a primitive.")),
        };
    }
    let last = segments.last().unwrap();
    match current {
        Value::Object(m) => {
            if value.is_null() {
                m.shift_remove(last);
            } else {
                m.insert(last.clone(), value);
            }
        }
        Value::Array(a) => {
            let Some(n) = index(last) else { return Err(format!("Cannot use non-numeric segment '{last}' on a list.")) };
            if !(0..=10000).contains(&n) {
                return Err(format!("List index out of bounds: {n} (max 10000)"));
            }
            let n = n as usize;
            if !value.is_null() {
                while a.len() <= n {
                    a.push(Value::Null);
                }
                a[n] = value;
            } else if n < a.len() {
                a[n] = Value::Null;
            }
        }
        _ => return Err(format!("Cannot set path '{path}': '{last}' is a property of a primitive value.")),
    }
    Ok(())
}

fn has(root: &Value, segments: &[String], index: &dyn Fn(&str) -> Option<i64>) -> bool {
    let mut node = root;
    for s in segments {
        node = match node {
            Value::Object(m) => match m.get(s) {
                Some(v) => v,
                None => return false,
            },
            Value::Array(a) => match index(s).filter(|n| (*n as usize) < a.len()) {
                Some(n) => &a[n as usize],
                None => return false,
            },
            _ => return false,
        };
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `plugin_catalog.json` is the deck catalog both clients match:
    /// `protocol/a2ui-deck-catalog.json`'s components, properties and functions.
    #[test]
    fn the_deck_catalog_matches_the_manifest() {
        let manifest: Value = serde_json::from_str(include_str!("../../../../protocol/a2ui-deck-catalog.json")).unwrap();
        let names = |v: &Value| -> HashSet<String> { v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect() };
        let ours: HashSet<String> = CATALOG.components.keys().cloned().collect();
        let mut theirs = names(&manifest["basicComponents"]);
        theirs.extend(manifest["components"].as_object().unwrap().keys().cloned());
        assert_eq!(ours, theirs);
        for (name, spec) in manifest["components"].as_object().unwrap() {
            let props: HashSet<String> = spec["properties"].as_object().unwrap().keys().cloned().collect();
            assert_eq!(CATALOG.declared[name], props, "{name}");
        }
        let mut functions = names(&manifest["basicFunctions"]);
        functions.extend(manifest["functions"].as_object().unwrap().keys().cloned());
        assert_eq!(CATALOG.functions.keys().cloned().collect::<HashSet<_>>(), functions);
        for (ty, keys) in [("Image", vec!["url"]), ("Video", vec!["url", "posterUrl"]), ("AudioPlayer", vec!["url"])] {
            let listed: Vec<&str> = manifest["mediaUrlProperties"][ty].as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect();
            assert_eq!(listed, keys);
            assert_eq!(media_properties(ty), keys.as_slice());
        }
    }

    /// A chat plugin of one Chart with [chart]'s properties over a bar chart's.
    fn chart_plugin(chart: Value) -> Map<String, Value> {
        let mut c = json!({"id": "root", "component": "Chart", "type": "bar", "data": {"@path": "/rows"}, "x": "day", "series": [{"key": "n", "label": "Runs"}]});
        for (k, v) in chart.as_object().unwrap() {
            if v.is_null() {
                c.as_object_mut().unwrap().remove(k);
            } else {
                c[k] = v.clone();
            }
        }
        json!({"id": "chart", "name": "Chart", "placement": "chat", "components": [c], "dataModel": {"rows": [{"day": "Mon", "n": 3}]}})
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn a_chart_of_every_type_passes() {
        for ty in ["bar", "line", "area", "pie", "donut"] {
            assert_eq!(check_plugin(&chart_plugin(json!({"type": ty}))), Vec::<String>::new(), "{ty}");
        }
        let full = json!({"title": {"@path": "/t"}, "stacked": true, "format": "compact", "unit": "ms", "height": 240, "weight": 1, "data": [{"day": "Mon", "n": 3}]});
        assert_eq!(check_plugin(&chart_plugin(full)), Vec::<String>::new());
    }

    #[test]
    fn a_malformed_chart_is_refused_with_its_path() {
        let refused = |chart: Value| {
            let errors = check_plugin(&chart_plugin(chart.clone()));
            assert!(!errors.is_empty(), "{chart} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(json!({"type": "scatter"}));
        refused(json!({"type": null}));
        refused(json!({"x": null}));
        refused(json!({"data": "rows"}));
        refused(json!({"data": [1, 2]}));
        refused(json!({"series": []}));
        refused(json!({"series": [{"label": "no key"}]}));
        refused(json!({"series": (0..9).map(|i| json!({"key": format!("k{i}")})).collect::<Vec<_>>()}));
        refused(json!({"height": 2000}));
        refused(json!({"colors": ["red"]}));
        let errors = check_plugin(&chart_plugin(json!({"colors": ["red"]})));
        assert_eq!(errors, vec!["components[0].colors: Chart has no property colors".to_string()]);
    }

    /// A chat plugin of one EChart with [props] over a bar chart's option.
    fn echart_plugin(props: Value) -> Map<String, Value> {
        let option = json!({"xAxis": {"type": "category"}, "yAxis": {}, "tooltip": {"trigger": "axis", "formatter": "<b>{b}</b>: {c}"}, "series": [{"type": "bar", "encode": {"x": "day", "y": "n"}}]});
        let mut c = json!({"id": "root", "component": "EChart", "option": option, "data": {"@path": "/rows"}});
        for (k, v) in props.as_object().unwrap() {
            if v.is_null() {
                c.as_object_mut().unwrap().remove(k);
            } else {
                c[k] = v.clone();
            }
        }
        json!({"id": "echart", "name": "EChart", "placement": "chat", "components": [c], "dataModel": {"rows": [{"day": "Mon", "n": 3}]}})
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn an_echart_of_any_option_passes() {
        assert_eq!(check_plugin(&echart_plugin(json!({}))), Vec::<String>::new());
        assert_eq!(check_plugin(&echart_plugin(json!({"data": null}))), Vec::<String>::new());
        let full = json!({"title": {"@path": "/t"}, "height": 640, "weight": 1, "data": [{"day": "Mon", "n": 3}], "option": {"series": [{"type": "sankey", "data": [{"name": "a"}, {"name": "b"}], "links": [{"source": "a", "target": "b", "value": 1}]}]}});
        assert_eq!(check_plugin(&echart_plugin(full)), Vec::<String>::new());
    }

    #[test]
    fn a_malformed_echart_is_refused_with_its_path() {
        let refused = |props: Value| {
            let errors = check_plugin(&echart_plugin(props.clone()));
            assert!(!errors.is_empty(), "{props} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(json!({"option": null}));
        refused(json!({"option": [1, 2]}));
        refused(json!({"option": "bar"}));
        refused(json!({"data": "rows"}));
        refused(json!({"height": 700}));
        refused(json!({"height": 100}));
        let errors = check_plugin(&echart_plugin(json!({"script": "x"})));
        assert_eq!(errors, vec!["components[0].script: EChart has no property script".to_string()]);
    }

    /// A chat plugin of [components] over a data model with a dropped wallpaper.
    fn plugin_of(components: Value) -> Map<String, Value> {
        json!({"id": "wall", "name": "Wallpaper", "placement": "chat", "components": components, "dataModel": {"wall": {"path": "dropped/beach.png"}, "accent": "#7c9cff"}})
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn the_dropped_file_property_list_matches_the_manifest() {
        let manifest: Value = serde_json::from_str(include_str!("../../../../protocol/a2ui-deck-catalog.json")).unwrap();
        let listed: Vec<&str> = manifest["droppedFileProperties"]["Image"].as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect();
        assert_eq!(listed, dropped_file_properties("Image"));
        assert!(dropped_file_properties("Video").is_empty() && dropped_file_properties("AudioPlayer").is_empty());
    }

    #[test]
    fn a_file_drop_feeding_an_image_with_swatches_passes() {
        let components = json!([
            {"id": "root", "component": "Column", "children": ["drop", "preview", "chip", "pick", "fixed"]},
            {"id": "drop", "component": "FileDrop", "value": {"@path": "/wall"}, "accept": "image/*", "maxSize": 20_971_520, "label": "Drop a wallpaper",
             "action": {"event": {"name": "createTheme", "userMessage": "Make a theme from this wallpaper", "context": {"wallpaper": {"@path": "/wall/path"}}}}},
            {"id": "preview", "component": "Image", "url": {"@path": "/wall/path"}},
            {"id": "chip", "component": "ColorSwatch", "color": {"@path": "/accent"}, "label": "Accent", "background": "#0f1115", "size": "large"},
            {"id": "pick", "component": "ColorInput", "value": {"@path": "/accent"}, "label": "Accent"},
            {"id": "fixed", "component": "Image", "url": "dropped/beach 2.png"}
        ]);
        assert_eq!(check_plugin(&plugin_of(components)), Vec::<String>::new());
    }

    #[test]
    fn an_image_reads_only_one_file_straight_inside_dropped() {
        for bad in ["dropped/", "dropped/..", "dropped/../secret.png", "dropped/a/b.png", "dropped/a\\b.png"] {
            let errors = check_plugin(&plugin_of(json!([{"id": "root", "component": "Image", "url": bad}])));
            assert_eq!(errors, vec!["components[0].url: a dropped file is dropped/<name>, one file straight inside the folder".to_string()], "{bad}");
        }
        for bad in ["/Users/me/beach.png", "file:///etc/passwd", "../dropped/beach.png", "Dropped/beach.png"] {
            let errors = check_plugin(&plugin_of(json!([{"id": "root", "component": "Image", "url": bad}])));
            assert_eq!(errors, vec!["components[0].url: an Image loads only from an https link or a dropped/<name> file".to_string()], "{bad}");
        }
        let errors = check_plugin(&plugin_of(json!([{"id": "root", "component": "Video", "url": "dropped/clip.mp4"}])));
        assert_eq!(errors, vec!["components[0].url: media loads only from https links".to_string()]);
    }

    #[test]
    fn a_color_input_may_not_feed_media() {
        let components = json!([
            {"id": "root", "component": "Column", "children": ["pick", "img"]},
            {"id": "pick", "component": "ColorInput", "value": {"@path": "/accent"}},
            {"id": "img", "component": "Image", "url": {"@path": "/accent"}}
        ]);
        assert_eq!(check_plugin(&plugin_of(components)), vec!["components[2].url: a media URL may not read data an input writes".to_string()]);
    }

    #[test]
    fn a_malformed_file_drop_or_swatch_is_refused() {
        let refused = |c: Value| {
            let errors = check_plugin(&plugin_of(json!([c.clone()])));
            assert!(!errors.is_empty(), "{c} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(json!({"id": "root", "component": "FileDrop"}));
        refused(json!({"id": "root", "component": "FileDrop", "value": "dropped/x.png"}));
        refused(json!({"id": "root", "component": "FileDrop", "value": {"@path": "/wall"}, "maxSize": 0}));
        refused(json!({"id": "root", "component": "FileDrop", "value": {"@path": "/wall"}, "maxSize": 67_108_865}));
        refused(json!({"id": "root", "component": "FileDrop", "value": {"@path": "/wall"}, "maxSize": 1.5}));
        refused(json!({"id": "root", "component": "FileDrop", "value": {"@path": "/wall"}, "multiple": "yes"}));
        refused(
            json!({"id": "root", "component": "FileDrop", "value": {"@path": "/wall"}, "action": {"functionCall": {"@call": "formatString", "args": {"value": "x"}}}}),
        );
        refused(json!({"id": "root", "component": "ColorSwatch"}));
        refused(json!({"id": "root", "component": "ColorSwatch", "color": "#fff", "size": "huge"}));
        refused(json!({"id": "root", "component": "ColorInput", "label": "Accent"}));
        let errors = check_plugin(&plugin_of(json!([{"id": "root", "component": "FileDrop", "value": {"@path": "/wall"}, "path": "/etc"}])));
        assert_eq!(errors, vec!["components[0].path: FileDrop has no property path".to_string()]);
    }

    #[test]
    fn the_plugin_guide_examples_pass() {
        let guide = include_str!("../../../../prompts/tools/plugin_spec_guide.md");
        let examples: Vec<Value> =
            guide.lines().filter(|l| l.starts_with("Example")).map(|l| serde_json::from_str(&l[l.find('{').unwrap()..]).unwrap()).collect();
        assert_eq!(examples.len(), 3);
        for e in examples {
            assert_eq!(check_plugin(e.as_object().unwrap()), Vec::<String>::new());
        }
    }

    // --- Inputs group ---

    /// A chat plugin of [components] over a data model each Inputs group control can bind.
    fn inputs_plugin(components: Value) -> Map<String, Value> {
        json!({"id": "inputs", "name": "Inputs", "placement": "chat", "components": components, "dataModel": {
            "when": "2026-12-09T14:30:00", "span": {"start": "2026-12-01", "end": "2026-12-09"}, "on": true, "region": "eu", "regions": [{"label": "Europe", "value": "eu"}],
            "mode": "list", "size": "m", "count": 2, "labels": ["docs"], "price": [10, 40], "query": "select 1;", "notes": "Hi", "url": "https://example.com/a.png"
        }})
        .as_object()
        .cloned()
        .unwrap()
    }

    #[test]
    fn every_inputs_group_component_passes() {
        let checks = json!([{"condition": {"@call": "required", "args": {"value": {"@path": "/region"}}}, "message": "Pick a region"}]);
        let components = json!([
            {"id": "root", "component": "Column", "children": ["when", "span", "on", "region", "mode", "size", "count", "labels", "price", "query", "notes"]},
            {"id": "when", "component": "DateTimeInput", "value": {"@path": "/when"}, "enableDate": true, "enableTime": true, "min": "2026-01-01", "max": {"@path": "/when"}, "label": "Due", "@checks": checks},
            {"id": "span", "component": "DateRange", "value": {"@path": "/span"}, "label": "Window", "startLabel": "From", "endLabel": "To", "min": "2026-01-01", "max": "2026-12-31", "weight": 1},
            {"id": "on", "component": "Switch", "value": {"@path": "/on"}, "label": "Notify me"},
            {"id": "region", "component": "Select", "options": {"@path": "/regions"}, "value": {"@path": "/region"}, "label": "Region", "placeholder": "Pick", "multiple": false, "searchable": true, "@checks": checks},
            {"id": "mode", "component": "SegmentedControl", "options": [{"label": "List", "value": "list"}, {"value": "board"}], "value": {"@path": "/mode"}, "label": "View"},
            {"id": "size", "component": "RadioGroup", "options": [{"value": "s"}, {"value": "m"}], "value": {"@path": "/size"}, "direction": "horizontal"},
            {"id": "count", "component": "NumberStepper", "value": {"@path": "/count"}, "min": 1, "max": 5, "step": 0.5, "label": "Replicas"},
            {"id": "labels", "component": "TagInput", "value": {"@path": "/labels"}, "suggestions": ["docs", "security"], "allowCustom": false, "maxTags": 5, "placeholder": "Add"},
            {"id": "price", "component": "RangeSlider", "value": {"@path": "/price"}, "min": 0, "max": 100, "step": 5, "label": "Price"},
            {"id": "query", "component": "CodeEditor", "value": {"@path": "/query"}, "language": "sql", "rows": 6, "label": "Query"},
            {"id": "notes", "component": "MarkdownEditor", "value": {"@path": "/notes"}, "rows": 4, "placeholder": "Notes"}
        ]);
        assert_eq!(check_plugin(&inputs_plugin(components)), Vec::<String>::new());
    }

    #[test]
    fn a_malformed_inputs_group_component_is_refused() {
        let refused = |c: Value| {
            let errors = check_plugin(&inputs_plugin(json!([c.clone()])));
            assert!(!errors.is_empty(), "{c} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(json!({"id": "root", "component": "DateTimeInput"}));
        refused(json!({"id": "root", "component": "DateTimeInput", "value": {"@path": "/when"}, "enableTime": "yes"}));
        refused(json!({"id": "root", "component": "Switch", "value": {"@path": "/on"}}));
        refused(json!({"id": "root", "component": "Select", "value": {"@path": "/region"}, "options": []}));
        refused(json!({"id": "root", "component": "Select", "value": {"@path": "/region"}, "options": [{"label": "No value"}]}));
        refused(json!({"id": "root", "component": "Select", "value": {"@path": "/region"}, "options": "eu,us"}));
        refused(json!({"id": "root", "component": "RadioGroup", "value": {"@path": "/size"}, "options": [{"value": "s"}], "direction": "diagonal"}));
        refused(json!({"id": "root", "component": "NumberStepper", "value": {"@path": "/count"}, "step": 0}));
        refused(json!({"id": "root", "component": "NumberStepper", "value": {"@path": "/count"}, "step": -1}));
        refused(json!({"id": "root", "component": "TagInput", "value": {"@path": "/labels"}, "maxTags": 0}));
        refused(json!({"id": "root", "component": "RangeSlider", "value": {"@path": "/price"}, "max": 10}));
        refused(json!({"id": "root", "component": "CodeEditor", "value": {"@path": "/query"}, "language": "cobol"}));
        refused(json!({"id": "root", "component": "MarkdownEditor", "value": {"@path": "/notes"}, "rows": 31}));
        let errors = check_plugin(&inputs_plugin(json!([{"id": "root", "component": "CodeEditor", "value": {"@path": "/query"}, "theme": "dark"}])));
        assert_eq!(errors, vec!["components[0].theme: CodeEditor has no property theme".to_string()]);
        let errors =
            check_plugin(&inputs_plugin(json!([{"id": "root", "component": "Switch", "value": {"@path": "/on"}, "label": "On", "style": "x"}])));
        assert_eq!(errors, vec!["components[0].style: Switch has no property style".to_string()]);
    }

    #[test]
    fn an_inputs_group_value_may_not_feed_media() {
        for input in [
            json!({"id": "pick", "component": "Select", "options": [{"value": "https://example.com/a.png"}], "value": {"@path": "/url"}}),
            json!({"id": "pick", "component": "TagInput", "value": {"@path": "/url"}}),
            json!({"id": "pick", "component": "CodeEditor", "value": {"@path": "/url"}}),
            json!({"id": "pick", "component": "MarkdownEditor", "value": {"@path": "/url"}}),
            json!({"id": "pick", "component": "DateTimeInput", "value": {"@path": "/url"}}),
        ] {
            let components = json!([{"id": "root", "component": "Column", "children": ["pick", "img"]}, input.clone(), {"id": "img", "component": "Image", "url": {"@path": "/url"}}]);
            assert_eq!(
                check_plugin(&inputs_plugin(components)),
                vec!["components[2].url: a media URL may not read data an input writes".to_string()],
                "{input}"
            );
        }
    }

    // --- end Inputs group ---

    // --- Display group ---

    #[test]
    fn every_display_component_passes() {
        let components = json!([
            {"id": "root", "component": "Column", "children": ["code", "diff", "who", "facts", "history", "none", "wait", "timer"]},
            {"id": "code", "component": "CodeBlock", "code": {"@path": "/code"}, "language": "ts", "title": "limits.ts"},
            {"id": "diff", "component": "DiffBlock", "diff": "@@ -1 +1 @@\n-a\n+b", "title": "The fix"},
            {"id": "who", "component": "Avatar", "name": "Ada Lovelace", "size": "large", "showName": true},
            {"id": "facts", "component": "KeyValue", "items": [{"label": "Branch", "value": "main"}, {"label": "Open", "value": 3}, {"label": "Green", "value": true}]},
            {"id": "history", "component": "Timeline", "items": {"@path": "/events"}},
            {"id": "none", "component": "EmptyState", "title": "No runs yet", "body": "Start one to see it here.", "icon": "play", "actionLabel": "Start",
             "action": {"event": {"name": "start", "userMessage": "Start a run"}}},
            {"id": "wait", "component": "Skeleton", "variant": "block", "height": 64, "label": "Loading runs"},
            {"id": "timer", "component": "Timer", "target": {"@path": "/due"}, "label": "Standup", "action": {"event": {"name": "standup"}}}
        ]);
        let plugin = json!({"id": "display", "name": "Display", "placement": "chat", "components": components,
            "dataModel": {"code": "const a = 1;", "events": [{"title": "Deployed", "time": "2026-12-09T10:00:00Z", "tone": "success"}], "due": "2026-12-09T10:30:00Z"}});
        assert_eq!(check_plugin(plugin.as_object().unwrap()), Vec::<String>::new());
    }

    #[test]
    fn a_malformed_display_component_is_refused() {
        let refused = |c: Value| {
            let errors = check_plugin(&plugin_of(json!([c.clone()])));
            assert!(!errors.is_empty(), "{c} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(json!({"id": "root", "component": "CodeBlock"}));
        refused(json!({"id": "root", "component": "CodeBlock", "code": "x", "language": "a".repeat(33)}));
        refused(json!({"id": "root", "component": "DiffBlock", "diff": 3}));
        refused(json!({"id": "root", "component": "Avatar", "name": "Ada", "size": "huge"}));
        refused(json!({"id": "root", "component": "KeyValue", "items": [{"label": "a", "value": "b", "color": "red"}]}));
        refused(json!({"id": "root", "component": "KeyValue", "items": [{"label": "a", "value": {"nested": 1}}]}));
        refused(json!({"id": "root", "component": "Timeline", "items": [{"time": "today"}]}));
        refused(json!({"id": "root", "component": "Timeline", "items": [{"title": "a", "tone": "purple"}]}));
        refused(json!({"id": "root", "component": "EmptyState", "title": "x", "icon": "rocket"}));
        refused(json!({"id": "root", "component": "Skeleton", "lines": 13}));
        refused(json!({"id": "root", "component": "Skeleton", "height": 2000}));
        refused(json!({"id": "root", "component": "Timer"}));
        refused(
            json!({"id": "root", "component": "Timer", "target": "2026-12-09T10:00:00Z", "action": {"functionCall": {"@call": "formatString", "args": {"value": "x"}}}}),
        );
        for (ty, extra) in
            [("CodeBlock", json!({"code": "x"})), ("Avatar", json!({"name": "x"})), ("Skeleton", json!({})), ("Timer", json!({"target": "x"}))]
        {
            let mut c = json!({"id": "root", "component": ty, "style": "color: red"});
            c.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            assert_eq!(check_plugin(&plugin_of(json!([c]))), vec![format!("components[0].style: {ty} has no property style")]);
        }
    }

    #[test]
    fn the_plugin_guide_display_examples_pass() {
        let guide = include_str!("../../../../prompts/tools/plugin_spec_guide.md");
        let examples: Vec<Value> =
            guide.lines().filter(|l| l.starts_with("Display example")).map(|l| serde_json::from_str(&l[l.find('{').unwrap()..]).unwrap()).collect();
        assert!(!examples.is_empty());
        for e in examples {
            assert_eq!(check_plugin(e.as_object().unwrap()), Vec::<String>::new());
        }
    }

    // --- Canvas group ---

    /// A chat plugin of one Canvas with [props] over a small board.
    fn canvas_plugin(props: Value) -> Map<String, Value> {
        let mut c = json!({"id": "root", "component": "Canvas", "html": "<div id=b></div><script>canvas.on('message', (d) => {})</script>"});
        for (k, v) in props.as_object().unwrap() {
            if v.is_null() {
                c.as_object_mut().unwrap().remove(k);
            } else {
                c[k] = v.clone();
            }
        }
        json!({"id": "board", "name": "Board", "placement": "chat", "components": [c], "dataModel": {"board": {}, "picked": null}})
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn a_canvas_passes() {
        assert_eq!(check_plugin(&canvas_plugin(json!({}))), Vec::<String>::new());
        let full = json!({"title": "Board", "height": 800, "weight": 1, "value": {"@path": "/picked"}, "send": {"@path": "/board"}, "actions": ["pick", "game.over", "Reset_2"], "html": "x".repeat(65_536)});
        assert_eq!(check_plugin(&canvas_plugin(full)), Vec::<String>::new());
    }

    #[test]
    fn a_malformed_canvas_is_refused_with_its_path() {
        let refused = |props: Value| {
            let errors = check_plugin(&canvas_plugin(props.clone()));
            assert!(!errors.is_empty(), "{props} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(json!({"html": null}));
        refused(json!({"html": ""}));
        refused(json!({"html": {"@path": "/html"}}));
        refused(json!({"html": "x".repeat(65_537)}));
        refused(json!({"height": 79}));
        refused(json!({"height": 801}));
        refused(json!({"value": "picked"}));
        refused(json!({"send": {"board": 1}}));
        refused(json!({"actions": "pick"}));
        refused(json!({"actions": ["1st"]}));
        refused(json!({"actions": ["has space"]}));
        refused(json!({"actions": (0..33).map(|i| format!("a{i}")).collect::<Vec<_>>()}));
        let errors = check_plugin(&canvas_plugin(json!({"src": "https://example.com"})));
        assert_eq!(errors, vec!["components[0].src: Canvas has no property src".to_string()]);
    }

    #[test]
    fn the_plugin_guide_canvas_example_passes() {
        let guide = include_str!("../../../../prompts/tools/plugin_spec_guide.md");
        let line = guide.lines().find(|l| l.starts_with("A Canvas in a deck plugin")).unwrap();
        let example: Value = serde_json::from_str(&line[line.find('{').unwrap()..]).unwrap();
        assert_eq!(check_plugin(example.as_object().unwrap()), Vec::<String>::new());
    }

    #[test]
    fn a_canvas_value_may_not_feed_media() {
        let components = json!([
            {"id": "root", "component": "Column", "children": ["c", "img"]},
            {"id": "c", "component": "Canvas", "html": "<p></p>", "value": {"@path": "/picked"}},
            {"id": "img", "component": "Image", "url": {"@path": "/picked/url"}}
        ]);
        assert_eq!(check_plugin(&plugin_of(components)), vec!["components[2].url: a media URL may not read data an input writes".to_string()]);
    }

    // --- Interactive containers group

    /// A deck plugin of [components] over a small data model.
    fn containers_plugin(components: Value) -> Map<String, Value> {
        json!({"id": "boxes", "name": "Boxes", "components": components, "dataModel": {"step": 0, "split": 0.4, "name": "x"}})
            .as_object()
            .cloned()
            .unwrap()
    }

    fn every_container() -> Value {
        let event = |n: &str| json!({"event": {"name": n, "userMessage": n}});
        json!([
            {"id": "root", "component": "Column", "children": ["acc", "menu", "pop", "tip", "steps", "split", "key"]},
            {"id": "acc", "component": "Accordion", "multiple": true, "weight": 1, "items": [{"title": "One", "child": "t1", "open": true}, {"title": {"@path": "/name"}, "child": "t2"}]},
            {"id": "menu", "component": "Menu", "label": "More", "variant": "borderless", "items": [{"label": "Copy", "action": {"functionCall": {"@call": "copyText", "args": {"text": "x"}}}}, {"label": "Delete", "danger": true, "action": event("delete")}]},
            {"id": "pop", "component": "Popover", "label": "Filters", "variant": "primary", "content": "t3"},
            {"id": "tip", "component": "Tooltip", "text": "Why", "child": "t4"},
            {"id": "steps", "component": "Stepper", "value": {"@path": "/step"}, "finishLabel": "Done", "action": event("done"), "steps": [{"title": "A", "child": "t5"}, {"title": "B", "child": "t6"}]},
            {"id": "split", "component": "Splitter", "first": "t7", "second": "t8", "direction": "vertical", "value": {"@path": "/split"}, "label": "Seam", "height": 300},
            {"id": "key", "component": "Hotkey", "keys": "mod+shift+u", "label": "Go", "action": event("go")},
            {"id": "t1", "component": "Text", "text": "1"}, {"id": "t2", "component": "Text", "text": "2"}, {"id": "t3", "component": "Text", "text": "3"},
            {"id": "t4", "component": "Text", "text": "4"}, {"id": "t5", "component": "Text", "text": "5"}, {"id": "t6", "component": "Text", "text": "6"},
            {"id": "t7", "component": "Text", "text": "7"}, {"id": "t8", "component": "Text", "text": "8"}
        ])
    }

    #[test]
    fn every_interactive_container_passes() {
        assert_eq!(check_plugin(&containers_plugin(every_container())), Vec::<String>::new());
    }

    /// [every_container] with component [index]'s [key] set to [value] (null removes it).
    fn container_with(index: usize, key: &str, value: Value) -> Map<String, Value> {
        let mut all = every_container();
        let c = all[index].as_object_mut().unwrap();
        if value.is_null() {
            c.remove(key);
        } else {
            c.insert(key.into(), value);
        }
        containers_plugin(all)
    }

    #[test]
    fn a_malformed_interactive_container_is_refused_with_its_path() {
        let refused = |index: usize, key: &str, value: Value| {
            let errors = check_plugin(&container_with(index, key, value.clone()));
            assert!(!errors.is_empty(), "{index}.{key} = {value} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        refused(1, "items", json!([]));
        refused(1, "items", json!([{"title": "One"}]));
        refused(1, "items", json!([{"title": "One", "child": "t1", "color": "red"}]));
        refused(1, "items", json!([{"title": "One", "child": "nowhere"}]));
        refused(2, "items", Value::Null);
        refused(2, "items", json!([{"label": "No action"}]));
        refused(2, "items", json!([{"label": "Run", "action": {"functionCall": {"@call": "formatString", "args": {"value": "x"}}}}]));
        refused(2, "variant", json!("danger"));
        refused(3, "content", Value::Null);
        refused(4, "child", Value::Null);
        refused(5, "value", json!(0));
        refused(5, "steps", json!((0..13).map(|i| json!({"title": format!("{i}"), "child": "t5"})).collect::<Vec<_>>()));
        refused(6, "second", Value::Null);
        refused(6, "direction", json!("diagonal"));
        refused(6, "height", json!(2000));
        refused(7, "action", Value::Null);
        for keys in ["", "Mod+U", "cmd+u", "mod+escape", "mod+tab", "mod+f25", "u+mod"] {
            refused(7, "keys", json!(keys));
        }
        for (index, ty) in [(1, "Accordion"), (2, "Menu"), (3, "Popover"), (4, "Tooltip"), (5, "Stepper"), (6, "Splitter"), (7, "Hotkey")] {
            let errors = check_plugin(&container_with(index, "className", json!("x")));
            assert_eq!(errors, vec![format!("components[{index}].className: {ty} has no property className")]);
        }
    }

    #[test]
    fn a_hotkey_that_would_type_saves_with_a_warning() {
        for keys in ["u", "shift+u", "alt+e", "space", "shift+enter", "arrowup", "alt+shift+2"] {
            let plugin = container_with(7, "keys", json!(keys));
            assert_eq!(check_plugin(&plugin), Vec::<String>::new(), "{keys}");
            assert_eq!(
                plugin_warnings(&plugin),
                vec![format!(
                    "components[7].keys: {keys} would type into a field, so this Hotkey is off and not shown; add mod (Cmd on macOS, Ctrl elsewhere)"
                )],
                "{keys}"
            );
        }
        for keys in ["mod+u", "ctrl+alt+r", "meta+/", "alt+arrowdown", "f6", "shift+f6", "mod+shift+u"] {
            assert_eq!(plugin_warnings(&container_with(7, "keys", json!(keys))), Vec::<String>::new(), "{keys}");
        }
    }

    #[test]
    fn a_hotkey_on_an_app_shortcut_saves_with_a_warning_naming_where() {
        let warned = |keys: &str| plugin_warnings(&container_with(7, "keys", json!(keys)));
        let own = |keys: &str, on: &str| {
            vec![format!("components[7].keys: {keys} is one of CommandSlate's own shortcuts on {on}, so this Hotkey is off there and not shown; pick another, such as mod+shift+u or mod+alt+r")]
        };
        for keys in ["mod+k", "mod+s", "mod+c", "mod+shift+enter", "mod+alt+i", "shift+mod+z", "alt+arrowup", "f12", "alt+f4"] {
            assert_eq!(warned(keys), own(keys, "macOS and Windows and Linux"), "{keys}");
        }
        // Each OS has its own: Cmd+K on a Mac, Ctrl+K elsewhere.
        assert_eq!(warned("meta+k"), own("meta+k", "macOS"));
        assert_eq!(warned("ctrl+k"), own("ctrl+k", "Windows and Linux"));
        assert_eq!(warned("ctrl+meta+f"), own("ctrl+meta+f", "macOS"));
        assert_eq!(check_plugin(&container_with(7, "keys", json!("mod+k"))), Vec::<String>::new());
    }

    #[test]
    fn every_interactive_container_saves_without_a_warning() {
        assert_eq!(plugin_warnings(&containers_plugin(every_container())), Vec::<String>::new());
    }

    #[test]
    fn the_interactive_containers_guide_example_passes() {
        let guide = include_str!("../../../../prompts/tools/plugin_spec_guide.md");
        let examples: Vec<Value> = guide
            .lines()
            .filter(|l| l.starts_with("Interactive example"))
            .map(|l| serde_json::from_str(&l[l.find('{').unwrap()..]).unwrap())
            .collect();
        assert_eq!(examples.len(), 1);
        assert_eq!(check_plugin(examples[0].as_object().unwrap()), Vec::<String>::new());
        assert_eq!(plugin_warnings(examples[0].as_object().unwrap()), Vec::<String>::new());
    }

    // --- Interactive (data) group ---

    /// A chat plugin of [components] over a data model of rows, a tree, steps, cards and events.
    fn data_plugin(components: Value) -> Map<String, Value> {
        json!({"id": "data", "name": "Data", "placement": "chat", "components": components, "dataModel": {
            "runs": [{"id": "r1", "name": "build", "ms": 812}], "picked": [], "files": [{"id": "src", "label": "src", "children": [{"id": "a", "label": "a.ts"}]}],
            "file": "", "steps": [{"label": "Bump"}, {"label": "Tag"}], "cards": [{"id": "c1", "title": "Login", "column": "todo"}],
            "events": [{"id": "e1", "title": "Standup", "start": "2026-12-09T09:30"}], "cover": "https://example.com/a.png"
        }})
        .as_object()
        .cloned()
        .unwrap()
    }

    const OPEN: &str = r#"{"event": {"name": "open", "userMessage": "Open it", "context": {"name": {"@path": "name"}}}}"#;

    #[test]
    fn every_data_component_passes_with_its_full_properties() {
        let open: Value = serde_json::from_str(OPEN).unwrap();
        let components = json!([
            {"id": "root", "component": "Column", "children": ["runs", "files", "steps", "board", "cal"]},
            {"id": "runs", "component": "Table", "rows": {"@path": "/runs"}, "rowKey": "id", "title": "Runs", "selection": "multiple", "value": {"@path": "/picked"}, "pageSize": 10, "weight": 1,
             "columns": [{"key": "name", "label": "Job", "sortable": true}, {"key": "ms", "label": "Time", "sortable": true, "align": "end"}],
             "rowActions": [{"label": "Open", "action": open}, {"label": "Copy", "action": {"functionCall": {"@call": "copyText", "args": {"text": {"@path": "name"}}}}}]},
            {"id": "files", "component": "Tree", "items": {"@path": "/files"}, "label": "Files", "value": {"@path": "/file"}, "action": open, "expandAll": true},
            {"id": "steps", "component": "SortableList", "items": {"@path": "/steps"}, "labelKey": "label", "captionKey": "note", "label": "Steps", "action": open},
            {"id": "board", "component": "Board", "columns": [{"id": "todo", "title": "To do"}, {"id": "done", "title": "Done"}], "cards": {"@path": "/cards"},
             "columnKey": "column", "titleKey": "title", "captionKey": "who", "label": "Sprint", "moveAction": open, "cardAction": open},
            {"id": "cal", "component": "Calendar", "events": {"@path": "/events"}, "view": "week", "date": "2026-12-09", "weekStart": "sunday", "label": "Team", "dayAction": open, "eventAction": open}
        ]);
        assert_eq!(check_plugin(&data_plugin(components)), Vec::<String>::new());
        // Literal rows, a bound board's columns, and a calendar with nothing set pass too.
        let literal = json!([
            {"id": "root", "component": "Column", "children": ["t", "b", "c"]},
            {"id": "t", "component": "Table", "rows": [{"name": "a"}], "columns": [{"key": "name"}]},
            {"id": "b", "component": "Board", "columns": {"@path": "/cols"}, "cards": {"@path": "/cards"}},
            {"id": "c", "component": "Calendar"}
        ]);
        assert_eq!(check_plugin(&data_plugin(literal)), Vec::<String>::new());
    }

    #[test]
    fn a_malformed_data_component_is_refused_with_its_path() {
        let refused = |c: Value| {
            let errors = check_plugin(&data_plugin(json!([c.clone()])));
            assert!(!errors.is_empty(), "{c} passed");
            assert!(errors.iter().all(|e| e.starts_with("components")), "{errors:?}");
        };
        let table = |more: Value| {
            let mut t = json!({"id": "root", "component": "Table", "rows": {"@path": "/runs"}, "columns": [{"key": "name"}]});
            for (k, v) in more.as_object().unwrap() {
                t[k] = v.clone();
            }
            t
        };
        refused(json!({"id": "root", "component": "Table", "columns": [{"key": "name"}]}));
        refused(table(json!({"columns": []})));
        refused(table(json!({"columns": (0..13).map(|i| json!({"key": format!("k{i}")})).collect::<Vec<_>>()})));
        refused(table(json!({"columns": [{"key": "name", "width": 200}]})));
        refused(table(json!({"columns": [{"key": ""}]})));
        refused(table(json!({"selection": "all"})));
        refused(table(json!({"value": "picked"})));
        refused(table(json!({"pageSize": 2})));
        refused(table(json!({"pageSize": 101})));
        refused(table(json!({"rows": "runs"})));
        refused(table(json!({"rowActions": []})));
        refused(table(json!({"rowActions": [{"label": "Open"}]})));
        refused(table(json!({"rowActions": (0..4).map(|_| json!({"label": "x", "action": {"event": {"name": "x"}}})).collect::<Vec<_>>()})));
        refused(json!({"id": "root", "component": "Tree"}));
        refused(json!({"id": "root", "component": "Tree", "items": {"@path": "/files"}, "expandAll": "yes"}));
        refused(json!({"id": "root", "component": "SortableList", "items": [{"label": "a"}]}));
        refused(json!({"id": "root", "component": "Board", "columns": [], "cards": {"@path": "/cards"}}));
        refused(json!({"id": "root", "component": "Board", "columns": [{"id": "todo"}], "cards": {"@path": "/cards"}}));
        refused(
            json!({"id": "root", "component": "Board", "columns": (0..9).map(|i| json!({"id": format!("c{i}"), "title": "x"})).collect::<Vec<_>>(), "cards": {"@path": "/cards"}}),
        );
        refused(json!({"id": "root", "component": "Board", "columns": [{"id": "todo", "title": "To do"}], "cards": [{"title": "a"}]}));
        refused(json!({"id": "root", "component": "Calendar", "view": "day"}));
        refused(json!({"id": "root", "component": "Calendar", "weekStart": "saturday"}));
        for (ty, extra) in [
            ("Table", json!({"rows": [], "columns": [{"key": "a"}]})),
            ("Tree", json!({"items": []})),
            ("SortableList", json!({"items": {"@path": "/steps"}})),
            ("Board", json!({"columns": [{"id": "a", "title": "A"}], "cards": {"@path": "/cards"}})),
            ("Calendar", json!({})),
        ] {
            let mut c = json!({"id": "root", "component": ty, "color": "red"});
            for (k, v) in extra.as_object().unwrap() {
                c[k] = v.clone();
            }
            let errors = check_plugin(&data_plugin(json!([c])));
            assert_eq!(errors, vec![format!("components[0].color: {ty} has no property color")], "{ty}");
        }
    }

    #[test]
    fn what_a_data_component_writes_may_not_feed_media() {
        for (component, key) in [("Table", "value"), ("Tree", "value"), ("SortableList", "items"), ("Board", "cards")] {
            let mut c = match component {
                "Table" => json!({"id": "w", "component": "Table", "rows": {"@path": "/runs"}, "columns": [{"key": "name"}], "selection": "single"}),
                "Tree" => json!({"id": "w", "component": "Tree", "items": {"@path": "/files"}}),
                "SortableList" => json!({"id": "w", "component": "SortableList"}),
                _ => json!({"id": "w", "component": "Board", "columns": [{"id": "todo", "title": "To do"}]}),
            };
            c[key] = json!({"@path": "/cover"});
            let components = json!([{"id": "root", "component": "Column", "children": ["w", "img"]}, c, {"id": "img", "component": "Image", "url": {"@path": "/cover"}}]);
            assert_eq!(
                check_plugin(&data_plugin(components)),
                vec!["components[2].url: a media URL may not read data an input writes".to_string()],
                "{component}"
            );
        }
    }

    #[test]
    fn the_plugin_guide_data_component_examples_pass() {
        let guide = include_str!("../../../../prompts/tools/plugin_spec_guide.md");
        for name in ["Table", "Tree", "SortableList", "Board", "Calendar"] {
            let line = guide.lines().find(|l| l.starts_with(&format!("{name}: "))).unwrap_or_else(|| panic!("no {name} line"));
            let at = line.find("Example: ").unwrap_or_else(|| panic!("no {name} example")) + "Example: ".len();
            let example: Value = serde_json::from_str(&line[at..]).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(check_plugin(example.as_object().unwrap()), Vec::<String>::new(), "{name}");
        }
    }
}
