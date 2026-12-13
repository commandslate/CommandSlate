// A Grok chat's own `GROK_HOME`:
// `<thread dir>/agent-homes/grok/<thread id>` with CommandSlateMCP in its
// `config.toml`, the operator's sign-in linked in, and the chat's folders
// trusted. Grok takes MCP servers from its home alone, so a chat without
// one has no workspace tools.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::chat_mcp::{toml_str, Server, SERVER_NAME};
use crate::folder_trust::Status;
use crate::threads::ChatTarget;
use crate::workspaces::write_file;

/// The variable Grok reads its home from.
pub const HOME_VARIABLE: &str = "GROK_HOME";

/// A relay's startup timeout, longer than the CLI's default.
const STARTUP_SECONDS: i64 = 120;

/// The sign-in first, whose absence is mirrored too.
const SIGN_IN_FILES: [&str; 2] = ["auth.json", "mcp_credentials.json"];

/// The agent's home directory for the thread agent's pane.
pub fn path(target: &ChatTarget) -> PathBuf {
    target.thread_dir.join("agent-homes").join("grok").join(&target.thread_id)
}

/// The operator's own Grok home, which every pane home
/// is seeded from. One the engine was started with comes first, as it does
/// for `usage1`.
fn account_home() -> Option<PathBuf> {
    let set = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
    if let Some(home) = set(HOME_VARIABLE) {
        return Some(PathBuf::from(home));
    }
    Some(PathBuf::from(set("USERPROFILE").or_else(|| set("HOME"))?).join(".grok"))
}

fn owner_only(file: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(file, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = file;
}

/// A TOML key, bare where it may be.
fn toml_key(key: &str) -> String {
    let bare = !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if bare {
        key.to_string()
    } else {
        toml_str(key)
    }
}

/// The MCP TOML for the one server a chat is given. Grok's header
/// table is `headers`, where Codex's is `http_headers`.
pub fn config(server: Option<&Server>, tool_seconds: i64) -> String {
    let Some(server) = server else {
        return String::new();
    };
    let mut out = format!("[mcp_servers.{}]\n", toml_key(SERVER_NAME));
    let limits = format!("tool_timeout_sec = {tool_seconds}\nstartup_timeout_sec = {STARTUP_SECONDS}\n");
    match server {
        Server::Host { port, token } => {
            out.push_str(&format!("url = {}\n", toml_str(&format!("http://127.0.0.1:{port}/mcp"))));
            out.push_str(&format!("headers = {{ Authorization = {} }}\n", toml_str(&format!("Bearer {token}"))));
            out.push_str(&limits);
        }
        Server::Relay { launch, environment } => {
            out.push_str(&format!("command = {}\n", toml_str(&launch.command)));
            if !launch.args.is_empty() {
                let args: Vec<String> = launch.args.iter().map(|arg| toml_str(arg)).collect();
                out.push_str(&format!("args = [{}]\n", args.join(", ")));
            }
            out.push_str(&limits);
            if !environment.is_empty() {
                out.push_str(&format!("[mcp_servers.{}.env]\n", toml_key(SERVER_NAME)));
                for (key, value) in environment {
                    let value = value.as_str().unwrap_or_default();
                    out.push_str(&format!("{} = {}\n", toml_key(key), toml_str(value)));
                }
            }
        }
    }
    out.push('\n');
    out
}

/// `p.normalize`, as far as a folder key needs: no `.`, no trailing separator.
fn normalized(path: &str) -> String {
    let parts: PathBuf = Path::new(path).components().filter(|part| *part != Component::CurDir).collect();
    parts.to_string_lossy().into_owned()
}

/// The checkout [dir] is in, and for a linked worktree its
/// main checkout, which is what Grok keys a worktree's trust on.
fn git_root(dir: &str) -> Option<String> {
    let mut current = PathBuf::from(normalized(dir));
    for _ in 0..40 {
        let dot = current.join(".git");
        if dot.is_dir() {
            return Some(current.to_string_lossy().into_owned());
        }
        if dot.is_file() {
            let text = fs::read_to_string(&dot).ok()?;
            let here = current.to_string_lossy().into_owned();
            let Some(named) = text.trim().strip_prefix("gitdir:") else {
                return Some(here);
            };
            let named = Path::new(named.trim());
            let git_dir = if named.is_absolute() { named.to_path_buf() } else { current.join(named) };
            let parts: Vec<Component> = git_dir.components().filter(|part| *part != Component::CurDir).collect();
            let is = |part: &Component, name: &str| part.as_os_str() == name;
            let at = parts.iter().rposition(|part| is(part, "worktrees"));
            return Some(match at {
                Some(at) if at > 0 && is(&parts[at - 1], ".git") => parts[..at - 1].iter().collect::<PathBuf>().to_string_lossy().into_owned(),
                _ => here,
            });
        }
        if !current.pop() {
            return None;
        }
    }
    None
}

/// A line scan, so a shape the CLI grows
/// later reads as nothing.
fn trusted_keys(toml: &str) -> Vec<String> {
    let mut keys = Vec::new();
    let mut pending: Option<String> = None;
    for line in toml.lines().map(str::trim) {
        if let Some(key) = line.strip_prefix("[folders.'").and_then(|rest| rest.strip_suffix("']")) {
            pending = Some(key.to_string());
            continue;
        }
        if line.starts_with('[') {
            pending = None;
            continue;
        }
        let trusted = line.split_once('=').is_some_and(|(key, value)| key.trim() == "trusted" && value.trim() == "true");
        if trusted {
            keys.extend(pending.take());
        }
    }
    keys
}

/// Grok's trusted folders as TOML. A key holding a quote cannot be a literal key.
fn trusted_toml(folders: &BTreeSet<String>, at: i64) -> String {
    folders
        .iter()
        .filter(|folder| !folder.is_empty() && !folder.contains('\''))
        .map(|folder| format!("[folders.'{folder}']\ntrusted = true\ndecided_at = {at}\n\n"))
        .collect()
}

/// Grok's first-run trust prompt has nobody to
/// answer it in a chat, so the chat's folders are answered for here, beside
/// what the operator already trusted. Only a folder whose trust answer
/// allows it is answered for, and one the operator refused is taken out,
/// wherever it was trusted before.
fn seed_trust(home: &Path, account: Option<&Path>, folders: &[String], trust: &dyn Fn(&str) -> Status) {
    let mut trusted = BTreeSet::new();
    let mut add = |path: &str| {
        if !path.is_empty() && trust(path).allows_trust() {
            trusted.insert(normalized(path));
        }
    };
    for folder in folders.iter().filter(|folder| !folder.is_empty()) {
        add(folder);
        if let Some(root) = git_root(folder) {
            add(&root);
        }
    }
    let own = home.join("trusted_folders.toml");
    let stores = account.map(|account| account.join("trusted_folders.toml")).into_iter().chain([own.clone()]);
    for store in stores {
        trusted.extend(trusted_keys(&fs::read_to_string(store).unwrap_or_default()));
    }
    trusted.retain(|folder| trust(folder) != Status::NotTrusted);
    let toml = trusted_toml(&trusted, chrono::Utc::now().timestamp());
    // Empty still rewrites a store there: its last folder may now be refused.
    if !toml.is_empty() || own.exists() {
        let _ = fs::write(own, toml);
    }
}

fn note_of(dest: &Path) -> PathBuf {
    let name = dest.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    dest.with_file_name(format!(".{name}.source"))
}

/// Where a sign-in file is, when it was written and its size.
fn stamp(file: &Path) -> Option<String> {
    let meta = fs::metadata(file).ok()?;
    let at = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(format!("{}\n{}\n{}", file.to_string_lossy(), at.as_micros(), meta.len()))
}

/// Whether both paths are one file on disk.
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::metadata(a), fs::metadata(b)) {
            (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (a, b);
        false
    }
}

/// A CLI that refreshes its token by replacing the
/// file leaves the pane's copy live and the account's spent. The pane's goes
/// back into the account's in place, so every home linked to it has it; only
/// when the pane's was made from that very file and is the newer, since a
/// new sign-in to the account always wins.
fn adopt_refreshed(src: &Path, dest: &Path) {
    let note = note_of(dest);
    if !dest.is_file() || same_file(src, dest) || !note.is_file() {
        return;
    }
    let still_the_source = same_file(&note, src) || stamp(src).is_some_and(|stamp| fs::read(&note).is_ok_and(|kept| kept == stamp.as_bytes()));
    let written = |file: &Path| fs::metadata(file).and_then(|meta| meta.modified()).ok();
    let newer = matches!((written(dest), written(src)), (Some(dest), Some(src)) if dest > src);
    if !still_the_source || !newer {
        return;
    }
    if let Some(fresh) = fs::read(dest).ok().filter(|bytes| !bytes.is_empty()) {
        // In place, not a rename: a rename would cut the other homes' links.
        let _ = fs::write(src, fresh);
    }
}

/// A second hard link to the account's file where one
/// can be compared, else its stamp.
fn note_source(src: &Path, dest: &Path) {
    let note = note_of(dest);
    let _ = fs::remove_file(&note);
    if cfg!(unix) && fs::hard_link(src, &note).is_ok() {
        return;
    }
    if let Some(stamp) = stamp(src) {
        let _ = fs::write(&note, stamp);
        owner_only(&note);
    }
}

/// The account's sign-in files as hard links in the
/// pane home (copies across volumes), so a token refreshed in place is
/// everyone's. A signed-out account leaves the pane signed out too.
fn link_sign_in(home: &Path, account: &Path) {
    link_sign_in_files(home, account, &SIGN_IN_FILES);
}

/// [link_sign_in] for any harness's [files], relative to its home; the
/// first is the sign-in, whose absence is mirrored.
pub(crate) fn link_sign_in_files(home: &Path, account: &Path, files: &[&str]) {
    for (index, name) in files.iter().enumerate() {
        let (src, dest) = (account.join(name), home.join(name));
        if !src.is_file() {
            if index == 0 {
                let _ = fs::remove_file(&dest);
            }
            continue;
        }
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        adopt_refreshed(&src, &dest);
        let _ = fs::remove_file(&dest);
        if fs::hard_link(&src, &dest).is_err() && fs::copy(&src, &dest).is_ok() {
            owner_only(&dest);
        }
        note_source(&src, &dest);
    }
}

/// Builds the chat's home and returns it. [folders] are what the chat works
/// in, its working directory first; each one's trust answer is read from
/// the data root's `folder_trust.json`.
pub fn prepare(
    data_root: &Path,
    target: &ChatTarget,
    folders: &[String],
    server: Option<&Server>,
    own: &[crate::mcp_servers::Own],
    tool_seconds: i64,
    slot_home: Option<&Path>,
) -> Result<String, String> {
    let trust = |path: &str| crate::folder_trust::status_of(data_root, path);
    // The account slot's home is the sign-in it seeds from, else the operator's own.
    let account = slot_home.map(Path::to_path_buf).or_else(account_home);
    prepare_from(target, account.as_deref(), folders, server, own, tool_seconds, &trust)
}

fn prepare_from(
    target: &ChatTarget,
    account: Option<&Path>,
    folders: &[String],
    server: Option<&Server>,
    own: &[crate::mcp_servers::Own],
    tool_seconds: i64,
    trust: &dyn Fn(&str) -> Status,
) -> Result<String, String> {
    let home = path(target);
    fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    // It holds the chat's token, so only its owner reads it.
    let file = home.join("config.toml");
    let text = config(server, tool_seconds) + &crate::mcp_servers::toml_tables(own);
    write_file(&file, &text).map_err(|(_, why)| why)?;
    owner_only(&file);
    if let Some(account) = account {
        link_sign_in(&home, account);
    }
    seed_trust(&home, account, folders, trust);
    Ok(home.to_string_lossy().into_owned())
}

/// Whether this home has conversation [session],
/// which names a file or folder under `sessions/`.
pub fn has_session(target: &ChatTarget, session: &str) -> bool {
    fn holds(dir: &Path, session: &str, depth: u8) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        entries.flatten().any(|entry| {
            entry.file_name().to_string_lossy().contains(session) || (depth > 0 && entry.path().is_dir() && holds(&entry.path(), session, depth - 1))
        })
    }
    !session.is_empty() && holds(&path(target).join("sessions"), session, 4)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_mcp::ServerLaunch;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("cs-grok-home-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::canonicalize(&root).unwrap()
    }

    fn target(root: &Path) -> ChatTarget {
        ChatTarget { thread_id: "t-1".into(), thread_dir: root.join("thread"), provider: "grok".into() }
    }

    #[test]
    fn the_host_entry_uses_groks_header_key_and_both_timeouts() {
        let host = Server::Host { port: 4100, token: "tok".into() };
        assert_eq!(
            config(Some(&host), 720),
            "[mcp_servers.commandslate-mcp]\nurl = \"http://127.0.0.1:4100/mcp\"\n\
             headers = { Authorization = \"Bearer tok\" }\ntool_timeout_sec = 720\nstartup_timeout_sec = 120\n\n"
        );
        let mut environment = serde_json::Map::new();
        environment.insert("WORKSPACE_ROLE".into(), "director".into());
        let launch = ServerLaunch { command: "dart".into(), args: vec!["run".into(), "a b.dart".into()] };
        let relay = config(Some(&Server::Relay { launch, environment }), 720);
        assert!(relay.contains("command = \"dart\"\nargs = [\"run\", \"a b.dart\"]\n"));
        assert!(relay.ends_with("[mcp_servers.commandslate-mcp.env]\nWORKSPACE_ROLE = \"director\"\n\n"));
        assert_eq!(config(None, 720), "");
    }

    #[test]
    fn a_home_links_the_sign_in_trusts_the_folders_and_mirrors_a_sign_out() {
        let root = scratch("home");
        let account = root.join("account");
        let repo = root.join("repo");
        let worktree = root.join("wt");
        fs::create_dir_all(repo.join(".git").join("worktrees").join("wt")).unwrap();
        fs::create_dir_all(&worktree).unwrap();
        fs::create_dir_all(&account).unwrap();
        let gitdir = repo.join(".git").join("worktrees").join("wt");
        fs::write(worktree.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        fs::write(account.join("auth.json"), "first").unwrap();
        fs::write(
            account.join("trusted_folders.toml"),
            "[folders.'/already']\ntrusted = true\ndecided_at = 1\n\n[folders.'/refused']\ntrusted = false\n",
        )
        .unwrap();
        let target = target(&root);
        let folders = vec![worktree.to_string_lossy().into_owned()];
        let open = |_: &str| Status::NoAgentSettings;
        let home = PathBuf::from(prepare_from(&target, Some(&account), &folders, None, &[], 720, &open).unwrap());
        assert_eq!(home, root.join("thread").join("agent-homes").join("grok").join("t-1"));
        assert_eq!(fs::read_to_string(home.join("auth.json")).unwrap(), "first");
        let trust = fs::read_to_string(home.join("trusted_folders.toml")).unwrap();
        let keys = trusted_keys(&trust);
        assert!(keys.contains(&worktree.to_string_lossy().into_owned()), "{trust}");
        assert!(keys.contains(&repo.to_string_lossy().into_owned()), "{trust}");
        assert!(keys.contains(&"/already".to_string()) && !keys.contains(&"/refused".to_string()));

        // An in-place refresh in the account reaches the pane through the link.
        fs::write(account.join("auth.json"), "second").unwrap();
        #[cfg(unix)]
        assert_eq!(fs::read_to_string(home.join("auth.json")).unwrap(), "second");

        // The CLI replaced the pane's file: the next launch carries it back.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::remove_file(home.join("auth.json")).unwrap();
        fs::write(home.join("auth.json"), "refreshed").unwrap();
        prepare_from(&target, Some(&account), &folders, None, &[], 720, &open).unwrap();
        #[cfg(unix)]
        assert_eq!(fs::read_to_string(account.join("auth.json")).unwrap(), "refreshed");

        fs::remove_file(account.join("auth.json")).unwrap();
        prepare_from(&target, Some(&account), &folders, None, &[], 720, &open).unwrap();
        assert!(!home.join("auth.json").exists());

        assert!(!has_session(&target, "abc"));
        fs::create_dir_all(home.join("sessions").join("enc").join("abc")).unwrap();
        assert!(has_session(&target, "abc"));
        let _ = fs::remove_dir_all(&root);
    }
}
