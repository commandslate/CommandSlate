// wrangler.toml as the map wrangler.json would give, with `line N: what`
// errors. It walks UTF-16 code units, so line numbers and cuts match the
// editor's.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

static TRAILING_JOIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[ \t]*\r?\n\s*").unwrap());
static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap());
static DOUBLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[+-]?(\d+\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?)$").unwrap());

/// Parses the TOML subset; Err says where and why it stopped.
pub fn parse(source: &str) -> Result<Map<String, Value>, String> {
    let mut p = Parser { src: source.encode_utf16().collect(), i: 0, root: Map::new(), current: Vec::new() };
    p.parse()?;
    Ok(p.root)
}

struct Parser {
    src: Vec<u16>,
    i: usize,
    root: Map<String, Value>,
    /// The table key-values go into: a path of keys (and array indices) from the root.
    current: Vec<Step>,
}

#[derive(Clone)]
enum Step {
    Key(String),
    Last,
}

type R<T> = Result<T, String>;

fn u(c: char) -> u16 {
    c as u16
}

impl Parser {
    fn line(&self) -> usize {
        let end = self.i.min(self.src.len());
        self.src[..end].iter().filter(|&&c| c == u('\n')).count() + 1
    }

    fn fail<T>(&self, what: &str) -> R<T> {
        Err(format!("line {}: {what}", self.line()))
    }

    fn done(&self) -> bool {
        self.i >= self.src.len()
    }

    fn ch(&self) -> u16 {
        self.src[self.i]
    }

    fn starts(&self, s: &str) -> bool {
        let w: Vec<u16> = s.encode_utf16().collect();
        self.src.len() >= self.i + w.len() && self.src[self.i..self.i + w.len()] == w[..]
    }

    fn text(&self, from: usize, to: usize) -> String {
        String::from_utf16_lossy(&self.src[from..to])
    }

    fn parse(&mut self) -> R<()> {
        loop {
            self.skip_ws_comments_newlines();
            if self.done() {
                return Ok(());
            }
            if self.ch() == u('[') {
                self.header()?;
            } else {
                let path = self.current.clone();
                let mut root = std::mem::take(&mut self.root);
                let into = walk(&mut root, &path);
                let r = self.key_value(into);
                self.root = root;
                r?;
            }
            self.end_of_line()?;
        }
    }

    fn skip_inline_ws(&mut self) {
        while !self.done() && (self.ch() == u(' ') || self.ch() == u('\t')) {
            self.i += 1;
        }
    }

    fn skip_comment(&mut self) {
        if !self.done() && self.ch() == u('#') {
            while !self.done() && self.ch() != u('\n') {
                self.i += 1;
            }
        }
    }

    fn skip_ws_comments_newlines(&mut self) {
        while !self.done() {
            let c = self.ch();
            if c == u(' ') || c == u('\t') || c == u('\r') || c == u('\n') {
                self.i += 1;
            } else if c == u('#') {
                self.skip_comment();
            } else {
                return;
            }
        }
    }

    fn end_of_line(&mut self) -> R<()> {
        self.skip_inline_ws();
        self.skip_comment();
        if self.done() {
            return Ok(());
        }
        if self.ch() == u('\r') {
            self.i += 1;
        }
        if !self.done() && self.ch() != u('\n') {
            return self.fail("expected the end of the line");
        }
        if !self.done() {
            self.i += 1;
        }
        Ok(())
    }

    fn header(&mut self) -> R<()> {
        let array = self.starts("[[");
        self.i += if array { 2 } else { 1 };
        self.skip_inline_ws();
        let path = self.key_path()?;
        self.skip_inline_ws();
        if array {
            if !self.starts("]]") {
                return self.fail("expected ]]");
            }
            self.i += 2;
        } else {
            if self.done() || self.ch() != u(']') {
                return self.fail("expected ]");
            }
            self.i += 1;
        }
        let mut steps = Vec::new();
        let mut table = &mut self.root;
        for (k, key) in path.iter().enumerate() {
            let last = k == path.len() - 1;
            if last && array {
                let list = table.entry(key.clone()).or_insert_with(|| Value::Array(Vec::new()));
                let Value::Array(items) = list else {
                    return Err(format!("line {}: \"{key}\" is not an array of tables", line_of(&self.src, self.i)));
                };
                items.push(Value::Object(Map::new()));
                steps.push(Step::Key(key.clone()));
                steps.push(Step::Last);
                table = match items.last_mut() {
                    Some(Value::Object(m)) => m,
                    _ => unreachable!(),
                };
            } else {
                let next = table.entry(key.clone()).or_insert_with(|| Value::Object(Map::new()));
                steps.push(Step::Key(key.clone()));
                // A path through an array of tables means its LAST element.
                let through_array = matches!(next, Value::Array(items) if items.last().is_some_and(Value::is_object));
                let next = if through_array {
                    steps.push(Step::Last);
                    next.as_array_mut().and_then(|items| items.last_mut()).unwrap()
                } else {
                    next
                };
                let Value::Object(m) = next else {
                    return Err(format!("line {}: \"{key}\" is not a table", line_of(&self.src, self.i)));
                };
                table = m;
            }
        }
        self.current = steps;
        Ok(())
    }

    fn key_path(&mut self) -> R<Vec<String>> {
        let mut parts = vec![self.simple_key()?];
        loop {
            self.skip_inline_ws();
            if self.done() || self.ch() != u('.') {
                return Ok(parts);
            }
            self.i += 1;
            self.skip_inline_ws();
            parts.push(self.simple_key()?);
        }
    }

    fn simple_key(&mut self) -> R<String> {
        if self.done() {
            return self.fail("expected a key");
        }
        if self.ch() == u('"') {
            return self.basic_string();
        }
        if self.ch() == u('\'') {
            return self.literal_string();
        }
        let start = self.i;
        while !self.done() && is_ascii(self.ch(), |c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            self.i += 1;
        }
        if self.i == start {
            return self.fail("expected a key");
        }
        Ok(self.text(start, self.i))
    }

    fn key_value(&mut self, into: &mut Map<String, Value>) -> R<()> {
        let path = self.key_path()?;
        self.skip_inline_ws();
        if self.done() || self.ch() != u('=') {
            return self.fail("expected =");
        }
        self.i += 1;
        self.skip_inline_ws();
        let value = self.value()?;
        let mut table = into;
        for key in &path[..path.len() - 1] {
            let next = table.entry(key.clone()).or_insert_with(|| Value::Object(Map::new()));
            let Value::Object(m) = next else { return self.fail(&format!("\"{key}\" is not a table")) };
            table = m;
        }
        table.insert(path.last().unwrap().clone(), value);
        Ok(())
    }

    fn value(&mut self) -> R<Value> {
        if self.done() {
            return self.fail("expected a value");
        }
        let c = self.ch();
        if c == u('"') {
            return Ok(Value::String(if self.starts("\"\"\"") { self.multi_basic()? } else { self.basic_string()? }));
        }
        if c == u('\'') {
            return Ok(Value::String(if self.starts("'''") { self.multi_literal()? } else { self.literal_string()? }));
        }
        if c == u('[') {
            return self.array();
        }
        if c == u('{') {
            return self.inline_table();
        }
        if self.starts("true") {
            self.i += 4;
            return Ok(Value::Bool(true));
        }
        if self.starts("false") {
            self.i += 5;
            return Ok(Value::Bool(false));
        }
        let start = self.i;
        while !self.done() && is_ascii(self.ch(), |c| c.is_ascii_alphanumeric() || "_+-.:".contains(c)) {
            self.i += 1;
        }
        // A date-time may carry one space between date and time.
        if !self.done()
            && self.ch() == u(' ')
            && self.i + 1 < self.src.len()
            && is_ascii(self.src[self.i + 1], |c| c.is_ascii_digit())
            && DATE.is_match(&self.text(start, self.i))
        {
            self.i += 1;
            while !self.done() && is_ascii(self.ch(), |c| c.is_ascii_digit() || ":.+-Z".contains(c)) {
                self.i += 1;
            }
        }
        let raw = self.text(start, self.i);
        if raw.is_empty() {
            return self.fail("expected a value");
        }
        let clean = raw.replace('_', "");
        Ok(dart_number(&clean).unwrap_or(Value::String(raw)))
    }

    fn basic_string(&mut self) -> R<String> {
        self.i += 1;
        let mut out: Vec<u16> = Vec::new();
        loop {
            if self.done() || self.ch() == u('\n') {
                return self.fail("unterminated string");
            }
            let c = self.ch();
            if c == u('"') {
                self.i += 1;
                return Ok(String::from_utf16_lossy(&out));
            }
            if c == u('\\') {
                out.extend(self.escape()?);
                continue;
            }
            out.push(c);
            self.i += 1;
        }
    }

    fn escape(&mut self) -> R<Vec<u16>> {
        self.i += 1;
        if self.done() {
            return self.fail("unterminated escape");
        }
        let e = self.ch();
        self.i += 1;
        let one = |c: char| Ok(vec![u(c)]);
        match char::from_u32(e as u32).unwrap_or('\0') {
            'n' => one('\n'),
            't' => one('\t'),
            'r' => one('\r'),
            '"' => one('"'),
            '\\' => one('\\'),
            'b' => one('\u{8}'),
            'f' => one('\u{c}'),
            k @ ('u' | 'U') => {
                let n = if k == 'u' { 4 } else { 8 };
                if self.i + n > self.src.len() {
                    return self.fail("bad unicode escape");
                }
                let hex = self.text(self.i, self.i + n);
                let Some(code) = parse_hex(&hex) else { return self.fail("bad unicode escape") };
                self.i += n;
                // `String.fromCharCode`: one unit below 0x10000, a surrogate pair above.
                Ok(if code < 0x10000 {
                    vec![code as u16]
                } else {
                    let c = code - 0x10000;
                    vec![0xD800 + (c >> 10) as u16, 0xDC00 + (c & 0x3FF) as u16]
                })
            }
            _ => self.fail(&format!("unknown escape \\{}", String::from_utf16_lossy(&[e]))),
        }
    }

    fn literal_string(&mut self) -> R<String> {
        self.i += 1;
        let start = self.i;
        while !self.done() && self.ch() != u('\'') {
            if self.ch() == u('\n') {
                return self.fail("unterminated string");
            }
            self.i += 1;
        }
        if self.done() {
            return self.fail("unterminated string");
        }
        let s = self.text(start, self.i);
        self.i += 1;
        Ok(s)
    }

    fn skip_first_newline(&mut self) {
        if self.starts("\r\n") {
            self.i += 2;
        } else if !self.done() && self.ch() == u('\n') {
            self.i += 1;
        }
    }

    fn multi_basic(&mut self) -> R<String> {
        self.i += 3;
        self.skip_first_newline();
        let mut out: Vec<u16> = Vec::new();
        loop {
            if self.done() {
                return self.fail("unterminated string");
            }
            if self.starts("\"\"\"") {
                self.i += 3;
                return Ok(String::from_utf16_lossy(&out));
            }
            if self.ch() == u('\\') {
                // A backslash at the end of a line joins it to the next.
                let rest = self.text(self.i + 1, self.src.len());
                if let Some(m) = TRAILING_JOIN.find(&rest) {
                    self.i += 1 + rest[..m.end()].encode_utf16().count();
                    continue;
                }
                out.extend(self.escape()?);
                continue;
            }
            out.push(self.ch());
            self.i += 1;
        }
    }

    fn multi_literal(&mut self) -> R<String> {
        self.i += 3;
        self.skip_first_newline();
        let end = (self.i..self.src.len())
            .find(|&j| self.src.len() >= j + 3 && self.src[j] == u('\'') && self.src[j + 1] == u('\'') && self.src[j + 2] == u('\''));
        let Some(end) = end else { return self.fail("unterminated string") };
        let s = self.text(self.i, end);
        self.i = end + 3;
        Ok(s)
    }

    fn array(&mut self) -> R<Value> {
        self.i += 1;
        let mut out = Vec::new();
        loop {
            self.skip_ws_comments_newlines();
            if self.done() {
                return self.fail("unterminated array");
            }
            if self.ch() == u(']') {
                self.i += 1;
                return Ok(Value::Array(out));
            }
            out.push(self.value()?);
            self.skip_ws_comments_newlines();
            if self.done() {
                return self.fail("unterminated array");
            }
            if self.ch() == u(',') {
                self.i += 1;
            } else if self.ch() != u(']') {
                return self.fail("expected , or ] in an array");
            }
        }
    }

    fn inline_table(&mut self) -> R<Value> {
        self.i += 1;
        let mut out = Map::new();
        loop {
            self.skip_ws_comments_newlines();
            if self.done() {
                return self.fail("unterminated inline table");
            }
            if self.ch() == u('}') {
                self.i += 1;
                return Ok(Value::Object(out));
            }
            self.key_value(&mut out)?;
            self.skip_ws_comments_newlines();
            if self.done() {
                return self.fail("unterminated inline table");
            }
            if self.ch() == u(',') {
                self.i += 1;
                continue;
            }
            if self.ch() != u('}') {
                return self.fail("expected , or } in an inline table");
            }
        }
    }
}

fn line_of(src: &[u16], i: usize) -> usize {
    src[..i.min(src.len())].iter().filter(|&&c| c == u('\n')).count() + 1
}

fn is_ascii(c: u16, test: impl Fn(char) -> bool) -> bool {
    c < 0x80 && test(c as u8 as char)
}

/// The table [path] names under [root].
fn walk<'a>(root: &'a mut Map<String, Value>, path: &[Step]) -> &'a mut Map<String, Value> {
    let mut node: &mut Map<String, Value> = root;
    let mut i = 0;
    while i < path.len() {
        let Step::Key(key) = &path[i] else { unreachable!() };
        let value = node.get_mut(key).expect("header made it");
        let value = if matches!(path.get(i + 1), Some(Step::Last)) {
            i += 1;
            value.as_array_mut().and_then(|a| a.last_mut()).expect("header made it")
        } else {
            value
        };
        node = value.as_object_mut().expect("header made it");
        i += 1;
    }
    node
}

/// `int.tryParse(clean) ?? double.tryParse(clean)`.
fn dart_number(clean: &str) -> Option<Value> {
    let (sign, body) = match clean.strip_prefix('-') {
        Some(rest) => (-1i128, rest),
        None => (1, clean.strip_prefix('+').unwrap_or(clean)),
    };
    let int = if let Some(hex) = body.strip_prefix("0x").or_else(|| body.strip_prefix("0X")) {
        (!hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| i128::from_str_radix(hex, 16).ok()).flatten()
    } else {
        (!body.is_empty() && body.chars().all(|c| c.is_ascii_digit())).then(|| body.parse::<i128>().ok()).flatten()
    };
    if let Some(n) = int.map(|n| n * sign).and_then(|n| i64::try_from(n).ok()) {
        return Some(Value::from(n));
    }
    if DOUBLE.is_match(clean) {
        return clean.parse::<f64>().ok().and_then(serde_json::Number::from_f64).map(Value::Number);
    }
    None
}

fn parse_hex(hex: &str) -> Option<u32> {
    let (neg, body) = match hex.strip_prefix('-') {
        Some(b) => (true, b),
        None => (false, hex.strip_prefix('+').unwrap_or(hex)),
    };
    if neg || body.is_empty() || !body.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(body, 16).ok()
}
