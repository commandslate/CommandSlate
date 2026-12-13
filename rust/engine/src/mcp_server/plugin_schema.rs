// The JSON Schema checks a plugin's components pass: the keywords the deck catalog's schemas
// use (`plugin_catalog.json`, every `$ref` already inlined into the schema's own
// `$defs`), each failure with its path and wording, in order.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::dart_json::dart_string;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Custom,
    TypeMismatch,
    ConstMismatch,
    EnumValueNotAllowed,
    RefResolutionError,
    AnyOfNotMet,
    OneOfNotMet,
    NotConditionViolated,
    RequiredPropertyMissing,
    AdditionalPropertyNotAllowed,
    MinItemsNotMet,
    MaxItemsExceeded,
    PatternMismatch,
    MinimumNotMet,
    MaximumExceeded,
    MinLengthNotMet,
    MaxLengthExceeded,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Custom => "custom",
            Kind::TypeMismatch => "typeMismatch",
            Kind::ConstMismatch => "constMismatch",
            Kind::EnumValueNotAllowed => "enumValueNotAllowed",
            Kind::RefResolutionError => "refResolutionError",
            Kind::AnyOfNotMet => "anyOfNotMet",
            Kind::OneOfNotMet => "oneOfNotMet",
            Kind::NotConditionViolated => "notConditionViolated",
            Kind::RequiredPropertyMissing => "requiredPropertyMissing",
            Kind::AdditionalPropertyNotAllowed => "additionalPropertyNotAllowed",
            Kind::MinItemsNotMet => "minItemsNotMet",
            Kind::MaxItemsExceeded => "maxItemsExceeded",
            Kind::PatternMismatch => "patternMismatch",
            Kind::MinimumNotMet => "minimumNotMet",
            Kind::MaximumExceeded => "maximumExceeded",
            Kind::MinLengthNotMet => "minLengthNotMet",
            Kind::MaxLengthExceeded => "maxLengthExceeded",
        }
    }

    pub fn is_combinator(self) -> bool {
        matches!(self, Kind::OneOfNotMet | Kind::AnyOfNotMet)
    }
}

#[derive(Clone, Debug)]
pub struct Error {
    pub kind: Kind,
    pub path: Vec<String>,
    pub details: Option<String>,
}

impl Error {
    pub fn to_error_string(&self) -> String {
        let at: String = self.path.iter().map(|p| format!("[\"{p}\"]")).collect();
        format!("{} at path #root{at}", self.details.clone().unwrap_or_else(|| self.kind.name().to_string()))
    }
}

#[derive(Default, Clone)]
struct Ann {
    keys: HashSet<String>,
    items: HashSet<usize>,
}

impl Ann {
    fn merge(&mut self, other: &Ann) {
        self.keys.extend(other.keys.iter().cloned());
        self.items.extend(other.items.iter().copied());
    }
}

struct Res {
    errors: Vec<Error>,
    ann: Ann,
}

impl Res {
    fn valid(&self) -> bool {
        self.errors.is_empty()
    }
}

/// `Schema.validateSync(data)` for [schema], whose `$defs` hold every target.
pub fn validate(schema: &Value, data: &Value) -> Vec<Error> {
    let root = schema.as_object().cloned().unwrap_or_default();
    sub(schema, data, &[], &root, None).errors
}

fn err(kind: Kind, path: &[String], details: Option<String>) -> Error {
    Error { kind, path: path.to_vec(), details }
}

/// A JSON value's schema type: a whole double counts as an integer.
fn json_type(v: &Value) -> &'static str {
    match v {
        Value::Object(_) => "object",
        Value::Array(_) => "array",
        Value::String(_) => "string",
        Value::Number(n) => {
            if !n.is_f64() || n.as_f64().is_some_and(|f| f.fract() == 0.0) {
                "integer"
            } else {
                "number"
            }
        }
        Value::Bool(_) => "boolean",
        Value::Null => "null",
    }
}

/// Deep equality over decoded JSON: `1` equals `1.0`.
pub fn deep_equals(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| deep_equals(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| deep_equals(v, w))),
        _ => a == b,
    }
}

fn resolve<'a>(reference: &str, root: &'a Map<String, Value>) -> Option<&'a Value> {
    let name = reference.strip_prefix("#/$defs/")?;
    root.get("$defs")?.get(name)
}

fn sub(schema: &Value, data: &Value, path: &[String], root: &Map<String, Value>, initial: Option<Ann>) -> Res {
    let schema = match schema {
        Value::Bool(true) => return Res { errors: Vec::new(), ann: Ann::default() },
        Value::Bool(false) => return Res { errors: vec![err(Kind::Custom, path, Some("Schema is false".into()))], ann: Ann::default() },
        Value::Object(s) => s,
        _ => return Res { errors: Vec::new(), ann: Ann::default() },
    };
    let mut errors = Vec::new();
    let mut ann = initial.unwrap_or_default();

    if let Some(Value::String(reference)) = schema.get("$ref") {
        let Some(target) = resolve(reference, root) else {
            return Res {
                errors: vec![err(Kind::RefResolutionError, path, Some(format!("Failed to resolve reference: {reference}")))],
                ann: Ann::default(),
            };
        };
        let r = sub(target, data, path, root, None);
        errors.extend(r.errors);
        ann.merge(&r.ann);
        let mut siblings = schema.clone();
        siblings.remove("$ref");
        if !siblings.is_empty() {
            let s = sub(&Value::Object(siblings), data, path, root, Some(ann.clone()));
            errors.extend(s.errors);
            ann.merge(&s.ann);
        }
        return Res { errors, ann };
    }

    if let Some(Value::Array(all)) = schema.get("allOf") {
        let mut anns = Vec::new();
        for s in all {
            let r = sub(s, data, path, root, None);
            if r.valid() {
                anns.push(r.ann.clone());
            }
            errors.extend(r.errors);
        }
        for a in &anns {
            ann.merge(a);
        }
    }
    if let Some(Value::Array(any)) = schema.get("anyOf") {
        let mut passed = 0;
        let mut anns = Vec::new();
        for s in any {
            let r = sub(s, data, path, root, None);
            if r.valid() {
                passed += 1;
                anns.push(r.ann);
            }
        }
        if passed == 0 {
            errors.push(err(Kind::AnyOfNotMet, path, None));
        }
        for a in &anns {
            ann.merge(a);
        }
    }
    if let Some(Value::Array(one)) = schema.get("oneOf") {
        let mut passed = 0;
        let mut last = None;
        for s in one {
            let r = sub(s, data, path, root, None);
            if r.valid() {
                passed += 1;
                last = Some(r.ann);
            }
        }
        if passed != 1 {
            errors.push(err(Kind::OneOfNotMet, path, Some(format!("Expected to match exactly one schema, but matched {passed}"))));
        } else if let Some(a) = last {
            ann.merge(&a);
        }
    }
    if let Some(not) = schema.get("not") {
        if sub(not, data, path, root, None).valid() {
            errors.push(err(Kind::NotConditionViolated, path, None));
        }
    }
    if let Some(c) = schema.get("const") {
        if !deep_equals(data, c) {
            errors.push(err(Kind::ConstMismatch, path, Some(format!("Value does not match const value {}", dart_string(c)))));
        }
    }
    if let Some(Value::Array(values)) = schema.get("enum") {
        if !values.iter().any(|e| deep_equals(data, e)) {
            errors.push(err(Kind::EnumValueNotAllowed, path, Some("Value is not one of the allowed enum values".into())));
        }
    }

    let typed = type_specific(schema, data, path, root);
    errors.extend(typed.errors);
    ann.merge(&typed.ann);

    if let (Value::Object(object), Some(up)) = (data, schema.get("unevaluatedProperties")) {
        let mut newly = Vec::new();
        for key in object.keys() {
            if ann.keys.contains(key) {
                continue;
            }
            let mut at = path.to_vec();
            at.push(key.clone());
            let r = sub(up, &object[key], &at, root, None);
            if r.valid() {
                ann.merge(&r.ann);
            }
            errors.extend(r.errors);
            newly.push(key.clone());
        }
        ann.keys.extend(newly);
    }
    Res { errors, ann }
}

fn type_specific(schema: &Map<String, Value>, data: &Value, path: &[String], root: &Map<String, Value>) -> Res {
    let actual = json_type(data);
    let mut errors = Vec::new();
    let types: Vec<&str> = match schema.get("type") {
        Some(Value::String(t)) => vec![t.as_str()],
        Some(Value::Array(ts)) => ts.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    };
    if !types.is_empty() && !(types.contains(&"number") && actual == "integer") && !types.contains(&actual) {
        let details = format!("Value `{}` is not of type `{}`", dart_string(data), types.join(" or "));
        return Res { errors: vec![err(Kind::TypeMismatch, path, Some(details))], ann: Ann::default() };
    }
    match data {
        Value::Object(object) => return object_keywords(schema, object, path, root),
        Value::Array(items) => return list_keywords(schema, items, path, root),
        Value::String(s) => {
            let len = s.chars().count();
            if let Some(max) = schema.get("maxLength").and_then(Value::as_u64) {
                if len as u64 > max {
                    errors.push(err(Kind::MaxLengthExceeded, path, Some(format!("String length {len} exceeds maximum length of {max}"))));
                }
            }
            if let Some(min) = schema.get("minLength").and_then(Value::as_u64) {
                if (len as u64) < min {
                    errors.push(err(Kind::MinLengthNotMet, path, Some(format!("String length {len} is less than minimum of {min}"))));
                }
            }
            if let Some(Value::String(p)) = schema.get("pattern") {
                if regex::Regex::new(p).is_ok_and(|re| !re.is_match(s)) {
                    errors.push(err(Kind::PatternMismatch, path, Some(format!("String does not match pattern \"{p}\""))));
                }
            }
        }
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(0.0);
            if let Some(max) = schema.get("maximum").filter(|m| m.is_number()) {
                if x > max.as_f64().unwrap_or(0.0) {
                    errors.push(err(Kind::MaximumExceeded, path, Some(format!("{} exceeds maximum of {}", dart_string(data), dart_string(max)))));
                }
            }
            if let Some(min) = schema.get("minimum").filter(|m| m.is_number()) {
                if x < min.as_f64().unwrap_or(0.0) {
                    errors.push(err(Kind::MinimumNotMet, path, Some(format!("{} is less than minimum of {}", dart_string(data), dart_string(min)))));
                }
            }
        }
        _ => {}
    }
    Res { errors, ann: Ann::default() }
}

fn object_keywords(schema: &Map<String, Value>, data: &Map<String, Value>, path: &[String], root: &Map<String, Value>) -> Res {
    let mut errors = Vec::new();
    let mut ann = Ann::default();
    if let Some(Value::Array(required)) = schema.get("required") {
        for key in required.iter().filter_map(Value::as_str) {
            if !data.contains_key(key) {
                errors.push(err(Kind::RequiredPropertyMissing, path, Some(format!("Required property \"{key}\" is missing"))));
            }
        }
    }
    let mut evaluated: HashSet<String> = HashSet::new();
    if let Some(Value::Object(props)) = schema.get("properties") {
        for (key, s) in props {
            if let Some(value) = data.get(key) {
                let mut at = path.to_vec();
                at.push(key.clone());
                evaluated.insert(key.clone());
                let r = sub(s, value, &at, root, None);
                errors.extend(r.errors);
                ann.merge(&r.ann);
            }
        }
    }
    if let Some(names) = schema.get("propertyNames") {
        for key in data.keys() {
            let r = sub(names, &Value::String(key.clone()), path, root, None);
            errors.extend(r.errors);
            ann.merge(&r.ann);
        }
    }
    if let Some(ap) = schema.get("additionalProperties") {
        for (key, value) in data {
            if evaluated.contains(key) {
                continue;
            }
            let mut at = path.to_vec();
            at.push(key.clone());
            let r = sub(ap, value, &at, root, None);
            if !r.valid() {
                errors.push(err(Kind::AdditionalPropertyNotAllowed, &at, Some(format!("Additional property \"{key}\" is not allowed."))));
            }
            errors.extend(r.errors);
            ann.merge(&r.ann);
            evaluated.insert(key.clone());
        }
    }
    ann.keys.extend(evaluated);
    Res { errors, ann }
}

fn list_keywords(schema: &Map<String, Value>, data: &[Value], path: &[String], root: &Map<String, Value>) -> Res {
    let mut errors = Vec::new();
    let mut items = HashSet::new();
    if let Some(min) = schema.get("minItems").and_then(Value::as_u64) {
        if (data.len() as u64) < min {
            errors.push(err(Kind::MinItemsNotMet, path, Some(format!("List has {} items, but must have at least {min}", data.len()))));
        }
    }
    if let Some(max) = schema.get("maxItems").and_then(Value::as_u64) {
        if data.len() as u64 > max {
            errors.push(err(Kind::MaxItemsExceeded, path, Some(format!("List has {} items, but must have less than {max}", data.len()))));
        }
    }
    if let Some(item) = schema.get("items") {
        for (i, v) in data.iter().enumerate() {
            items.insert(i);
            let mut at = path.to_vec();
            at.push(i.to_string());
            errors.extend(sub(item, v, &at, root, None).errors);
        }
    }
    Res { errors, ann: Ann { keys: HashSet::new(), items } }
}
