// The engine's reads behind a commit's detail and a stopped merge: a commit's
// files and diffs (cdetail1), what is conflicted (conflict1). Writes go
// through `gitWrite` like every other git write.
import type { CommitDetailReply, CommitFile, MergeStateReply } from "../../engine/wire.ts";
import { ask, capsOf, type State } from "../store.ts";

export type CommitDetail = Omit<CommitDetailReply, "type" | "id">;
export type MergeState = Omit<MergeStateReply, "type" | "id">;
export type { CommitFile };

// Source Control shows the open thread's checkouts, read on the engine it runs on: a remote thread's host.
const panelCaps = (s: State) => capsOf(s, s.view === "thread" ? s.threadId : null);
export const hasCommitDetail = (s: State): boolean => panelCaps(s).includes("cdetail1");
export const hasConflicts = (s: State): boolean => panelCaps(s).includes("conflict1");

export const readCommit = (dir: string, hash: string) => ask({ type: "commitDetail", dir, hash }, "commitDetail");

export const readCommitFileDiff = (dir: string, hash: string, file: CommitFile) =>
  ask({ type: "commitFileDiff", dir, hash, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) }, "commitFileDiff");

export const readMergeState = (dir: string) => ask({ type: "mergeState", dir }, "mergeState");

/** Hands the stopped merge to the thread's agent; the text to copy when it could not take it. */
export const conflictsToAgent = (workspaceDir: string, threadId: string, dir: string) => ask({ type: "conflictsToAgent", workspaceDir, threadId, dir }, "conflictsHandedOff");
