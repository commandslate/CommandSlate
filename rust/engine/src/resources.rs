//! What the engine, its sessions and the client that asks cost the machine:
//! one read of the process table
//! turned into groups, each a tree of processes with its memory and its
//! share of the whole machine's CPU since the read before.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use serde_json::{json, Value};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

/// What a session's process tree is, in the engine's own facts; the client
/// words it.
pub struct Owner {
    pub title: String,
    /// `terminal` for a PTY, `agent` for a headless chat.
    pub kind: &'static str,
    pub thread_id: Option<String>,
}

struct Row {
    ppid: Option<u32>,
    name: String,
    cpu_millis: u64,
    memory: u64,
    started: u64,
}

/// Holds the read before, since CPU is a difference between two.
pub struct Sampler {
    /// None where the platform's process table cannot be opened.
    system: Option<System>,
    last: HashMap<u32, (u64, u64)>,
    last_at: Option<Instant>,
}

impl Default for Sampler {
    fn default() -> Self {
        Self { system: System::new().ok(), last: HashMap::new(), last_at: None }
    }
}

impl Sampler {
    /// The `resources` reply. `measuring` until a second read gives CPU a
    /// baseline. Every pid sits in exactly one group.
    pub fn read(&mut self, client: Option<u32>, owners: &HashMap<u32, Owner>) -> Value {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        let Some(system) = self.system.as_mut() else {
            return json!({ "type": "resources", "cores": cores, "measuring": false, "groups": [] });
        };
        // Without tasks: on Linux sysinfo otherwise lists each thread as a
        // child of its process carrying the whole process's memory and CPU.
        let kind = ProcessRefreshKind::nothing().with_cpu().with_memory().without_tasks();
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        let rows = rows_of(system);
        let at = Instant::now();
        let wall_millis = self.last_at.map(|t| at.duration_since(t).as_millis() as f64);
        let groups = build(&rows, std::process::id(), client, owners, |pid, row| {
            // A pid whose start time moved is a new process; it starts from zero.
            let (Some(wall), Some((started, before))) = (wall_millis, self.last.get(&pid)) else {
                return 0.0;
            };
            if *started != row.started || row.cpu_millis <= *before || wall <= 0.0 {
                return 0.0;
            }
            (row.cpu_millis - before) as f64 * 100.0 / (wall * cores as f64)
        });
        let listed: HashSet<u32> = groups.iter().flat_map(|g| g.processes.iter().map(|p| p.pid)).collect();
        self.last = listed.iter().filter_map(|p| rows.get(p).map(|r| (*p, (r.started, r.cpu_millis)))).collect();
        let measuring = self.last_at.is_none();
        self.last_at = Some(at);
        json!({
            "type": "resources",
            "cores": cores,
            "measuring": measuring,
            "groups": groups.iter().map(Group::to_json).collect::<Vec<_>>(),
        })
    }

    /// The memory of each tree under [roots], the engine's own process and
    /// the machine's, read once now for the agents' run listing
    /// (runlife1). Read-only and on demand: no CPU, so the next
    /// [Sampler::read]'s baseline is untouched. None where the process table
    /// cannot be opened.
    pub fn memory(&mut self, roots: &[u32]) -> Option<Memory> {
        let system = self.system.as_mut()?;
        system.refresh_memory();
        let kind = ProcessRefreshKind::nothing().with_memory().without_tasks();
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        let rows = rows_of(system);
        let trees = roots.iter().map(|root| (*root, tree_under(&[*root], &rows).iter().map(|p| rows[p].memory).sum())).collect();
        Some(Memory {
            trees,
            engine: rows.get(&std::process::id()).map_or(0, |r| r.memory),
            total: system.total_memory(),
            available: system.available_memory(),
        })
    }
}

/// Bytes, as [Sampler::memory] read them.
pub struct Memory {
    /// Each root's whole process tree.
    pub trees: HashMap<u32, u64>,
    /// The engine's own process, not its children.
    pub engine: u64,
    pub total: u64,
    pub available: u64,
}

/// [system]'s processes as rows, as last refreshed.
fn rows_of(system: &System) -> HashMap<u32, Row> {
    processes_only(system.processes().iter().map(|(pid, p)| {
        let row = Row {
            ppid: p.parent().map(Pid::as_u32),
            name: p.name().to_string_lossy().into_owned(),
            cpu_millis: p.accumulated_cpu_time(),
            memory: p.memory(),
            started: p.start_time(),
        };
        (pid.as_u32(), row, p.thread_kind().is_some())
    }))
}

/// The rows that are processes, keyed by pid. A thread (`true`, only ever on
/// Linux) is left out: it reports its whole process's memory and CPU, so
/// walking it as a child would count the process once per thread.
fn processes_only(entries: impl IntoIterator<Item = (u32, Row, bool)>) -> HashMap<u32, Row> {
    entries.into_iter().filter(|(_, _, thread)| !thread).map(|(pid, row, _)| (pid, row)).collect()
}

struct Usage {
    pid: u32,
    name: String,
    cpu: f64,
    memory: u64,
    depth: usize,
}

struct Group<'a> {
    id: String,
    /// `app`, `owned`, `helper` or `engine`.
    kind: &'static str,
    title: String,
    owner: Option<&'a Owner>,
    processes: Vec<Usage>,
}

impl Group<'_> {
    fn to_json(&self) -> Value {
        let mut out = json!({
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "processes": self.processes.iter().map(|p| json!({
                "pid": p.pid,
                "name": p.name,
                "cpuPercent": p.cpu,
                "memoryBytes": p.memory,
                "depth": p.depth,
            })).collect::<Vec<_>>(),
        });
        if let Some(owner) = self.owner {
            out["ownerKind"] = owner.kind.into();
            if let Some(thread) = &owner.thread_id {
                out["threadId"] = thread.as_str().into();
            }
        }
        out
    }
}

/// Every pid under [roots], roots included. A child that started before its
/// "parent" is skipped: Windows reuses dead pids.
fn tree_under(roots: &[u32], rows: &HashMap<u32, Row>) -> HashSet<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, row) in rows {
        let Some(parent) = row.ppid.filter(|p| p != pid).and_then(|p| rows.get(&p).map(|r| (p, r))) else {
            continue;
        };
        if row.started != 0 && parent.1.started != 0 && row.started < parent.1.started {
            continue;
        }
        children.entry(parent.0).or_default().push(*pid);
    }
    let mut out = HashSet::new();
    let mut queue: Vec<u32> = roots.iter().copied().filter(|r| rows.contains_key(r)).collect();
    while let Some(next) = queue.pop() {
        if out.insert(next) {
            queue.extend(children.get(&next).into_iter().flatten());
        }
    }
    out
}

/// A helper's group key: its executable, lowercased, without `.exe`.
fn helper_key(exe: &str) -> String {
    let lower = exe.to_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// The sessions' trees first, so an agent is its
/// session's however deep it sits, then the client and its helpers by
/// executable, then whatever the engine holds that no session claimed.
fn build<'a>(
    rows: &HashMap<u32, Row>,
    engine: u32,
    client: Option<u32>,
    owners: &'a HashMap<u32, Owner>,
    cpu_of: impl Fn(u32, &Row) -> f64,
) -> Vec<Group<'a>> {
    let roots: Vec<u32> = client.into_iter().chain([engine]).collect();
    let ours = tree_under(&roots, rows);
    let is_root = |p: u32| roots.contains(&p);
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for pid in &ours {
        if let Some(parent) = rows[pid].ppid.filter(|p| ours.contains(p) && !is_root(*pid)) {
            children.entry(parent).or_default().push(*pid);
        }
    }
    for list in children.values_mut() {
        list.sort_unstable();
    }

    let mut claimed: HashSet<u32> = HashSet::new();
    let walk = |root: u32, stop_at: &HashSet<u32>, claimed: &mut HashSet<u32>| {
        let mut out = Vec::new();
        let mut stack = vec![(root, 0usize)];
        while let Some((pid, depth)) = stack.pop() {
            if !claimed.insert(pid) {
                continue;
            }
            let row = &rows[&pid];
            out.push(Usage { pid, name: row.name.clone(), cpu: cpu_of(pid, row), memory: row.memory, depth });
            // Reversed, so the lowest pid is walked first.
            for child in children.get(&pid).into_iter().flatten().rev() {
                if !stop_at.contains(child) {
                    stack.push((*child, depth + 1));
                }
            }
        }
        out
    };

    let mut groups = Vec::new();
    let mut owned_roots: Vec<u32> = owners.keys().copied().filter(|p| ours.contains(p) && !is_root(*p)).collect();
    owned_roots.sort_unstable();
    let owned_set: HashSet<u32> = owned_roots.iter().copied().collect();
    for pid in &owned_roots {
        if claimed.contains(pid) {
            continue;
        }
        let mut stop_at = owned_set.clone();
        stop_at.remove(pid);
        let owner = &owners[pid];
        groups.push(Group {
            id: format!("owned:{pid}"),
            kind: "owned",
            title: owner.title.clone(),
            owner: Some(owner),
            processes: walk(*pid, &stop_at, &mut claimed),
        });
    }

    let none = HashSet::new();
    if let Some((app, row)) = client.and_then(|p| rows.get(&p).map(|r| (p, r))) {
        claimed.insert(app);
        groups.push(Group {
            id: "app".into(),
            kind: "app",
            title: row.name.clone(),
            owner: None,
            processes: vec![Usage { pid: app, name: row.name.clone(), cpu: cpu_of(app, row), memory: row.memory, depth: 0 }],
        });
        let mut helpers: indexmap::IndexMap<String, Vec<Usage>> = indexmap::IndexMap::new();
        for child in children.get(&app).into_iter().flatten() {
            if !claimed.contains(child) {
                let key = helper_key(&rows[child].name);
                helpers.entry(key).or_default().extend(walk(*child, &none, &mut claimed));
            }
        }
        for (key, processes) in helpers {
            if !processes.is_empty() {
                let title = processes[0].name.clone();
                groups.push(Group { id: format!("helper:{key}"), kind: "helper", title, owner: None, processes });
            }
        }
    }

    if rows.contains_key(&engine) && !claimed.contains(&engine) {
        let processes = walk(engine, &none, &mut claimed);
        groups.push(Group { id: "engine".into(), kind: "engine", title: rows[&engine].name.clone(), owner: None, processes });
    }
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(ppid: u32, name: &str, memory: u64) -> Row {
        Row { ppid: Some(ppid), name: name.into(), cpu_millis: 0, memory, started: 0 }
    }

    #[test]
    fn every_pid_sits_in_one_group() {
        // 10 the client with a helper; 20 the engine with a shell session
        // that runs an agent session's CLI beneath it, and a stray child.
        let rows: HashMap<u32, Row> = [
            (1, row(0, "launchd", 1)),
            (10, row(1, "Electron", 100)),
            (11, row(10, "Electron Helper", 50)),
            (20, row(1, "cs-engine", 20)),
            (21, row(20, "zsh", 5)),
            (22, row(21, "node", 7)),
            (23, row(22, "claude", 300)),
            (24, row(20, "git", 2)),
            (99, row(1, "other", 9)),
        ]
        .into_iter()
        .collect();
        let owner = |title: &str, kind| Owner { title: title.into(), kind, thread_id: Some("t-1".into()) };
        let owners: HashMap<u32, Owner> = [(21, owner("Terminal", "terminal")), (23, owner("Chat", "agent"))].into_iter().collect();
        let groups = build(&rows, 20, Some(10), &owners, |_, _| 0.0);
        let shape: Vec<(&str, Vec<u32>)> = groups.iter().map(|g| (g.id.as_str(), g.processes.iter().map(|p| p.pid).collect())).collect();
        assert_eq!(
            shape,
            [("owned:21", vec![21, 22]), ("owned:23", vec![23]), ("app", vec![10]), ("helper:electron helper", vec![11]), ("engine", vec![20, 24]),]
        );
        assert_eq!(groups[0].processes[1].depth, 1);
    }

    #[test]
    fn threads_add_no_memory_or_cpu() {
        // As sysinfo lists them on Linux: each thread a child of its process,
        // carrying the whole process's memory and CPU time.
        let busy = |ppid, name: &str, memory, cpu_millis| Row { cpu_millis, ..row(ppid, name, memory) };
        let entries = [
            (1, busy(0, "init", 1, 0), false),
            (20, busy(1, "cs-engine", 800, 1000), false),
            (201, busy(20, "cs-engine", 800, 1000), true),
            (202, busy(20, "tokio-rt", 800, 1000), true),
            (21, busy(20, "zsh", 5, 10), false),
            (211, busy(21, "zsh", 5, 10), true),
        ];
        let rows = processes_only(entries);
        let owners = HashMap::new();
        let groups = build(&rows, 20, None, &owners, |_, r| r.cpu_millis as f64);
        let listed: Vec<u32> = groups.iter().flat_map(|g| g.processes.iter().map(|p| p.pid)).collect();
        assert_eq!(listed, [20, 21]);
        let memory: u64 = groups.iter().flat_map(|g| &g.processes).map(|p| p.memory).sum();
        let cpu: f64 = groups.iter().flat_map(|g| &g.processes).map(|p| p.cpu).sum();
        assert_eq!(memory, 805);
        assert_eq!(cpu, 1010.0);
    }
}
