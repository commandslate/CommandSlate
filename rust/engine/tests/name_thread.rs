use cs_engine::{
    mcp_server::{
        context::Ctx,
        tools::{self, Answer},
        THREAD_NAMED_FLAG,
    },
    threads,
};
use serde_json::json;
use std::{collections::HashMap, fs};

#[test]
fn naming_is_scoped_to_own_thread_and_preserves_other_data() {
    let root = std::env::temp_dir().join(format!("cs-name-thread-{}", std::process::id()));
    let workspace = root.join("workspaces/demo");
    fs::create_dir_all(&workspace).unwrap();
    let own = threads::create_thread(&workspace, "Before", Some("codex"), &[], false, false, false, &Default::default()).unwrap();
    let other = threads::create_thread(&workspace, "Other", Some("codex"), &[], false, false, false, &Default::default()).unwrap();
    let id = own["id"].as_str().unwrap();
    let dir = workspace.join("threads").join(id);
    let mut env = HashMap::from([
        ("COMMANDSLATE_DATA_DIR".into(), root.to_string_lossy().into_owned()),
        ("COMMANDSLATE_WORKSPACE_ROOT_DIR".into(), workspace.to_string_lossy().into_owned()),
        ("COMMANDSLATE_WORKSPACE_DIR".into(), dir.to_string_lossy().into_owned()),
        ("WORKSPACE_PANE_ID".into(), "chat".into()),
        ("WORKSPACE_ROLE".into(), "director".into()),
    ]);
    let ctx = Ctx::new(env.clone(), root.to_string_lossy().into_owned());
    assert!(tools::listed(&ctx, "name_thread"));
    let args = json!({"title": "  CommandSlate workspace overview  ", "threadId": other["id"]});
    let answer = tools::dispatch(&ctx, Some("name_thread"), args.as_object().unwrap());
    let Answer::Text(text) = answer else { panic!("expected text") };
    let result: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(result["renamed"], true);
    assert_eq!(result["title"], "CommandSlate workspace overview");
    assert!(dir.join("panes/chat").join(THREAD_NAMED_FLAG).exists());
    let after = threads::read_threads(&workspace).unwrap();
    let mut expected = own.clone();
    expected["title"] = "CommandSlate workspace overview".into();
    assert_eq!(after.iter().find(|r| r["id"] == own["id"]), Some(&expected));
    assert_eq!(after.iter().find(|r| r["id"] == other["id"]), Some(&other));
    for args in [json!({"title": " "}), json!({}), json!({"title": 42})] {
        tools::dispatch(&ctx, Some("name_thread"), args.as_object().unwrap());
        assert_eq!(threads::read_threads(&workspace).unwrap(), after);
    }
    env.insert("WORKSPACE_ROLE".into(), "worker".into());
    let worker = Ctx::new(env, root.to_string_lossy().into_owned());
    assert!(!tools::listed(&worker, "name_thread"));
    tools::dispatch(&worker, Some("name_thread"), json!({"title": "Forbidden"}).as_object().unwrap());
    assert_eq!(threads::read_threads(&workspace).unwrap(), after);
    fs::remove_dir_all(root).unwrap();
}
