//! Git's path quoting for line-based output (`quote_c_style`): a path with a
//! control character, `"` or `\` - or, under `core.quotePath`, any byte
//! above 0x7e - is printed in double quotes with C escapes.

fn needs_quote(b: u8, quote_path: bool) -> bool {
    b < 0x20 || b == b'"' || b == b'\\' || b == 0x7f || (quote_path && b >= 0x80)
}

/// [path] as git prints it in `ls-files`, `diff --numstat` and the like.
pub(crate) fn c_style(path: &[u8], quote_path: bool) -> Vec<u8> {
    if !path.iter().any(|&b| needs_quote(b, quote_path)) {
        return path.to_vec();
    }
    let mut out = Vec::with_capacity(path.len() + 2);
    out.push(b'"');
    for &b in path {
        match b {
            0x07 => out.extend_from_slice(b"\\a"),
            0x08 => out.extend_from_slice(b"\\b"),
            0x09 => out.extend_from_slice(b"\\t"),
            0x0a => out.extend_from_slice(b"\\n"),
            0x0b => out.extend_from_slice(b"\\v"),
            0x0c => out.extend_from_slice(b"\\f"),
            0x0d => out.extend_from_slice(b"\\r"),
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            _ if needs_quote(b, quote_path) => {
                out.extend_from_slice(format!("\\{b:03o}").as_bytes());
            }
            _ => out.push(b),
        }
    }
    out.push(b'"');
    out
}

/// `git status` short and porcelain paths: C quoting, and a path with a space
/// is also wrapped in quotes.
pub(crate) fn status_style(path: &[u8], quote_path: bool) -> Vec<u8> {
    let quoted = c_style(path, quote_path);
    if quoted.first() != Some(&b'"') && path.contains(&b' ') {
        let mut out = Vec::with_capacity(path.len() + 2);
        out.push(b'"');
        out.extend_from_slice(path);
        out.push(b'"');
        return out;
    }
    quoted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_like_git() {
        assert_eq!(c_style(b"plain.txt", true), b"plain.txt");
        assert_eq!(c_style(b"a b", true), b"a b");
        assert_eq!(status_style(b"a b", true), b"\"a b\"");
        assert_eq!(c_style("é".as_bytes(), true), b"\"\\303\\251\"");
        assert_eq!(c_style("é".as_bytes(), false), "é".as_bytes());
        assert_eq!(c_style(b"tab\there", false), b"\"tab\\there\"");
    }
}
