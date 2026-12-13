// The limits and the branch-name rule a thread plan is checked against.

use std::sync::OnceLock;

use regex::Regex;

pub(crate) const OPTIONS_MAX_HARNESSES: usize = 8;
pub(crate) const HARNESS_MODELS_MAX: usize = 16;

fn pattern(cell: &'static OnceLock<Regex>, source: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(source).expect("pattern"))
}

/// The pattern, no `..`, not led by `/` or `-`, not
/// ending in `/` or `.lock`.
pub fn branch_ok(branch: &str) -> bool {
    static P: OnceLock<Regex> = OnceLock::new();
    pattern(&P, r"^[A-Za-z0-9._/-]{1,120}$").is_match(branch)
        && !branch.contains("..")
        && !branch.starts_with('/')
        && !branch.starts_with('-')
        && !branch.ends_with('/')
        && !branch.ends_with(".lock")
}
