// A confirm card (a thread's push, pull request or merge) on a computer with
// no window of its own open: a paired app that said `answersConfirms` (cfm2)
// is shown it, its answer is the one taken, and with no such app it is a no.

use super::*;
use crate::async_client::{AsyncClient, Event};

struct Bench {
    engine: Arc<Engine>,
    root: PathBuf,
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

async fn bench(name: &str) -> Bench {
    let root = std::env::temp_dir().join(format!("cs-engine-cfm-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    Bench { engine, root }
}

/// The next notice of [kind] on [events], within five seconds.
async fn notice(events: &mut tokio::sync::mpsc::UnboundedReceiver<Event>, kind: &str) -> Map<String, Value> {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match events.recv().await {
                Some(Event::Notice(m)) if m.get("type").and_then(Value::as_str) == Some(kind) => return m,
                Some(Event::Closed) | None => panic!("closed before {kind}"),
                Some(_) => {}
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {kind}"))
}

#[tokio::test]
async fn a_paired_app_that_answers_confirms_is_shown_the_card_and_its_yes_counts() {
    let b = bench("yes").await;
    let (paired, mut events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    paired.request_any("watchThreads", json!({"answersBrowser": true, "answersConfirms": true})).await.expect("ok");

    let engine = b.engine.clone();
    let asked = tokio::spawn(async move { engine.confirm_why("request", "Fix login", "Open a pull request", &["app: fix/login".into()]).await });
    let card = notice(&mut events, "operatorConfirm").await;
    assert_eq!(card.get("by").and_then(Value::as_str), Some("Fix login"));
    let id = card.get("requestId").and_then(Value::as_str).unwrap().to_string();

    paired.request_any("answerOperatorConfirm", json!({"requestId": id, "approve": true})).await.expect("ok");
    assert_eq!(asked.await.unwrap(), Ok(()));
    let closed = notice(&mut events, "operatorConfirmClosed").await;
    assert_eq!(closed.get("requestId").and_then(Value::as_str), Some(id.as_str()));
}

#[tokio::test]
async fn a_card_already_waiting_shows_on_an_app_that_comes_to_answer_it() {
    let b = bench("late").await;
    let (early, _early_events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    early.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    let engine = b.engine.clone();
    let asked = tokio::spawn(async move { engine.confirm_why("land", "Fix login", "Merge into main", &[]).await });
    for _ in 0..100 {
        if b.engine.waiting_confirm().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let (late, mut events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    late.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    let card = notice(&mut events, "operatorConfirm").await;
    let id = card.get("requestId").and_then(Value::as_str).unwrap().to_string();
    late.request_any("answerOperatorConfirm", json!({"requestId": id, "approve": false})).await.expect("ok");
    assert_eq!(asked.await.unwrap(), Err(outside_endpoint::SAID_NO));
}

#[tokio::test]
async fn with_no_app_to_show_it_the_card_is_a_no() {
    let b = bench("none").await;
    // Watching threads without answering confirms shows no card.
    let (watcher, _events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    watcher.request_any("watchThreads", json!({"answersBrowser": true})).await.expect("ok");
    assert_eq!(b.engine.confirm_why("request", "Fix login", "Open a pull request", &[]).await, Err(outside_endpoint::NO_WINDOW));
}
