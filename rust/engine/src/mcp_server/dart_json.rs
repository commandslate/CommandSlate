// A JSON parse error as text, in the `FormatException` format: the message,
// the offset where parsing stopped (in UTF-16 units) and the offending line.
// The tools that record a parse error (a wrangler config that is not valid
// JSON, say) give this text.

/// The parse error text for [source], or None when it parses.
pub fn decode_error(source: &str) -> Option<String> {
    let units: Vec<u16> = source.encode_utf16().collect();
    failure(&units).map(|(message, offset)| format_exception(message, &units, offset))
}

/// `'$value'` for a decoded JSON value.
pub(super) fn dart_string(v: &serde_json::Value) -> String {
    use serde_json::Value;
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => match n.as_f64().filter(|_| n.is_f64()) {
            Some(x) => crate::protocol::dart_double(x),
            None => n.to_string(),
        },
        Value::Array(items) => format!("[{}]", items.iter().map(dart_string).collect::<Vec<_>>().join(", ")),
        Value::Object(map) => {
            format!("{{{}}}", map.iter().map(|(k, v)| format!("{k}: {}", dart_string(v))).collect::<Vec<_>>().join(", "))
        }
    }
}

/// The thrown `FormatException`'s `message` alone.
pub fn decode_message(source: &str) -> Option<&'static str> {
    let units: Vec<u16> = source.encode_utf16().collect();
    failure(&units).map(|(message, _)| message)
}

fn failure(units: &[u16]) -> Option<Failure> {
    let mut p = Parser { s: units, i: 0 };
    p.value()
        .and_then(|_| {
            p.ws();
            if p.i < p.s.len() {
                Err(("Unexpected character", p.i))
            } else {
                Ok(())
            }
        })
        .err()
}

struct Parser<'a> {
    s: &'a [u16],
    i: usize,
}

type Failure = (&'static str, usize);

fn is_digit(c: u16) -> bool {
    (b'0' as u16..=b'9' as u16).contains(&c)
}

impl Parser<'_> {
    fn peek(&self) -> Option<u16> {
        self.s.get(self.i).copied()
    }

    fn ws(&mut self) {
        while matches!(self.peek(), Some(0x20 | 0x09 | 0x0a | 0x0d)) {
            self.i += 1;
        }
    }

    fn value(&mut self) -> Result<(), Failure> {
        self.ws();
        let Some(c) = self.peek() else { return Err(("Unexpected end of input", self.i)) };
        match c {
            0x7b => self.object(),
            0x5b => self.array(),
            0x22 => self.string(),
            0x74 => self.literal("true"),
            0x66 => self.literal("false"),
            0x6e => self.literal("null"),
            0x2d => self.number(),
            c if is_digit(c) => self.number(),
            _ => Err(("Unexpected character", self.i)),
        }
    }

    fn literal(&mut self, word: &str) -> Result<(), Failure> {
        let start = self.i;
        for (k, w) in word.encode_utf16().enumerate() {
            match self.s.get(start + k) {
                None => return Err(("Unexpected end of input", self.s.len())),
                Some(c) if *c == w => {}
                Some(_) => return Err(("Unexpected character", start)),
            }
        }
        self.i = start + word.len();
        Ok(())
    }

    fn object(&mut self) -> Result<(), Failure> {
        self.i += 1;
        self.ws();
        match self.peek() {
            None => return Err(("Unexpected end of input", self.i)),
            Some(0x7d) => {
                self.i += 1;
                return Ok(());
            }
            _ => {}
        }
        loop {
            self.ws();
            match self.peek() {
                None => return Err(("Unexpected end of input", self.i)),
                Some(0x22) => self.string()?,
                Some(_) => return Err(("Unexpected character", self.i)),
            }
            self.ws();
            match self.peek() {
                None => return Err(("Unexpected end of input", self.i)),
                Some(0x3a) => self.i += 1,
                Some(_) => return Err(("Unexpected character", self.i)),
            }
            self.value()?;
            self.ws();
            match self.peek() {
                None => return Err(("Unexpected end of input", self.i)),
                Some(0x2c) => self.i += 1,
                Some(0x7d) => {
                    self.i += 1;
                    return Ok(());
                }
                Some(_) => return Err(("Unexpected character", self.i)),
            }
        }
    }

    fn array(&mut self) -> Result<(), Failure> {
        self.i += 1;
        self.ws();
        match self.peek() {
            None => return Err(("Unexpected end of input", self.i)),
            Some(0x5d) => {
                self.i += 1;
                return Ok(());
            }
            _ => {}
        }
        loop {
            self.value()?;
            self.ws();
            match self.peek() {
                None => return Err(("Unexpected end of input", self.i)),
                Some(0x2c) => self.i += 1,
                Some(0x5d) => {
                    self.i += 1;
                    return Ok(());
                }
                Some(_) => return Err(("Unexpected character", self.i)),
            }
        }
    }

    fn string(&mut self) -> Result<(), Failure> {
        self.i += 1;
        loop {
            let Some(c) = self.peek() else { return Err(("Unterminated string", self.s.len())) };
            match c {
                0x22 => {
                    self.i += 1;
                    return Ok(());
                }
                0x5c => {
                    let at = self.i;
                    let Some(e) = self.s.get(at + 1).copied() else { return Err(("Unterminated string", self.s.len())) };
                    match e {
                        0x22 | 0x5c | 0x2f | 0x62 | 0x66 | 0x6e | 0x72 | 0x74 => self.i = at + 2,
                        0x75 => {
                            for k in 0..4 {
                                match self.s.get(at + 2 + k) {
                                    None => return Err(("Unterminated string", self.s.len())),
                                    Some(h) if (*h as u8 as u16 == *h) && (*h as u8).is_ascii_hexdigit() => {}
                                    Some(_) => return Err(("Invalid unicode escape", at + 1)),
                                }
                            }
                            self.i = at + 6;
                        }
                        _ => return Err(("Unrecognized string escape", at + 2)),
                    }
                }
                c if c < 0x20 => return Err(("Control character in string", self.i)),
                _ => self.i += 1,
            }
        }
    }

    fn number(&mut self) -> Result<(), Failure> {
        let end = self.s.len();
        if self.peek() == Some(0x2d) {
            self.i += 1;
            match self.peek() {
                None => return Err(("Unterminated number literal", end)),
                Some(c) if is_digit(c) => {}
                Some(_) => return Err(("Missing expected digit", self.i)),
            }
        }
        if self.peek() == Some(0x30) {
            self.i += 1;
        } else {
            while self.peek().is_some_and(is_digit) {
                self.i += 1;
            }
        }
        if self.peek() == Some(0x2e) {
            self.i += 1;
            match self.peek() {
                None => return Err(("Unterminated number literal", end)),
                Some(c) if is_digit(c) => {}
                Some(_) => return Err(("Unexpected character", self.i)),
            }
            while self.peek().is_some_and(is_digit) {
                self.i += 1;
            }
        }
        if matches!(self.peek(), Some(0x65 | 0x45)) {
            self.i += 1;
            if matches!(self.peek(), Some(0x2b | 0x2d)) {
                self.i += 1;
            }
            match self.peek() {
                None => return Err(("Unterminated number literal", end)),
                Some(c) if is_digit(c) => {}
                Some(_) => return Err(("Missing expected digit", self.i)),
            }
            while self.peek().is_some_and(is_digit) {
                self.i += 1;
            }
        }
        Ok(())
    }
}

/// `FormatException.toString` with a source and an offset.
pub fn format_exception(message: &str, source: &[u16], offset: usize) -> String {
    let (mut line, mut line_start, mut after_cr) = (1, 0, false);
    for (i, &c) in source.iter().enumerate().take(offset) {
        if c == 0x0a {
            if line_start != i || !after_cr {
                line += 1;
            }
            line_start = i + 1;
            after_cr = false;
        } else if c == 0x0d {
            line += 1;
            line_start = i + 1;
            after_cr = true;
        }
    }
    let at =
        if line > 1 { format!(" (at line {line}, character {})\n", offset - line_start + 1) } else { format!(" (at character {})\n", offset + 1) };
    let line_end = (offset..source.len()).find(|&i| matches!(source[i], 0x0a | 0x0d)).unwrap_or(source.len());
    let (mut start, mut end) = (line_start, line_end);
    let (mut prefix, mut postfix) = ("", "");
    if line_end - line_start > 78 {
        if offset - line_start < 75 {
            end = start + 75;
            postfix = "...";
        } else if end - offset < 75 {
            start = end - 75;
            prefix = "...";
        } else {
            start = offset - 36;
            end = offset + 36;
            prefix = "...";
            postfix = "...";
        }
    }
    let slice = String::from_utf16_lossy(&source[start..end]);
    let mark = offset - start + prefix.len();
    format!("FormatException: {message}{at}{prefix}{slice}{postfix}\n{}^\n", " ".repeat(mark))
}

#[cfg(test)]
mod tests {
    use super::decode_error;

    #[test]
    fn errors_read_as_dart_prints_them() {
        let cases = [
            ("{bad", "FormatException: Unexpected character (at character 2)\n{bad\n ^\n"),
            ("{\n  \"a\": 1,\n  \"b\": x\n}", "FormatException: Unexpected character (at line 3, character 8)\n  \"b\": x\n       ^\n"),
            ("", "FormatException: Unexpected end of input (at character 1)\n\n^\n"),
            ("\"\\u12", "FormatException: Unterminated string (at character 6)\n\"\\u12\n     ^\n"),
            ("\"ab\\qcd\"", "FormatException: Unrecognized string escape (at character 6)\n\"ab\\qcd\"\n     ^\n"),
            ("{\"a\": tru}", "FormatException: Unexpected character (at character 7)\n{\"a\": tru}\n      ^\n"),
            ("nul", "FormatException: Unexpected end of input (at character 4)\nnul\n   ^\n"),
            ("1e}", "FormatException: Missing expected digit (at character 3)\n1e}\n  ^\n"),
            ("1.", "FormatException: Unterminated number literal (at character 3)\n1.\n  ^\n"),
            ("{\"a\": 1.}", "FormatException: Unexpected character (at character 9)\n{\"a\": 1.}\n        ^\n"),
            ("{\r\"a\": x}", "FormatException: Unexpected character (at line 2, character 6)\n\"a\": x}\n     ^\n"),
            ("\"\\uZZZZ\"", "FormatException: Invalid unicode escape (at character 3)\n\"\\uZZZZ\"\n  ^\n"),
        ];
        for (source, want) in cases {
            assert_eq!(decode_error(source).as_deref(), Some(want), "{source:?}");
        }
        let long = format!("{{\"key\": x \"{}\"}}", "a".repeat(100));
        let want = format!("FormatException: Unexpected character (at character 9)\n{{\"key\": x \"{}...\n        ^\n", "a".repeat(64));
        assert_eq!(decode_error(&long), Some(want));
        assert_eq!(decode_error("{\"a\": [1, 2.5e-3, \"\\u00e9\", true, null]}"), None);
    }
}
