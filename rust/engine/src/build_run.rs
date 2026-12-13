// A build, test run or other long command in a shell step: the command read as a shell would
// (every segment, redirects followed, an echoed `$?` read back), and a run's
// output folded into its phase and exit code.

use std::sync::OnceLock;

use regex::Regex;

use crate::chat::dart_trim;
use crate::link_snapshot::JS_WS_CLASS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunKind {
    Build,
    Test,
    Check,
    Command,
    Monitor,
}

impl RunKind {
    pub fn name(self) -> &'static str {
        match self {
            RunKind::Build => "build",
            RunKind::Test => "test",
            RunKind::Check => "check",
            RunKind::Command => "command",
            RunKind::Monitor => "monitor",
        }
    }
}

/// `BuildRun`: what a shell step is building.
#[derive(Debug, Clone)]
pub struct BuildRun {
    pub label: String,
    pub kind: RunKind,
    pub command: String,
    /// The file a backgrounded run streams into, or None for a foreground run.
    pub output_path: Option<String>,
    /// The file the command itself sends the output to, resolved against its
    /// leading `cd`, or None.
    pub log_path: Option<String>,
    /// The line an `; echo EXIT $?` prints, its first group the exit code.
    pub exit_echo: Option<Regex>,
    /// False after a pipe, `;` or `||`.
    pub exit_code_is_builds: bool,
    /// The engine run session a `slatectl run exec` or `run start` started
    /// (runcard1): its output and its end are the session's, not a file's.
    pub run_session: Option<String>,
}

impl BuildRun {
    /// It outlives its step: a harness file or an engine run carries it on.
    pub fn is_background(&self) -> bool {
        self.output_path.is_some() || self.run_session.is_some()
    }

    pub fn tail_path(&self) -> Option<&str> {
        self.log_path.as_deref().or(self.output_path.as_deref())
    }
}

/// Command heads, lower-cased. A head match, not a substring.
const BUILD_HEADS: &[&[&str]] = &[
    &["flutter", "build"],
    &["dart", "compile"],
    &["npm", "run", "build"],
    &["pnpm", "build"],
    &["pnpm", "run", "build"],
    &["yarn", "build"],
    &["cargo", "build"],
    &["dotnet", "build"],
    &["dotnet", "publish"],
    &["msbuild"],
    &["iscc"],
    &["gradle", "build"],
    &["./gradlew", "build"],
    &["xcodebuild"],
];

const TEST_HEADS: &[&[&str]] = &[
    &["flutter", "test"],
    &["dart", "test"],
    &["dart", "run", "test"],
    &["npm", "test"],
    &["npm", "run", "test"],
    &["npm", "t"],
    &["pnpm", "test"],
    &["pnpm", "run", "test"],
    &["yarn", "test"],
    &["bun", "test"],
    &["deno", "test"],
    &["npx", "jest"],
    &["npx", "vitest"],
    &["npx", "playwright", "test"],
    &["jest"],
    &["vitest"],
    &["pytest"],
    &["python", "-m", "pytest"],
    &["python3", "-m", "pytest"],
    &["py", "-m", "pytest"],
    &["uv", "run", "pytest"],
    &["tox"],
    &["cargo", "test"],
    &["cargo", "nextest"],
    &["go", "test"],
    &["dotnet", "test"],
    &["mvn", "test"],
    &["mvn", "verify"],
    &["gradle", "test"],
    &["./gradlew", "test"],
    &["swift", "test"],
    &["ctest"],
    &["rspec"],
    &["bundle", "exec", "rspec"],
    &["phpunit"],
    &["mix", "test"],
];

const CHECK_HEADS: &[&[&str]] = &[
    &["flutter", "analyze"],
    &["dart", "analyze"],
    &["npm", "run", "lint"],
    &["npm", "run", "typecheck"],
    &["pnpm", "lint"],
    &["pnpm", "run", "lint"],
    &["yarn", "lint"],
    &["npx", "tsc"],
    &["npx", "eslint"],
    &["tsc"],
    &["eslint"],
    &["cargo", "clippy"],
    &["cargo", "check"],
    &["go", "vet"],
    &["mypy"],
    &["ruff", "check"],
];

const HEADS: [(RunKind, &[&[&str]]); 3] = [(RunKind::Build, BUILD_HEADS), (RunKind::Test, TEST_HEADS), (RunKind::Check, CHECK_HEADS)];

fn flutter_target(word: &str) -> Option<&'static str> {
    Some(match word {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        "apk" => "Android APK",
        "appbundle" => "Android bundle",
        "ipa" | "ios" => "iOS",
        "web" => "Web",
        _ => return None,
    })
}

/// One lexed piece: a word (quotes removed) or an operator.
struct Tok {
    text: String,
    op: bool,
}

struct Redirect {
    op: String,
    target: Option<String>,
}

impl Redirect {
    /// Whether this sends stdout to its target; `2> errors.log` alone does not.
    fn stdout(&self) -> bool {
        self.target.is_some() && matches!(self.op.as_str(), ">" | ">>" | "1>" | "1>>" | "&>" | "&>>" | "*>" | "*>>")
    }
}

#[derive(Default)]
struct Stage {
    words: Vec<String>,
    redirects: Vec<Redirect>,
}

struct Segment {
    /// The operator before this segment, or None for the first. A newline
    /// reads as `;`.
    separator: Option<String>,
    stages: Vec<Stage>,
}

impl Segment {
    fn new(separator: Option<String>) -> Self {
        Segment { separator, stages: vec![Stage::default()] }
    }
}

/// [command] split roughly as a shell would. Backslashes are kept:
/// they are Windows paths far more often than escapes.
fn lex(command: &str) -> Vec<Tok> {
    let s: Vec<char> = command.chars().collect();
    let mut out = Vec::new();
    let mut word = String::new();
    let mut raw = String::new();
    let mut in_word = false;
    fn flush(out: &mut Vec<Tok>, word: &mut String, raw: &mut String, in_word: &mut bool) {
        if *in_word {
            out.push(Tok { text: std::mem::take(word), op: false });
        }
        word.clear();
        raw.clear();
        *in_word = false;
    }
    macro_rules! op {
        ($text:expr) => {{
            flush(&mut out, &mut word, &mut raw, &mut in_word);
            out.push(Tok { text: $text.to_string(), op: true });
        }};
    }
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        let next = s.get(i + 1).copied();
        if c == '"' || c == '\'' {
            let close = s[i + 1..].iter().position(|&x| x == c).map(|p| p + i + 1);
            let end = close.unwrap_or(s.len());
            word.extend(&s[i + 1..end]);
            let after = close.map_or(s.len(), |at| at + 1);
            raw.extend(&s[i..after]);
            in_word = true;
            i = after;
            continue;
        }
        if c == ' ' || c == '\t' || c == '\r' {
            flush(&mut out, &mut word, &mut raw, &mut in_word);
            i += 1;
        } else if c == '\n' || c == ';' {
            op!(";");
            i += 1;
        } else if c == '&' && next == Some('&') {
            op!("&&");
            i += 2;
        } else if c == '|' && next == Some('|') {
            op!("||");
            i += 2;
        } else if c == '|' {
            op!("|");
            i += 1;
        } else if c == '&' && next == Some('>') {
            i += 2;
            let mut text = "&>";
            if s.get(i) == Some(&'>') {
                text = "&>>";
                i += 1;
            }
            op!(text);
        } else if c == '&' {
            op!("&");
            i += 1;
        } else if c == '<' {
            op!("<");
            i += 1;
        } else if c == '>' {
            let mut text = ">".to_string();
            let mut digit = word.chars();
            let single = digit.next().filter(|d| d.is_ascii_digit() || *d == '*').is_some() && digit.next().is_none();
            if in_word && raw == word && single {
                text = format!("{word}>");
                word.clear();
                raw.clear();
                in_word = false;
            } else {
                flush(&mut out, &mut word, &mut raw, &mut in_word);
            }
            i += 1;
            if s.get(i) == Some(&'>') {
                text.push('>');
                i += 1;
            } else if s.get(i) == Some(&'|') {
                i += 1;
            }
            if s.get(i) == Some(&'&') {
                let mut j = i + 1;
                while j < s.len() && (s[j].is_ascii_digit() || s[j] == '-') {
                    j += 1;
                }
                if j > i + 1 {
                    let fd: String = s[i + 1..j].iter().collect();
                    op!(format!("{text}&{fd}"));
                    i = j;
                    continue;
                }
            }
            op!(text);
        } else {
            word.push(c);
            raw.push(c);
            in_word = true;
            i += 1;
        }
    }
    flush(&mut out, &mut word, &mut raw, &mut in_word);
    out
}

/// Segments of pipeline stages, redirects pulled out of the words.
fn parse(command: &str) -> Vec<Segment> {
    let mut segments = vec![Segment::new(None)];
    let mut toks = lex(command).into_iter().peekable();
    while let Some(t) = toks.next() {
        let segment = segments.last_mut().unwrap();
        let stage = segment.stages.last_mut().unwrap();
        if !t.op {
            stage.words.push(t.text);
            continue;
        }
        match t.text.as_str() {
            "&&" | "||" | ";" | "&" => segments.push(Segment::new(Some(t.text))),
            "|" => segment.stages.push(Stage::default()),
            _ => {
                if t.text.contains('&') && !t.text.starts_with('&') {
                    stage.redirects.push(Redirect { op: t.text, target: None });
                    continue;
                }
                let target = match toks.peek() {
                    Some(n) if !n.op => toks.next().map(|n| n.text),
                    _ => None,
                };
                if t.text != "<" {
                    stage.redirects.push(Redirect { op: t.text, target });
                }
            }
        }
    }
    segments
}

fn leaf(word: &str) -> String {
    let flat = word.replace('\\', "/");
    let lower = flat.rsplit('/').next().unwrap_or("").to_lowercase();
    for ext in [".bat", ".cmd", ".exe", ".ps1"] {
        if let Some(stem) = lower.strip_suffix(ext) {
            return stem.to_string();
        }
    }
    lower
}

/// [words] without a leading env assignment, `sudo` or `time`.
fn command_words(words: &[String]) -> &[String] {
    let skip = words.iter().take_while(|w| (w.contains('=') && !w.starts_with('-')) || *w == "sudo" || *w == "time").count();
    &words[skip..]
}

fn match_head(words: &[String]) -> Option<(&[String], RunKind)> {
    let rest = command_words(words);
    let first = rest.first()?;
    // By leaf, so `C:\tools\flutter.bat build` is `flutter build`.
    let head = leaf(first).replace("./", "");
    for (kind, heads) in HEADS {
        for candidate in heads {
            if candidate[0].replace("./", "") != head || candidate.len() > rest.len() {
                continue;
            }
            if (1..candidate.len()).all(|k| rest[k].to_lowercase() == candidate[k]) {
                return Some((rest, kind));
            }
        }
    }
    None
}

fn first_three(words: &[String]) -> String {
    words.iter().take(3).map(String::as_str).collect::<Vec<_>>().join(" ")
}

fn label(words: &[String], kind: RunKind) -> String {
    let head = leaf(&words[0]);
    let dart_family = head == "flutter" || head == "dart";
    if kind == RunKind::Test && dart_family {
        return if head == "flutter" { "Flutter tests" } else { "Dart tests" }.into();
    }
    if kind == RunKind::Check && dart_family {
        return format!("{head} analyze");
    }
    if head == "flutter" && words.len() > 2 {
        if let Some(target) = flutter_target(&words[2].to_lowercase()) {
            let has = |flag: &str| words.iter().any(|w| w == flag);
            let mode = if has("--release") {
                Some("release")
            } else if has("--profile") {
                Some("profile")
            } else if has("--debug") {
                Some("debug")
            } else {
                None
            };
            return match mode {
                Some(mode) => format!("{target} {mode} build"),
                None => format!("{target} build"),
            };
        }
    }
    if head == "iscc" {
        return "Installer build".into();
    }
    if head == "dart" {
        return "Dart compile".into();
    }
    first_three(words)
}

/// Where a `cd` / `pushd` / `Set-Location` segment moves to.
fn cd_target(words: &[String]) -> Option<String> {
    let rest = command_words(words);
    let first = rest.first()?.to_lowercase();
    if !matches!(first.as_str(), "cd" | "pushd" | "chdir" | "set-location" | "sl") {
        return None;
    }
    for w in &rest[1..] {
        let lower = w.to_lowercase();
        if lower == "-path" || lower == "-literalpath" || lower == "/d" {
            continue;
        }
        if w.starts_with('-') && w.chars().count() > 1 {
            continue;
        }
        return Some(w.clone());
    }
    Some("~".into())
}

/// The file a later stage writes the output to (`tee`, ...).
fn pipe_file(stage: &Stage) -> Option<String> {
    let words = &stage.words;
    let head = leaf(words.first()?);
    if !matches!(head.as_str(), "tee" | "tee-object" | "out-file" | "set-content" | "add-content") {
        return None;
    }
    let mut k = 1;
    while k < words.len() {
        let lower = words[k].to_lowercase();
        if lower == "-variable" {
            return None;
        }
        if matches!(lower.as_str(), "-filepath" | "-path" | "-literalpath") {
            return words.get(k + 1).cloned();
        }
        if lower.starts_with('-') {
            if matches!(lower.as_str(), "-encoding" | "-width" | "-value") {
                k += 1;
            }
            k += 1;
            continue;
        }
        return Some(words[k].clone());
    }
    None
}

fn discarded(path: &str) -> bool {
    matches!(path.to_lowercase().as_str(), "/dev/null" | "nul" | "$null")
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `\$\?|\$LASTEXITCODE\b` (case-insensitive): the first marker's byte range.
fn exit_marker(printed: &str) -> Option<(usize, usize)> {
    const LAST: &str = "$lastexitcode";
    for (at, c) in printed.char_indices() {
        if c != '$' {
            continue;
        }
        let rest = &printed[at..];
        if rest.starts_with("$?") {
            return Some((at, at + 2));
        }
        if rest.len() >= LAST.len()
            && rest.is_char_boundary(LAST.len())
            && rest[..LAST.len()].eq_ignore_ascii_case(LAST)
            && !rest[LAST.len()..].chars().next().is_some_and(is_word_char)
        {
            return Some((at, at + LAST.len()));
        }
    }
    None
}

fn ws() -> String {
    format!("[{JS_WS_CLASS}]")
}

/// The pattern for the line an `echo <prefix>$?<suffix>` prints.
fn exit_echo(segment: &Segment) -> Option<Regex> {
    let words = &segment.stages[0].words;
    if words.len() < 2 {
        return None;
    }
    if !matches!(words[0].to_lowercase().as_str(), "echo" | "write-output" | "write-host") {
        return None;
    }
    let printed = words[1..].join(" ");
    let (start, end) = exit_marker(&printed)?;
    let prefix = dart_trim(&printed[..start]);
    let suffix = dart_trim(&printed[end..]);
    // A bare `echo $?` prints a bare number, which a build log is full of.
    if prefix.is_empty() && suffix.is_empty() {
        return None;
    }
    let ws = ws();
    Regex::new(&format!("(?mR)^{ws}*{}{ws}*(-?[0-9]+|True|False){ws}*{}{ws}*$", regex::escape(prefix), regex::escape(suffix),)).ok()
}

fn lookup(env: &[(String, String)], name: &str) -> Option<String> {
    if let Some((_, v)) = env.iter().find(|(k, _)| k.to_lowercase() == name.to_lowercase()) {
        return Some(v.clone());
    }
    if name.eq_ignore_ascii_case("home") {
        return lookup(env, "USERPROFILE");
    }
    None
}

/// [path] as a file this platform can open, resolved against
/// [cwd]. On Windows a Git Bash path (`/c/dev/x.log`, `/tmp`) maps to its real
/// place.
fn host_path(path: &str, cwd: Option<&str>, windows: bool, env: &[(String, String)]) -> Option<String> {
    static ENV: OnceLock<Regex> = OnceLock::new();
    static VAR: OnceLock<Regex> = OnceLock::new();
    static PERCENT: OnceLock<Regex> = OnceLock::new();
    static ABS_WIN: OnceLock<Regex> = OnceLock::new();
    let mut p = dart_trim(path).to_string();
    if p.is_empty() {
        return None;
    }
    if p == "~" || p.starts_with("~/") || p.starts_with("~\\") {
        let home = lookup(env, "HOME")?;
        p = format!("{home}{}", &p[1..]);
    }
    let mut unresolved = false;
    let mut expand = |re: &Regex, p: &str| -> String {
        re.replace_all(p, |c: &regex::Captures| {
            let name = c.get(1).or_else(|| c.get(2)).unwrap().as_str();
            match lookup(env, name) {
                Some(v) => v,
                None => {
                    unresolved = true;
                    c[0].to_string()
                }
            }
        })
        .into_owned()
    };
    p = expand(ENV.get_or_init(|| Regex::new(r"(?i:\$env:)([A-Za-z0-9_]+)").unwrap()), &p);
    p = expand(VAR.get_or_init(|| Regex::new(r"\$\{([A-Za-z0-9_]+)\}|\$([A-Za-z0-9_]+)").unwrap()), &p);
    if windows {
        p = expand(PERCENT.get_or_init(|| Regex::new(r"%([A-Za-z0-9_]+)%").unwrap()), &p);
    }
    if unresolved {
        return None;
    }

    let sep = if windows { "\\" } else { "/" };
    if windows {
        let b = p.as_bytes();
        let drive = b.len() >= 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && (b.len() == 2 || b[2] == b'/');
        if drive {
            p = format!("{}:{}", (b[1] as char).to_ascii_uppercase(), &p[2..]);
            if p.len() == 2 {
                p.push('/');
            }
        } else if p == "/tmp" || p.starts_with("/tmp/") {
            let temp = lookup(env, "TEMP").or_else(|| lookup(env, "TMP"))?;
            p = format!("{temp}{}", &p[4..]);
        }
        p = p.replace('/', "\\");
    }
    let absolute = if windows { ABS_WIN.get_or_init(|| Regex::new(r"^[a-zA-Z]:\\|^\\\\").unwrap()).is_match(&p) } else { p.starts_with('/') };
    if !absolute {
        // A drive-less root (`\dev\x`) belongs to a drive we cannot know.
        let cwd = cwd?;
        if p.starts_with(sep) {
            return None;
        }
        p = if cwd.ends_with(sep) { format!("{cwd}{p}") } else { format!("{cwd}{sep}{p}") };
    }
    Some(normalise(&p, sep))
}

fn normalise(path: &str, sep: &str) -> String {
    let unc = sep == "\\" && path.starts_with("\\\\");
    let parts: Vec<&str> = path.split(sep).collect();
    let mut out: Vec<&str> = Vec::new();
    for (k, part) in parts.iter().enumerate() {
        if *part == "." || (part.is_empty() && k > 0 && k < parts.len() - 1) {
            continue;
        }
        if *part == ".." {
            if out.len() > 1 {
                out.pop();
            }
            continue;
        }
        out.push(part);
    }
    let joined = out.join(sep);
    if unc && !joined.starts_with("\\\\") {
        return format!("\\{joined}");
    }
    joined
}

/// The file a backgrounded run streams into, from the
/// harness's prose.
pub fn background_output_path(result: Option<&str>) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        let ws = ws();
        Regex::new(&format!(r"Output is being written to:{ws}*([^{JS_WS_CLASS}][^\n\r\x{{2028}}\x{{2029}}]*?)(?:\.{ws}|\.$|{ws}{{2,}}|$)")).unwrap()
    });
    let caps = re.captures(result?)?;
    let path = dart_trim(caps.get(1)?.as_str());
    if path.is_empty() {
        return None;
    }
    Some(path.strip_suffix('.').unwrap_or(path).to_string())
}

/// The build in a shell step, or None. The first matching
/// `&&` / `||` / `;` segment wins. [env] is the environment paths expand
/// against, in its own order.
pub fn describe_build_run(shell_command: Option<&str>, result: Option<&str>, windows: bool, env: &[(String, String)]) -> Option<BuildRun> {
    let command = dart_trim(shell_command?);
    if command.is_empty() {
        return None;
    }
    let segments = parse(command);
    let mut cwd: Option<String> = None;
    for (k, segment) in segments.iter().enumerate() {
        let first = &segment.stages[0];
        let Some((words, kind)) = match_head(&first.words) else {
            if let Some(dir) = cd_target(&first.words) {
                cwd = host_path(&dir, cwd.as_deref(), windows, env);
            }
            continue;
        };

        let mut written: Option<String> = None;
        for r in &first.redirects {
            if r.stdout() {
                written = r.target.clone();
            }
        }
        for stage in &segment.stages[1..] {
            if written.is_some() {
                break;
            }
            written = pipe_file(stage);
            for r in &stage.redirects {
                if written.is_none() && r.stdout() {
                    written = r.target.clone();
                }
            }
        }
        let log_path = match written {
            Some(w) if !discarded(&w) => host_path(&w, cwd.as_deref(), windows, env),
            _ => None,
        };

        let after = segments.get(k + 1);
        let sep = after.and_then(|a| a.separator.as_deref());
        return Some(BuildRun {
            label: label(words, kind),
            kind,
            command: command.to_string(),
            output_path: background_output_path(result),
            log_path,
            exit_echo: if sep == Some(";") { after.and_then(exit_echo) } else { None },
            exit_code_is_builds: segment.stages.len() == 1 && (after.is_none() || sep == Some("&&")),
            run_session: None,
        });
    }
    // Unrecognised but backgrounded still gets the card.
    let output_path = background_output_path(result)?;
    Some(BuildRun {
        label: command_label(&segments),
        kind: RunKind::Command,
        command: command.to_string(),
        output_path: Some(output_path),
        log_path: None,
        exit_echo: None,
        exit_code_is_builds: true,
        run_session: None,
    })
}

/// A short name for an unrecognised command.
fn command_label(segments: &[Segment]) -> String {
    for segment in segments {
        let words = command_words(&segment.stages[0].words);
        if words.is_empty() || cd_target(words).is_some() {
            continue;
        }
        return first_three(words);
    }
    first_three(&segments[0].stages[0].words)
}

/// The environment read when none is given.
pub fn process_env() -> Vec<(String, String)> {
    std::env::vars().collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuildOutcome {
    Running,
    Succeeded,
    Failed,
    Stopped,
}

impl BuildOutcome {
    pub fn name(self) -> &'static str {
        match self {
            BuildOutcome::Running => "running",
            BuildOutcome::Succeeded => "succeeded",
            BuildOutcome::Failed => "failed",
            BuildOutcome::Stopped => "stopped",
        }
    }
}

/// `BuildProgress`: what a run's output says so far.
#[derive(Debug, Clone)]
pub struct BuildProgress {
    pub outcome: BuildOutcome,
    /// The output lines, blank ones dropped.
    pub lines: Vec<String>,
    /// The step the build is on, in the tool's own words.
    pub phase: Option<String>,
    pub exit_code: Option<i64>,
    /// Whether [exit_code] came from the command's own `echo ... $?`.
    pub echoed: bool,
}

/// Trims trailing JavaScript whitespace.
fn trim_right(s: &str) -> &str {
    s.trim_end_matches(|c: char| dart_trim(c.encode_utf8(&mut [0; 4])).is_empty())
}

fn phase_patterns() -> &'static [Regex] {
    static RES: OnceLock<Vec<Regex>> = OnceLock::new();
    RES.get_or_init(|| {
        let ws = ws();
        [
            r"^(Building|Compiling|Linking|Running|Resolving|Downloading)(?:$|[^A-Za-z0-9_])".to_string(),
            format!(r"^{ws}*(Restoring|Generating|Packaging|Signing|Archiving)(?:$|[^A-Za-z0-9_])"),
            r"^[0-9]+:[0-9]+ \+[0-9]+".to_string(),
        ]
        .iter()
        .map(|p| Regex::new(p).unwrap())
        .collect()
    })
}

/// A run's raw output folded into what the card shows.
/// [exit_echo] wins over the `[exited with code N]` trailer.
pub fn read_build_progress(output: &str, exit_echo: Option<&Regex>) -> BuildProgress {
    static TRAILER: OnceLock<Regex> = OnceLock::new();
    static KILLED: OnceLock<Regex> = OnceLock::new();
    let trailer = TRAILER.get_or_init(|| Regex::new(r"\[exited with code (-?[0-9]+)\]").unwrap()).captures(output);
    let killed = match trailer {
        Some(_) => None,
        None => KILLED.get_or_init(|| Regex::new(&format!(r"(?mR)^\[killed\]{}*$", ws())).unwrap()).find(output),
    };
    let end = trailer.as_ref().map(|t| t.get(0).unwrap().start()).or(killed.map(|k| k.start()));
    let mut body = end.map_or(output, |e| &output[..e]).to_string();
    let mut code: Option<i64> = None;
    let mut echoed = false;
    if let Some(echo) = exit_echo {
        let last = echo.captures_iter(&body).last().map(|m| {
            let value = match &m[1] {
                "True" => Some(0),
                "False" => Some(1),
                v => v.parse().ok(),
            };
            (value, m.get(0).unwrap().range())
        });
        if let Some((value, whole)) = last {
            code = value;
            echoed = code.is_some();
            if echoed {
                body.replace_range(whole, "");
            }
        }
    }
    let lines: Vec<String> = body.split('\n').map(trim_right).filter(|l| !dart_trim(l).is_empty()).map(str::to_string).collect();
    let phase = lines.iter().rev().find(|l| phase_patterns().iter().any(|p| p.is_match(l))).map(|l| dart_trim(l).to_string());
    if !echoed {
        code = trailer.and_then(|t| t[1].parse().ok());
    }
    BuildProgress {
        outcome: match code {
            Some(0) => BuildOutcome::Succeeded,
            Some(_) => BuildOutcome::Failed,
            None if killed.is_some() => BuildOutcome::Stopped,
            None => BuildOutcome::Running,
        },
        lines,
        phase,
        exit_code: code,
        echoed,
    }
}
