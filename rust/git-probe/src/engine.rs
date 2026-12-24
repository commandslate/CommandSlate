//! The work behind the bridged functions in `api::probe`, kept out of the
//! `api` module so callers only ever see the public surface.

use anyhow::{anyhow, Context, Result};
use gix::bstr::{BStr, BString, ByteSlice};
use gix::diff::blob::pipeline::Mode as PipelineMode;
use gix::diff::blob::platform::prepare_diff::Operation;
use gix::diff::blob::platform::resource::Data;
use gix::diff::blob::{Diff, InternedInput, ResourceKind};
use gix::objs::tree::EntryKind;
use gix::status::index_worktree::Item as WorktreeItem;
use gix::status::plumbing::index_as_worktree::{Change, Conflict, EntryStatus};
use gix::status::tree_index::TrackRenames;
use gix::status::{Item, Submodule, UntrackedFiles};
use gix::ObjectId;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use crate::api::probe::{NumstatTotals, Untracked};

pub(crate) fn open(dir: &str) -> Result<Option<gix::Repository>> {
    let path = Path::new(dir);
    if !path.is_dir() {
        return Ok(None);
    }
    match gix::discover(path) {
        Ok(repo) => {
            if repo.workdir().is_none() {
                return Ok(None);
            }
            Ok(Some(repo))
        }
        Err(_) => Ok(None),
    }
}

pub(crate) fn peel_commit(repo: &gix::Repository, spec: &str) -> Result<ObjectId> {
    Ok(repo.rev_parse_single(format!("{spec}^{{commit}}").as_str()).with_context(|| format!("cannot resolve {spec}"))?.detach())
}

// ---------------------------------------------------------------- status --

pub(crate) struct Record {
    pub(crate) x: char,
    pub(crate) y: char,
    pub(crate) path: String,
    pub(crate) orig: Option<String>,
}

pub(crate) fn path_string(p: &BStr) -> String {
    p.to_str_lossy().into_owned()
}

/// Whether the index's cache-tree says the index is exactly [tree] - git's own
/// shortcut for "nothing staged against it", which spares reading the whole
/// tree. A missing or invalidated cache-tree proves nothing.
pub(crate) fn index_is_tree(index: &gix::index::State, tree: Option<ObjectId>) -> bool {
    match (index.tree(), tree) {
        (Some(cached), Some(tree)) => cached.num_entries.is_some() && cached.id == tree,
        _ => false,
    }
}

/// One `git status` pass: the HEAD-to-index changes (skipped when the
/// cache-tree already proves there are none) and the index-to-worktree
/// changes, run side by side. Then, like `git status`, the stat information
/// it had to refresh is written back to the index - see [write_back_stats].
pub(crate) fn run_status(
    repo: &gix::Repository,
    head_tree: Option<ObjectId>,
    untracked: UntrackedFiles,
    renames: TrackRenames,
    submodules: Submodule,
) -> Result<Vec<Item>> {
    let index = repo.index_or_empty()?;
    let tree = head_tree.filter(|tree| !index_is_tree(&index, Some(*tree)));

    let dirwalk = repo.dirwalk_options()?;
    let options = gix::status::index_worktree::Options {
        sorting: None,
        dirwalk_options: match untracked {
            UntrackedFiles::None => None,
            UntrackedFiles::Collapsed => Some(dirwalk.emit_untracked(gix::dir::walk::EmissionMode::CollapseDirectory)),
            UntrackedFiles::Files => Some(dirwalk.emit_untracked(gix::dir::walk::EmissionMode::Matching)),
        },
        rewrites: None,
        thread_limit: None,
    };
    let submodule = gix::status::index_worktree::BuiltinSubmoduleStatus::new(repo.clone().into_sync(), submodules)?;

    let interrupt = AtomicBool::new(false);
    let mut collect = Collect::default();
    let tree_items = std::thread::scope(|scope| -> Result<Vec<Item>> {
        let tree_half = tree.map(|tree| {
            let repo = repo.clone().into_sync();
            let index = &index;
            scope.spawn(move || -> Result<Vec<Item>> {
                let repo = repo.to_thread_local();
                let mut items = Vec::new();
                repo.tree_index_status(&tree, index, None, renames, |change, _, _| {
                    items.push(Item::TreeIndex(change.into_owned()));
                    Ok(std::ops::ControlFlow::Continue(()))
                })?;
                Ok(items)
            })
        });
        repo.index_worktree_status(
            &index,
            Vec::<BString>::new(),
            &mut collect,
            gix::status::plumbing::index_as_worktree::traits::FastEq,
            submodule,
            &mut gix::progress::Discard,
            &interrupt,
            options,
        )?;
        match tree_half {
            Some(handle) => handle.join().map_err(|_| anyhow!("tree-index status panicked"))?,
            None => Ok(Vec::new()),
        }
    })?;

    // A failed write-back costs speed on the next pass, never correctness.
    let _ = write_back_stats(&index, &collect.stats);

    let mut items = tree_items;
    items.extend(collect.items);
    Ok(items)
}

pub(crate) enum StatUpdate {
    New(gix::index::entry::Stat),
    SizeToZero,
}

#[derive(Default)]
pub(crate) struct Collect {
    items: Vec<Item>,
    stats: Vec<(usize, StatUpdate)>,
}

impl<'index> gix::status::plumbing::index_as_worktree_with_renames::VisitEntry<'index> for Collect {
    type ContentChange = ();
    type SubmoduleStatus = gix::submodule::Status;

    fn visit_entry(
        &mut self,
        entry: gix::status::plumbing::index_as_worktree_with_renames::Entry<'index, Self::ContentChange, Self::SubmoduleStatus>,
    ) {
        let item: WorktreeItem = entry.into();
        match &item {
            WorktreeItem::Modification { status: EntryStatus::NeedsUpdate(stat), entry_index, .. } => {
                self.stats.push((*entry_index, StatUpdate::New(*stat)));
                return;
            }
            WorktreeItem::Modification {
                status: EntryStatus::Change(Change::Modification { set_entry_stat_size_zero: true, .. }),
                entry_index,
                ..
            } => self.stats.push((*entry_index, StatUpdate::SizeToZero)),
            _ => {}
        }
        self.items.push(Item::IndexWorktree(item));
    }
}

/// Writes the stat information a status pass refreshed back to the index, the
/// way `git status` does, so the next pass does not hash the same unchanged
/// files again.
///
/// Git's own order, and for the same reason: take `index.lock` without
/// waiting (someone else holds it - skip, it is only an optimisation), then
/// check the index on disk is still byte-for-byte the one this pass read (its
/// trailing checksum) - if anything wrote it in between, writing ours would
/// undo their change. Only then write, through the lock.
///
/// gix writes back only the cache-tree and sparse extensions, so an index
/// carrying anything else (split index, untracked cache, fsmonitor,
/// resolve-undo) or using version 4 is left alone rather than stripped.
pub(crate) fn write_back_stats(index: &gix::worktree::Index, stats: &[(usize, StatUpdate)]) -> Result<bool> {
    if stats.is_empty() {
        return Ok(false);
    }
    let Some(read_checksum) = index.checksum() else {
        return Ok(false); // index.skipHash: nothing to verify against
    };
    if index.version() == gix::index::Version::V4
        || index.link().is_some()
        || index.untracked().is_some()
        || index.fs_monitor().is_some()
        || index.resolve_undo().is_some()
    {
        return Ok(false);
    }
    let path = index.path().to_owned();
    if !path.is_file() {
        return Ok(false);
    }
    let Ok(lock) = gix::lock::File::acquire_to_update_resource(&path, gix::lock::acquire::Fail::Immediately, None, Default::default()) else {
        return Ok(false);
    };

    let on_disk = {
        use std::io::{Read, Seek, SeekFrom};
        let len = read_checksum.as_bytes().len();
        let mut file = std::fs::File::open(&path)?;
        file.seek(SeekFrom::End(-(len as i64)))?;
        let mut tail = vec![0u8; len];
        file.read_exact(&mut tail)?;
        tail
    };
    if on_disk != read_checksum.as_bytes() {
        return Ok(false); // dropping the lock rolls it back
    }

    // A file changed in the last couple of seconds is left for a later pass:
    // recording its stat now would make it look settled while it may still
    // be being written.
    let recent = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs().saturating_sub(2) as u32).unwrap_or(0);

    let mut updated: gix::index::File = (***index).clone();
    let entries = updated.entries_mut();
    let mut changed = false;
    for (entry_index, update) in stats {
        let Some(entry) = entries.get_mut(*entry_index) else {
            continue;
        };
        match update {
            StatUpdate::New(stat) if stat.mtime.secs < recent => {
                entry.stat = *stat;
                changed = true;
            }
            StatUpdate::New(_) => {}
            StatUpdate::SizeToZero => {
                entry.stat.size = 0;
                changed = true;
            }
        }
    }
    if !changed {
        return Ok(false);
    }

    let mut out = std::io::BufWriter::new(lock);
    updated.write_to(&mut out, gix::index::write::Options { extensions: Default::default(), skip_hash: false })?;
    let lock = out.into_inner().map_err(|e| anyhow!("{e}"))?;
    lock.commit().map_err(|e| anyhow!("{e:?}"))?;
    Ok(true)
}

pub(crate) fn head_tree(repo: &gix::Repository) -> Option<ObjectId> {
    repo.head_commit().ok()?.tree_id().ok().map(|id| id.detach())
}

/// `status.showUntrackedFiles`, read the way git reads it: `no` (or a false
/// boolean) hides them, `all` lists every file, anything else is `normal`.
pub(crate) fn configured_untracked(repo: &gix::Repository) -> UntrackedFiles {
    let config = repo.config_snapshot();
    match config.string("status.showUntrackedFiles").map(|v| v.to_string().to_ascii_lowercase()).as_deref() {
        Some("no" | "false" | "off" | "0") => UntrackedFiles::None,
        Some("all") => UntrackedFiles::Files,
        _ => UntrackedFiles::Collapsed,
    }
}

pub(crate) fn status_records(repo: &gix::Repository, untracked: Untracked) -> Result<Vec<Record>> {
    status_records_with(
        repo,
        match untracked {
            Untracked::All => UntrackedFiles::Files,
            Untracked::Normal => UntrackedFiles::Collapsed,
            Untracked::AsConfigured => configured_untracked(repo),
        },
    )
}

pub(crate) fn status_records_with(repo: &gix::Repository, untracked: UntrackedFiles) -> Result<Vec<Record>> {
    let items = run_status(
        repo,
        Some(head_tree(repo).unwrap_or_else(|| ObjectId::empty_tree(repo.object_hash()))),
        untracked,
        TrackRenames::AsConfigured,
        Submodule::AsConfigured { check_dirty: true },
    )?;

    // Tracked changes keyed by path: (X, Y, orig).
    let mut tracked: BTreeMap<BString, (char, char, Option<BString>)> = BTreeMap::new();
    let mut untracked: Vec<BString> = Vec::new();

    for item in items {
        match item {
            Item::TreeIndex(change) => {
                use gix::diff::index::ChangeRef;
                match change {
                    ChangeRef::Addition { location, .. } => {
                        tracked.entry(location.into_owned()).or_insert((' ', ' ', None)).0 = 'A';
                    }
                    ChangeRef::Deletion { location, .. } => {
                        tracked.entry(location.into_owned()).or_insert((' ', ' ', None)).0 = 'D';
                    }
                    ChangeRef::Modification { location, previous_entry_mode, entry_mode, .. } => {
                        let code = if type_changed(previous_entry_mode, entry_mode) { 'T' } else { 'M' };
                        tracked.entry(location.into_owned()).or_insert((' ', ' ', None)).0 = code;
                    }
                    ChangeRef::Rewrite { source_location, location, copy, .. } => {
                        let e = tracked.entry(location.into_owned()).or_insert((' ', ' ', None));
                        e.0 = if copy { 'C' } else { 'R' };
                        e.2 = Some(source_location.into_owned());
                    }
                }
            }
            Item::IndexWorktree(item) => match item {
                WorktreeItem::Modification { rela_path, status, .. } => {
                    let (x, y) = match status {
                        EntryStatus::Conflict { summary, .. } => match summary {
                            Conflict::BothDeleted => ('D', 'D'),
                            Conflict::AddedByUs => ('A', 'U'),
                            Conflict::DeletedByThem => ('U', 'D'),
                            Conflict::AddedByThem => ('U', 'A'),
                            Conflict::DeletedByUs => ('D', 'U'),
                            Conflict::BothAdded => ('A', 'A'),
                            Conflict::BothModified => ('U', 'U'),
                        },
                        EntryStatus::Change(change) => {
                            let y = match change {
                                Change::Removed => 'D',
                                Change::Type { .. } => 'T',
                                Change::Modification { .. } | Change::SubmoduleModification(_) => 'M',
                            };
                            let e = tracked.entry(rela_path).or_insert((' ', ' ', None));
                            e.1 = y;
                            continue;
                        }
                        EntryStatus::IntentToAdd => {
                            let e = tracked.entry(rela_path).or_insert((' ', ' ', None));
                            e.1 = 'A';
                            continue;
                        }
                        EntryStatus::NeedsUpdate(_) => continue,
                    };
                    let e = tracked.entry(rela_path).or_insert((' ', ' ', None));
                    e.0 = x;
                    e.1 = y;
                    e.2 = None;
                }
                WorktreeItem::DirectoryContents { entry, .. } => {
                    if entry.status != gix::dir::entry::Status::Untracked {
                        continue;
                    }
                    let mut p = entry.rela_path;
                    if entry.disk_kind == Some(gix::dir::entry::Kind::Directory) && !dir_has_untracked(repo, p.as_ref())? {
                        continue;
                    }
                    if matches!(entry.disk_kind, Some(gix::dir::entry::Kind::Directory) | Some(gix::dir::entry::Kind::Repository)) {
                        p.push(b'/');
                    }
                    untracked.push(p);
                }
                WorktreeItem::Rewrite { .. } => {}
            },
        }
    }

    // A conflicted path is reported once, with its unmerged code; the
    // tree-index side of it is not a separate change.
    let mut out = Vec::with_capacity(tracked.len() + untracked.len());
    for (path, (x, y, orig)) in tracked {
        if x == ' ' && y == ' ' {
            continue;
        }
        out.push(Record { x, y, path: path_string(path.as_ref()), orig: orig.map(|o| path_string(o.as_ref())) });
    }
    untracked.sort();
    for p in untracked {
        out.push(Record { x: '?', y: '?', path: path_string(p.as_ref()), orig: None });
    }
    Ok(out)
}

/// Whether the collapsed untracked directory `rela_path` holds anything git
/// would list. gix collapses a directory of only ignored entries and empty
/// directories into one untracked entry, which git treats as clean, so the
/// directory is walked again file by file, stopping at the first hit.
fn dir_has_untracked(repo: &gix::Repository, rela_path: &BStr) -> Result<bool> {
    struct FirstUntracked(bool);
    impl gix::dir::walk::Delegate for FirstUntracked {
        fn emit(&mut self, entry: gix::dir::EntryRef<'_>, _collapsed_directory_status: Option<gix::dir::entry::Status>) -> gix::dir::walk::Action {
            if entry.status == gix::dir::entry::Status::Untracked && entry.property != Some(gix::dir::entry::Property::EmptyDirectory) {
                self.0 = true;
                return std::ops::ControlFlow::Break(());
            }
            std::ops::ControlFlow::Continue(())
        }
    }

    let index = repo.index_or_empty()?;
    let options = repo.dirwalk_options()?.emit_untracked(gix::dir::walk::EmissionMode::Matching);
    let mut found = FirstUntracked(false);
    let mut spec = BString::from(":(literal)");
    spec.extend_from_slice(rela_path);
    repo.dirwalk(&index, [spec], &AtomicBool::new(false), options, &mut found)?;
    Ok(found.0)
}

pub(crate) fn type_changed(a: gix::index::entry::Mode, b: gix::index::entry::Mode) -> bool {
    use gix::index::entry::Mode;
    let class = |m: Mode| {
        if m.contains(Mode::SYMLINK) && !m.contains(Mode::FILE) {
            1
        } else if m.contains(Mode::COMMIT) {
            2
        } else {
            0
        }
    };
    class(a) != class(b)
}

/// The text after `## ` in `git status --branch`.
pub(crate) fn branch_header_line(repo: &gix::Repository) -> Result<String> {
    let head = repo.head()?.detach_repo();
    match &head {
        gix::HeadOwned::Detached { .. } => Ok("HEAD (no branch)".to_string()),
        gix::HeadOwned::Unborn(name) => Ok(format!("No commits yet on {}", name.shorten())),
        gix::HeadOwned::Symbolic(r) => {
            let name = r.name.clone();
            let mut line = name.shorten().to_string();
            let tracking = match repo.branch_remote_tracking_ref_name(name.as_ref(), gix::remote::Direction::Fetch) {
                Some(Ok(t)) => t,
                _ => return Ok(line),
            };
            line.push_str("...");
            line.push_str(&tracking.shorten().to_string());
            let Some(mut upstream) = repo.try_find_reference(tracking.as_ref())? else {
                line.push_str(" [gone]");
                return Ok(line);
            };
            let upstream_id = upstream.peel_to_id()?.detach();
            let head_id = head.id().ok_or_else(|| anyhow!("branch has no commit"))?;
            let (behind, ahead) = left_right_counts(repo, upstream_id, head_id)?;
            match (ahead, behind) {
                (0, 0) => {}
                (a, 0) => line.push_str(&format!(" [ahead {a}]")),
                (0, b) => line.push_str(&format!(" [behind {b}]")),
                (a, b) => line.push_str(&format!(" [ahead {a}, behind {b}]")),
            }
            Ok(line)
        }
    }
}

// ----------------------------------------------------------- ahead/behind --

/// `rev-list --count --left-right left...right`: what git defines it as,
/// each side's commits less everything reachable from their merge bases. A
/// date-ordered walk that stops early miscounts commits made in the same
/// second.
pub(crate) fn left_right_counts(repo: &gix::Repository, left: ObjectId, right: ObjectId) -> Result<(u32, u32)> {
    if left == right {
        return Ok((0, 0));
    }
    let bases: Vec<ObjectId> = repo.merge_bases_many(left, &[right])?.into_iter().map(|id| id.detach()).collect();
    let count = |tip: ObjectId| -> Result<u32> {
        let mut n = 0u32;
        for info in repo.rev_walk([tip]).with_hidden(bases.iter().copied()).all()? {
            info?;
            n += 1;
        }
        Ok(n)
    };
    Ok((count(left)?, count(right)?))
}

// ---------------------------------------------------------------- numstat --

pub(crate) fn numstat_trees(repo: &gix::Repository, old_tree: ObjectId, new_tree: ObjectId) -> Result<NumstatTotals> {
    let mut totals = NumstatTotals { added: 0, deleted: 0, files: 0 };
    if old_tree == new_tree {
        return Ok(totals);
    }
    let old = repo.find_tree(old_tree)?;
    let new = repo.find_tree(new_tree)?;
    let options = gix::diff::Options::default().with_rewrites(Some(gix::diff::Rewrites {
        copies: None,
        percentage: Some(0.5),
        limit: 1000,
        track_empty: false,
    }));
    let changes = repo.diff_tree_to_tree(&old, &new, options)?;
    let mut cache = repo.diff_resource_cache(PipelineMode::ToGit, Default::default())?;

    use gix::object::tree::diff::ChangeDetached;
    for change in changes {
        let (old_side, new_side, location) = match &change {
            ChangeDetached::Addition { location, entry_mode, id, .. } => (None, Some((*id, entry_mode.kind())), location.clone()),
            ChangeDetached::Deletion { location, entry_mode, id, .. } => (Some((*id, entry_mode.kind())), None, location.clone()),
            ChangeDetached::Modification { location, previous_entry_mode, previous_id, entry_mode, id } => {
                (Some((*previous_id, previous_entry_mode.kind())), Some((*id, entry_mode.kind())), location.clone())
            }
            ChangeDetached::Rewrite { source_entry_mode, source_id, entry_mode, id, location, .. } => {
                (Some((*source_id, source_entry_mode.kind())), Some((*id, entry_mode.kind())), location.clone())
            }
        };
        let is_tree = |s: &Option<(ObjectId, EntryKind)>| matches!(s, Some((_, EntryKind::Tree)));
        if is_tree(&old_side) || is_tree(&new_side) {
            continue;
        }
        totals.files += 1;
        // A submodule is diffed as its one `Subproject commit` line.
        let is_commit = |s: &Option<(ObjectId, EntryKind)>| matches!(s, Some((_, EntryKind::Commit)));
        if is_commit(&old_side) || is_commit(&new_side) {
            if old_side.is_some() && !is_commit(&old_side) || new_side.is_some() && !is_commit(&new_side) {
                // A type change between a submodule and a file: git shows
                // a deletion and an addition; count the file side's lines.
                let (a, d) = blob_counts(
                    repo,
                    &mut cache,
                    old_side.filter(|s| s.1 != EntryKind::Commit),
                    new_side.filter(|s| s.1 != EntryKind::Commit),
                    location.as_ref(),
                )?;
                totals.added += a + u32::from(is_commit(&new_side));
                totals.deleted += d + u32::from(is_commit(&old_side));
            } else {
                totals.added += u32::from(new_side.is_some());
                totals.deleted += u32::from(old_side.is_some());
            }
            continue;
        }
        let (a, d) = blob_counts(repo, &mut cache, old_side, new_side, location.as_ref())?;
        totals.added += a;
        totals.deleted += d;
    }
    Ok(totals)
}

/// Added and removed lines between two blobs (either may be absent), or
/// nothing when either side is binary.
pub(crate) fn blob_counts(
    repo: &gix::Repository,
    cache: &mut gix::diff::blob::Platform,
    old: Option<(ObjectId, EntryKind)>,
    new: Option<(ObjectId, EntryKind)>,
    location: &BStr,
) -> Result<(u32, u32)> {
    let old_kind = old.or(new).map_or(EntryKind::Blob, |s| s.1);
    let new_kind = new.map_or(old_kind, |s| s.1);
    let (old_id, new_id) = (old.map(|s| s.0), new.map(|s| s.0));
    cache.set_resource(old_id, old_kind, location, ResourceKind::OldOrSource, &repo.objects).map_err(|e| anyhow!("{e:?}"))?;
    cache.set_resource(new_id, new_kind, location, ResourceKind::NewOrDestination, &repo.objects).map_err(|e| anyhow!("{e:?}"))?;
    let prepared = cache.prepare_diff().map_err(|e| anyhow!("{e:?}"))?;
    let algorithm = match prepared.operation {
        Operation::SourceOrDestinationIsBinary | Operation::NeitherExists => return Ok((0, 0)),
        Operation::InternalDiff { algorithm, .. } => algorithm,
        // numstat never runs an external diff driver.
        Operation::ExternalCommand { .. } => gix::diff::blob::Algorithm::Myers,
    };
    fn buf<'a>(d: Data<'a>) -> &'a [u8] {
        match d {
            Data::Buffer { buf, .. } => buf,
            _ => &[],
        }
    }
    let input = InternedInput::new(buf(prepared.old.data), buf(prepared.new.data));
    let diff = Diff::compute(algorithm, &input);
    Ok((diff.count_additions(), diff.count_removals()))
}

/// The working tree as a tree object, built in memory on top of [base_tree]:
/// every path the index and working tree say differs from it is replaced by
/// what is on disk (after the clean filters `git add` would apply). Nothing is
/// written to the object database. Also returns the number of submodules that
/// differ only by dirty content, which git reports as a one-line change.
pub(crate) fn worktree_tree(repo: &gix::Repository, base_tree: ObjectId) -> Result<(gix::Repository, ObjectId, u32)> {
    let o = overlay_tree(repo, base_tree, true)?;
    Ok((o.mem, o.tree, o.dirty_submodules))
}

/// [overlay_tree]'s result: the tree, the in-memory repository that holds it,
/// and whether anything was seen a plain tree cannot say the way `git diff`
/// would (a conflict, an intent-to-add entry, an executable bit or file type
/// changed on disk, a submodule).
pub(crate) struct Overlay {
    pub(crate) mem: gix::Repository,
    pub(crate) tree: ObjectId,
    pub(crate) dirty_submodules: u32,
    pub(crate) exotic: bool,
}

/// [base_tree] with the index's changes against it applied - the index as a
/// tree - and, with [worktree], the working tree's changes on top of those.
pub(crate) fn overlay_tree(repo: &gix::Repository, base_tree: ObjectId, worktree: bool) -> Result<Overlay> {
    let mut exotic = false;
    let mem = repo.clone().with_object_memory();
    let workdir = mem.workdir().ok_or_else(|| anyhow!("no work tree"))?.to_owned();
    let items = run_status(&mem, Some(base_tree), UntrackedFiles::None, TrackRenames::Disabled, Submodule::AsConfigured { check_dirty: false })?;

    // path -> Some((id, kind)) to upsert, None to remove.
    let mut edits: BTreeMap<BString, Option<(ObjectId, EntryKind)>> = BTreeMap::new();
    let mut worktree_reads: Vec<(BString, EntryKind)> = Vec::new();
    let mut dirty_submodules = 0u32;

    for item in items {
        match item {
            Item::TreeIndex(change) => {
                use gix::diff::index::ChangeRef;
                match change {
                    ChangeRef::Addition { location, entry_mode, id, .. } | ChangeRef::Modification { location, entry_mode, id, .. } => {
                        let kind = entry_mode.to_tree_entry_mode().map(|m| m.kind()).unwrap_or(EntryKind::Blob);
                        exotic |= kind == EntryKind::Commit;
                        edits.entry(location.into_owned()).or_insert(Some((id.into_owned(), kind)));
                    }
                    ChangeRef::Deletion { location, .. } => {
                        edits.entry(location.into_owned()).or_insert(None);
                    }
                    ChangeRef::Rewrite { .. } => {}
                }
            }
            Item::IndexWorktree(WorktreeItem::Modification { rela_path, status, entry, .. }) => {
                let kind = entry.mode.to_tree_entry_mode().map(|m| m.kind()).unwrap_or(EntryKind::Blob);
                // Conflicts and intent-to-add are the index's; the rest only
                // matter when the working tree is a side.
                exotic |= match &status {
                    EntryStatus::Conflict { .. } | EntryStatus::IntentToAdd => true,
                    EntryStatus::Change(Change::Type { .. }) | EntryStatus::Change(Change::SubmoduleModification(_)) => worktree,
                    EntryStatus::Change(Change::Modification { executable_bit_changed, .. }) => worktree && *executable_bit_changed,
                    _ => false,
                };
                if !worktree {
                    continue;
                }
                match status {
                    EntryStatus::Change(Change::Removed) => {
                        edits.insert(rela_path, None);
                    }
                    EntryStatus::Change(Change::SubmoduleModification(sm)) => match sm.checked_out_head_id {
                        Some(head) if head != entry.id => {
                            edits.insert(rela_path, Some((head, EntryKind::Commit)));
                        }
                        _ => dirty_submodules += 1,
                    },
                    EntryStatus::Change(Change::Modification { content_change: None, .. }) => {}
                    EntryStatus::Change(_) | EntryStatus::Conflict { .. } | EntryStatus::IntentToAdd => {
                        worktree_reads.push((rela_path, kind));
                    }
                    EntryStatus::NeedsUpdate(_) => {}
                }
            }
            Item::IndexWorktree(_) => {}
        }
    }

    if !worktree_reads.is_empty() {
        let (mut pipeline, index) = mem.filter_pipeline(None)?;
        for (rela_path, kind) in worktree_reads {
            let rela = gix::path::from_bstr(rela_path.as_bstr())?.into_owned();
            let disk = workdir.join(&rela);
            let data = if kind == EntryKind::Link {
                match std::fs::read_link(&disk) {
                    Ok(target) => gix::path::into_bstr(target)?.into_owned().into(),
                    Err(_) => {
                        edits.insert(rela_path, None);
                        continue;
                    }
                }
            } else {
                let file = match std::fs::File::open(&disk) {
                    Ok(f) => f,
                    Err(_) => {
                        edits.insert(rela_path, None);
                        continue;
                    }
                };
                let mut out = pipeline.convert_to_git(file, &rela, &index)?;
                let mut buf = Vec::new();
                std::io::Read::read_to_end(&mut out, &mut buf)?;
                buf
            };
            let id = mem.write_blob(&data)?.detach();
            let kind = if kind == EntryKind::Commit { EntryKind::Blob } else { kind };
            edits.insert(rela_path, Some((id, kind)));
        }
    }

    exotic |= dirty_submodules > 0;
    if edits.is_empty() {
        return Ok(Overlay { mem, tree: base_tree, dirty_submodules, exotic });
    }
    let mut editor = mem.edit_tree(base_tree)?;
    for (path, edit) in &edits {
        match edit {
            Some((id, kind)) => {
                editor.upsert(path.as_bstr(), *kind, *id)?;
            }
            None => {
                editor.remove(path.as_bstr())?;
            }
        }
    }
    let tree = editor.write()?.detach();
    Ok(Overlay { mem, tree, dirty_submodules, exotic })
}
