//! The client's showcase plugins (`client/src/renderer/plugins/_components/Showcase.specs.ts`),
//! exported as plugin_save arguments to `Showcase.fixtures.json`, run through the
//! engine's plugin guard: each composed example must pass here as it passes the
//! client's strict deck validation (`Showcase.dom.test.ts` keeps the two in step).

use serde_json::{Map, Value};

use super::plugin_guard::check_plugin;

fn fixtures() -> Vec<Map<String, Value>> {
    let raw: Value = serde_json::from_str(include_str!("../../../../client/src/renderer/plugins/_components/Showcase.fixtures.json")).unwrap();
    raw.as_array().unwrap().iter().map(|p| p.as_object().unwrap().clone()).collect()
}

#[test]
fn every_showcase_plugin_passes_the_guard() {
    let plugins = fixtures();
    assert!(plugins.len() >= 12, "only {} showcase plugins", plugins.len());
    for plugin in plugins {
        let id = plugin["id"].as_str().unwrap_or_default().to_string();
        assert_eq!(check_plugin(&plugin), Vec::<String>::new(), "{id}");
    }
}

#[test]
fn the_guard_still_refuses_a_broken_showcase_plugin() {
    let mut plugin = fixtures().remove(0);
    let components = plugin.get_mut("components").unwrap().as_array_mut().unwrap();
    components[0].as_object_mut().unwrap().insert("colour".into(), Value::from("red"));
    assert!(!check_plugin(&plugin).is_empty());
}
