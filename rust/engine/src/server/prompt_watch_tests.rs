// A paired computer's app watching this computer's confirm cards
// (watchOperatorPrompts): it sees the card beside the window here, either may
// answer, and the card closes in both.

use super::*;
use crate::async_client::{AsyncClient, Event};
use tokio::sync::mpsc::UnboundedReceiver;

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
    let root = std::env::temp_dir().join(format!("cs-engine-prompts-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    Bench { engine, root }
}

impl Bench {
    async fn client(&self) -> (AsyncClient, UnboundedReceiver<Event>) {
        AsyncClient::connect(&self.engine.config.data_root).await.expect("the engine answers")
    }

    /// As hostOutsideAgents records the window here, without starting the endpoint.
    fn host(&self, cid: u64) {
        if let Some(conn) = self.engine.state.locked().conns.get_mut(&cid) {
            conn.hosts_outside = true;
        }
    }

    fn last_conn(&self) -> u64 {
        *self.engine.state.locked().conns.keys().max().unwrap()
    }

    fn ask_confirm(&self) -> tokio::task::JoinHandle<Result<(), &'static str>> {
        let engine = self.engine.clone();
        tokio::spawn(async move { engine.confirm_why("land", "Thread", "Land main", &["repo".into()]).await })
    }
}

async fn notice(events: &mut UnboundedReceiver<Event>, kind: &str) -> Map<String, Value> {
    loop {
        let event = tokio::time::timeout(Duration::from_secs(5), events.recv()).await.expect("a notice in time").expect("still open");
        if let Event::Notice(m) = event {
            if m.get("type").and_then(Value::as_str) == Some(kind) {
                return m;
            }
        }
    }
}

#[tokio::test]
async fn a_watching_app_sees_the_card_answers_it_and_it_closes_here_too() {
    let b = bench("both").await;
    let (_here, mut here_events) = b.client().await;
    b.host(b.last_conn());
    let (paired, mut paired_events) = b.client().await;
    assert!(paired.request_any("watchOperatorPrompts", json!({})).await.is_some());

    let asked = b.ask_confirm();
    let shown_here = notice(&mut here_events, "operatorConfirm").await;
    let shown_there = notice(&mut paired_events, "operatorConfirm").await;
    assert_eq!(shown_here["requestId"], shown_there["requestId"]);
    assert_eq!(shown_here.get("watched"), Some(&Value::Bool(true)), "the window here hears it is watched");
    assert_eq!(shown_there.get("watched"), None);

    let id = shown_there["requestId"].clone();
    assert!(paired.request_any("answerOperatorConfirm", json!({"requestId": id, "approve": true})).await.is_some());
    assert_eq!(asked.await.unwrap(), Ok(()));
    assert_eq!(notice(&mut here_events, "operatorConfirmClosed").await["requestId"], id);
    assert_eq!(notice(&mut paired_events, "operatorConfirmClosed").await["requestId"], id);
}

#[tokio::test]
async fn a_watching_app_alone_is_asked_and_a_card_left_open_goes_with_it() {
    let b = bench("alone").await;
    let (paired, mut paired_events) = b.client().await;
    assert!(paired.request_any("watchOperatorPrompts", json!({})).await.is_some());

    let asked = b.ask_confirm();
    notice(&mut paired_events, "operatorConfirm").await;
    drop(paired);
    drop(paired_events);
    assert_eq!(asked.await.unwrap(), Err(super::outside_endpoint::WINDOW_WENT));
}

#[tokio::test]
async fn with_no_app_at_all_a_confirm_is_a_no_at_once() {
    let b = bench("none").await;
    assert_eq!(b.ask_confirm().await.unwrap(), Err(super::outside_endpoint::NO_WINDOW));
}
