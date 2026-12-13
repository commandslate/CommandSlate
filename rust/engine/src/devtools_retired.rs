// Settings > Development tools is gone: the app no longer installs
// toolchains or puts them on the operator's shell. An install that had shell
// integration on still has the marked block in its shell profiles (and, on
// Windows, user PATH entries and variables), all recorded in
// `<data>/shell/integration.json`. At launch this takes back out only what
// the app wrote, then forgets the record; it runs again until that works.
// The toolchains under `<data>/tools` stay where they are: the operator's
// to keep or delete.

use std::path::{Path, PathBuf};

use serde_json::Value;

const BLOCK_BEGIN: &str = "# >>> CommandSlate development tools >>>";
const BLOCK_END: &str = "# <<< CommandSlate development tools <<<";
const FISH_CONF: &str = "commandslate-devtools.fish";

/// What shell integration recorded writing.
#[derive(Debug, Default, PartialEq)]
struct Written {
    profiles: Vec<String>,
    created_profiles: Vec<String>,
    windows_path: Vec<String>,
    windows_variables: Vec<(String, String)>,
}

fn written(v: &Value) -> Written {
    let strings =
        |k: &str| -> Vec<String> { v.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect() };
    Written {
        profiles: strings("profiles"),
        created_profiles: strings("createdProfiles"),
        windows_path: strings("windowsPath"),
        windows_variables: v
            .get("windowsVariables")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
            .collect(),
    }
}

/// [content] without the app's marked block, and the blank line it was given before it.
fn remove_block(content: &str) -> String {
    let Some(begin) = content.find(BLOCK_BEGIN) else {
        return content.to_string();
    };
    let Some(end_at) = content[begin..].find(BLOCK_END).map(|i| begin + i) else {
        return content.to_string();
    };
    let mut end = end_at + BLOCK_END.len();
    if content[end..].starts_with('\n') {
        end += 1;
    }
    let mut start = content[..begin].rfind('\n').map_or(0, |i| i + 1);
    if start >= 2 && &content[start - 2..start] == "\n\n" {
        start -= 1;
    }
    format!("{}{}", &content[..start], &content[end..])
}

/// The profiles to look in: those recorded, and the ones the app writes to by default.
fn candidates(record: &Written, home: Option<&Path>, zdotdir: Option<&Path>) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = record.profiles.iter().map(PathBuf::from).collect();
    if let Some(home) = home {
        let zdot = zdotdir.unwrap_or(home);
        for p in [zdot.join(".zshenv"), home.join(".bashrc"), home.join(".bash_profile"), home.join(".bash_login"), home.join(".profile")] {
            if !found.contains(&p) {
                found.push(p);
            }
        }
    }
    found
}

/// Takes the block out of one profile, through a symlink to its file. A
/// profile the app made and that is now empty goes too.
fn clean_profile(path: &Path, created: bool) -> std::io::Result<()> {
    if path.file_name().is_some_and(|n| n == FISH_CONF) {
        return remove_if_there(path);
    }
    let is_link = std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink());
    let target = if is_link { std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()) } else { path.to_path_buf() };
    let Ok(before) = std::fs::read_to_string(&target) else {
        return Ok(());
    };
    let after = remove_block(&before);
    if after != before {
        std::fs::write(&target, &after)?;
    }
    if created && !is_link && after.trim().is_empty() {
        remove_if_there(path)?;
    }
    Ok(())
}

fn remove_if_there(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn ps_quote(v: &str) -> String {
    format!("'{}'", v.replace('\'', "''"))
}

/// The PowerShell that takes the recorded PATH folders out of the user PATH
/// and removes each recorded variable still holding the value the app set.
fn windows_script(record: &Written) -> String {
    let drop: Vec<String> = record.windows_path.iter().map(|d| ps_quote(&d.trim().trim_end_matches(['\\', '/']).to_lowercase())).collect();
    let mut lines = vec![
        r"$k = 'HKCU:\Environment'".to_string(),
        "$item = Get-Item -Path $k".to_string(),
        format!("$drop = @({})", drop.join(", ")),
        "$path = [string]$item.GetValue('Path', '', 'DoNotExpandEnvironmentNames')".to_string(),
        r"$kept = @($path -split ';' | Where-Object { $_.Trim() -and ($drop -notcontains $_.Trim().TrimEnd('\', '/').ToLower()) })".to_string(),
        "if (($kept -join ';') -ne $path) { Set-ItemProperty -Path $k -Name Path -Value ($kept -join ';') -Type ExpandString }".to_string(),
    ];
    for (name, value) in &record.windows_variables {
        lines.push(format!(
            "if ([string]$item.GetValue({n}, $null, 'DoNotExpandEnvironmentNames') -eq {v}) {{ Remove-ItemProperty -Path $k -Name {n} }}",
            n = ps_quote(name),
            v = ps_quote(value)
        ));
    }
    // New terminals see the change without signing out.
    lines.push("[Environment]::SetEnvironmentVariable('COMMANDSLATE_DEVTOOLS', $null, 'User')".to_string());
    lines.join("\n")
}

fn run_windows(record: &Written) -> Result<(), String> {
    let mut command = std::process::Command::new("powershell");
    command.args(["-NoProfile", "-NonInteractive", "-Command", &windows_script(record)]);
    let out = crate::worktree_setup::run_bounded(command, Some(std::time::Duration::from_secs(60)));
    match out.exit_code {
        Some(0) => Ok(()),
        code => Err(format!("PowerShell exited {code:?}: {}", out.output.trim())),
    }
}

/// Undoes what shell integration wrote, once; the record stays for the next
/// launch when any part fails.
pub fn sweep(data_root: &Path) {
    let dir = data_root.join("shell");
    let Some(record) = std::fs::read_to_string(dir.join("integration.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
        return;
    };
    let record = written(&record);
    let home = crate::harness_auth::user_home();
    let zdotdir = std::env::var_os("ZDOTDIR").filter(|v| !v.is_empty()).map(PathBuf::from);
    let mut failed = None;
    if !cfg!(windows) {
        for path in candidates(&record, home.as_deref(), zdotdir.as_deref()) {
            let created = record.created_profiles.iter().any(|c| Path::new(c) == path);
            if let Err(e) = clean_profile(&path, created) {
                failed = Some(format!("{}: {e}", path.display()));
            }
        }
        if let Some(home) = &home {
            let config = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".config"));
            if let Err(e) = remove_if_there(&config.join("fish").join("conf.d").join(FISH_CONF)) {
                failed = Some(e.to_string());
            }
        }
    } else if !record.windows_path.is_empty() || !record.windows_variables.is_empty() {
        if let Err(e) = run_windows(&record) {
            failed = Some(e);
        }
    }
    if let Some(why) = failed {
        eprintln!("[devtools] could not take shell integration out yet: {why}");
        return;
    }
    for name in ["env.sh", "env.fish", "tools.json", "integration.json"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> String {
        format!("{BLOCK_BEGIN}\n[ -f '/d/shell/env.sh' ] && . '/d/shell/env.sh'\n{BLOCK_END}\n")
    }

    #[test]
    fn the_block_and_the_blank_line_before_it_go() {
        let profile = format!("export A=1\n\n{}", block());
        assert_eq!(remove_block(&profile), "export A=1\n");
        let middle = format!("export A=1\n\n{}export B=2\n", block());
        assert_eq!(remove_block(&middle), "export A=1\nexport B=2\n");
    }

    #[test]
    fn a_profile_without_the_block_is_left_as_it_is() {
        assert_eq!(remove_block("export A=1\n"), "export A=1\n");
        // Half a block is not the app's.
        let half = format!("{BLOCK_BEGIN}\nexport A=1\n");
        assert_eq!(remove_block(&half), half);
    }

    #[test]
    fn recorded_profiles_lose_the_block_and_a_made_one_goes() {
        let root = std::env::temp_dir().join(format!("cs-devtools-retired-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let kept = root.join(".zshrc");
        let made = root.join(".profile");
        std::fs::write(&kept, format!("alias g=git\n\n{}", block())).unwrap();
        std::fs::write(&made, block()).unwrap();
        let record = serde_json::json!({
            "enabled": true,
            "profiles": [kept.display().to_string(), made.display().to_string()],
            "createdProfiles": [made.display().to_string()],
        });

        let written = written(&record);
        for path in candidates(&written, None, None) {
            let created = written.created_profiles.iter().any(|c| Path::new(c) == path);
            clean_profile(&path, created).unwrap();
        }
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "alias g=git\n");
        assert!(!made.exists(), "a profile the app made and emptied goes");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_windows_script_drops_only_what_was_recorded() {
        let record = Written {
            windows_path: vec![r"C:\Users\s\AppData\CommandSlate\tools\node\current\".into()],
            windows_variables: vec![("JAVA_HOME".into(), r"C:\x\jdk".into())],
            ..Written::default()
        };
        let script = windows_script(&record);
        assert!(script.contains(r"$drop = @('c:\users\s\appdata\commandslate\tools\node\current')"));
        assert!(script.contains(r"-eq 'C:\x\jdk') { Remove-ItemProperty -Path $k -Name 'JAVA_HOME' }"));
    }
}
