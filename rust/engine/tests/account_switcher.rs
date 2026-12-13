// The account switcher's hub (hacct1) end to end, against a stand-in
// `claude` on a scratch data root and home: Add account asked twice, a
// sign-in that ends while a probe runs, a status that cannot be read back,
// an Add account from a pinned workspace, and a cancel. No real CLI runs and
// no real sign-in is made; the stand-in "signs in" by writing a file in the
// config home it was given.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use cs_engine::harness_account_hub::{Host, Hub};
use cs_engine::harness_accounts::{Accounts, AMBIENT};
use serde_json::{json, Value};

/// `auth status` names whoever `who` in the config home says, after the
/// seconds in `$CS_T_CONTROL/delay`, or fails unreadably while
/// `$CS_T_CONTROL/broken` is there. `auth login` prints its page, reads the
/// pasted `name#state`, and signs in as `name@example.test`.
const STAND_IN: &str = r#"#!/bin/sh
home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
case "$1 $2" in
  "auth status")
    [ -f "$CS_T_CONTROL/delay" ] && sleep "$(cat "$CS_T_CONTROL/delay")"
    if [ -f "$CS_T_CONTROL/broken" ]; then echo "boom"; exit 2; fi
    if [ -f "$home/who" ]; then
      printf '{"loggedIn": true, "email": "%s", "orgName": "Org", "subscriptionType": "max"}\n' "$(cat "$home/who")"
    else
      echo '{"loggedIn": false}'
      exit 1
    fi
    ;;
  "auth login")
    echo "Open https://login.test/oauth?x=1 to sign in"
    read -r line
    mkdir -p "$home"
    printf '%s@example.test' "${line%%#*}" > "$home/who"
    ;;
  *) exit 64 ;;
esac
"#;

struct NoChats;
impl Host for NoChats {
    fn chats(&self) -> Vec<(String, bool)> {
        Vec::new()
    }
    fn restart(&self, _: Vec<String>) {}
    fn relaunch(&self, _: Vec<String>) {}
}

struct Bench {
    hub: Arc<Hub>,
    accounts: Accounts,
    control: PathBuf,
}

impl Bench {
    fn act(&self, action: Value) -> Result<Option<Value>, String> {
        self.hub.act(action.as_object().unwrap())
    }

    fn claude(&self, workspace: Option<&Path>) -> Value {
        let view = self.hub.view(workspace, None);
        let providers = view["providers"].as_array().unwrap();
        let mut claude = providers.iter().find(|p| p["id"] == "claude").expect("the stand-in claude is found").clone();
        claude["signingIn"] = view["signingIn"].clone();
        claude["loginStatus"] = view["loginStatus"].clone();
        claude
    }

    /// The view once [done] holds, read every 50 ms for fifteen seconds.
    fn wait(&self, what: &str, done: impl Fn(&Value) -> bool) -> Value {
        let began = Instant::now();
        loop {
            let view = self.claude(None);
            if done(&view) {
                return view;
            }
            assert!(began.elapsed() < Duration::from_secs(15), "timed out waiting for {what}: {view}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn added_slots(&self) -> Vec<String> {
        self.accounts.persisted_slots().into_iter().map(|s| s.id).collect()
    }

    /// Add account, up to the stand-in waiting on its pasted code; the new slot's id.
    fn add(&self, workspace: Option<&Path>) -> String {
        let before = self.added_slots();
        let mut ask = json!({"action": "add", "providerId": "claude"});
        if let Some(workspace) = workspace {
            ask["workspaceDir"] = json!(workspace.to_string_lossy());
        }
        self.act(ask).unwrap();
        let view = self.wait("the sign-in's page", |v| v["loginStatus"]["phase"] == "awaitingBrowser");
        let slot = view["signingIn"]["slotId"].as_str().unwrap().to_string();
        assert!(!before.contains(&slot), "a new slot is signing in");
        slot
    }

    /// Pastes [name]'s code, and the view once the sign-in has ended, been
    /// read, and left the notice of kind [ends_with]. A notice set on the way
    /// (a merge's, before the switch clears it) is not the end.
    fn finish(&self, name: &str, ends_with: &str) -> Value {
        self.act(json!({"action": "submitCode", "code": format!("{name}#state")})).unwrap();
        self.wait("the sign-in to end", |v| v["signingIn"].is_null() && v["probing"] == false && v["notice"]["kind"] == ends_with);
        // Read again: a view put together while the sign-in ended can hold
        // its notice beside the account in use from before the switch, which
        // the notice is set after.
        self.claude(None)
    }

    fn idle(&self) -> Value {
        self.wait("the probes to end", |v| v["signingIn"].is_null() && v["probing"] == false)
    }
}

fn slot<'a>(view: &'a Value, id: &str) -> &'a Value {
    view["slots"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap_or(&Value::Null)
}

#[test]
fn the_switcher_adds_reads_and_keeps_accounts_against_a_stand_in_claude() {
    let root = std::env::temp_dir().join(format!("cs-switcher-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (bin, home, data, control) = (root.join("bin"), root.join("home"), root.join("data"), root.join("control"));
    for dir in [&bin, &home, &data, &control] {
        fs::create_dir_all(dir).unwrap();
    }
    let root = fs::canonicalize(&root).unwrap();
    let (bin, home, data, control) = (root.join("bin"), root.join("home"), root.join("data"), root.join("control"));
    fs::write(bin.join("claude"), STAND_IN).unwrap();
    fs::set_permissions(bin.join("claude"), fs::Permissions::from_mode(0o755)).unwrap();
    fs::create_dir_all(home.join(".claude")).unwrap();
    fs::write(home.join(".claude/who"), "me@example.test").unwrap();
    // One test in this process, so its environment is this test's alone: the
    // stand-in first on PATH, a scratch home, and no config home of the
    // operator's own carried in.
    std::env::set_var("PATH", format!("{}:/usr/bin:/bin", bin.display()));
    std::env::set_var("HOME", &home);
    std::env::set_var("SHELL", "/bin/sh");
    std::env::set_var("CS_T_CONTROL", &control);
    for name in ["USERPROFILE", "CLAUDE_CONFIG_DIR", "ANTHROPIC_CONFIG_DIR"] {
        std::env::remove_var(name);
    }
    let harness = cs_engine::harness_auth::harness("claude").unwrap();
    let bench = Bench { hub: Hub::new(data.clone(), Arc::new(NoChats)), accounts: Accounts::new(harness, &data), control };

    assert_eq!(bench.claude(None)["canAdd"], true);

    // Add account asked twice at once makes one slot and one sign-in.
    bench.act(json!({"action": "add", "providerId": "claude"})).unwrap();
    assert!(bench.act(json!({"action": "add", "providerId": "claude"})).is_err(), "the second ask is refused");
    let view = bench.wait("the sign-in's page", |v| v["loginStatus"]["phase"] == "awaitingBrowser");
    let work = view["signingIn"]["slotId"].as_str().unwrap().to_string();
    assert_eq!(bench.added_slots(), [work.as_str()]);
    assert!(bench.act(json!({"action": "add", "providerId": "claude"})).is_err(), "nor beside the sign-in");
    assert!(bench.act(json!({"action": "signIn", "providerId": "claude", "slotId": AMBIENT})).is_ok());
    assert_eq!(bench.claude(None)["signingIn"]["slotId"], json!(work), "a second sign-in does not take the first's place");

    // The sign-in ends while a slow probe that began before it is still running:
    // the new account is read after it, kept, and switched to.
    fs::write(bench.control.join("delay"), "1").unwrap();
    bench.hub.refresh(Some("claude"));
    assert_eq!(bench.claude(None)["probing"], true);
    let view = bench.finish("work", "added");
    fs::remove_file(bench.control.join("delay")).unwrap();
    assert_eq!(view["notice"], json!({"kind": "added", "slotId": work}));
    assert_eq!(view["resolvedSlotId"], json!(work));
    assert_eq!(slot(&view, &work)["probedLabel"]["email"], "work@example.test");
    assert_eq!(bench.accounts.pending_new_slot_id(), None);

    // A status that cannot be read back after a sign-in the CLI finished:
    // the account is kept, not switched to, and settled by the next read.
    let side = bench.add(None);
    fs::write(bench.control.join("broken"), "").unwrap();
    let view = bench.finish("side", "signInUnread");
    assert_eq!(view["notice"]["kind"], "signInUnread");
    assert_eq!(view["resolvedSlotId"], json!(work), "an unread account is not switched to");
    assert!(bench.added_slots().contains(&side), "and it is not deleted");
    assert_eq!(bench.accounts.pending_new_slot_id().as_deref(), Some(side.as_str()));
    fs::remove_file(bench.control.join("broken")).unwrap();
    bench.hub.refresh(Some("claude"));
    bench.wait("the next read to settle it", |v| v["probing"] == false && slot(v, &side)["state"] == "signedIn");
    bench.wait("its mark to go", |_| bench.accounts.pending_new_slot_id().is_none());
    assert!(bench.added_slots().contains(&side));

    // Add account from a workspace pinned to another account: the switch it
    // reports is true there too, so the pin goes.
    let space = cs_engine::workspaces::create(&data, Some("Space"), &[], Some(&root.to_string_lossy())).unwrap();
    let space = PathBuf::from(space["workspaceDir"].as_str().unwrap());
    let here = json!(space.to_string_lossy());
    bench.act(json!({"action": "useOnlyHere", "providerId": "claude", "slotId": AMBIENT, "workspaceDir": here})).unwrap();
    assert_eq!(bench.claude(Some(&space))["resolvedSlotId"], AMBIENT);
    let third = bench.add(Some(&space));
    let view = bench.finish("third", "added");
    assert_eq!(view["notice"], json!({"kind": "added", "slotId": third}));
    let there = bench.claude(Some(&space));
    assert_eq!(there["pinnedHere"], false);
    assert_eq!(there["resolvedSlotId"], json!(third));

    // A cancelled Add account leaves no slot and no failure behind.
    let before = bench.added_slots();
    let dropped = bench.add(None);
    bench.act(json!({"action": "cancelSignIn"})).unwrap();
    let view = bench.idle();
    assert_eq!(bench.added_slots(), before);
    assert!(slot(&view, &dropped).is_null());
    assert!(view["notice"].is_null(), "a cancel is not a failure: {}", view["notice"]);
    assert_eq!(view["resolvedSlotId"], json!(third));

    // Signing in as an account already here adds nothing: it is merged, and switched to.
    bench.act(json!({"action": "switch", "providerId": "claude", "slotId": AMBIENT})).unwrap();
    bench.add(None);
    let view = bench.finish("work", "alreadyHere");
    assert_eq!(view["notice"], json!({"kind": "alreadyHere", "slotId": work}));
    assert_eq!(view["resolvedSlotId"], json!(work));
    assert_eq!(bench.added_slots().len(), before.len());

    let _ = fs::remove_dir_all(&root);
}
