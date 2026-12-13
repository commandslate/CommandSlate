import { useCallback, useEffect, useRef, useState } from "react";

import type { Checkout } from "../../engine/wire.ts";
import { gitRead, shipPlan, useStore, type ShipPlan } from "../store.ts";
import { hasConflicts, readMergeState, type MergeState } from "./gitDetail.ts";
import { graphArgs, layoutGraph, parseGraph, type GraphRow } from "./gitGraph.ts";
import { parseStatus, type Status } from "./gitStatus.ts";
import { hostCheckFailed } from "./shipText.ts";

/** How many commits the graph reads at a time. */
const GRAPH_PAGE = 60;

const NOTHING: Status = { staged: [], changes: [] };

/**
 * One checkout as Source Control shows it: what is staged and not, the
 * graph, and what the ship button offers. `run` does a write, keeps its
 * refusal on screen and rereads.
 */
export function useRepo(checkout: Checkout, target?: string) {
  const dir = checkout.path;
  const [status, setStatus] = useState<Status>(NOTHING);
  const [graph, setGraph] = useState<GraphRow[]>([]);
  const [limit, setLimit] = useState(GRAPH_PAGE);
  const [plan, setPlan] = useState<ShipPlan | null>(null);
  const [planned, setPlanned] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [merge, setMerge] = useState<MergeState | null>(null);
  const conflicts = useStore(hasConflicts);
  // A slow answer for a checkout the panel has left is dropped.
  const asked = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const [changed, log, stopped] = await Promise.all([
        gitRead(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
        gitRead(dir, graphArgs(limit, ["HEAD"])),
        conflicts ? readMergeState(dir).catch(() => null) : null,
      ]);
      if (mine !== asked.current) return;
      setStatus(parseStatus(changed.stdout));
      setGraph(layoutGraph(parseGraph(log.stdout)));
      setMerge(stopped?.inProgress ? stopped : null);
    } catch (e) {
      if (mine === asked.current) setNote((e as Error).message);
    }
  }, [dir, limit, conflicts]);

  // The checkout's own counts move when an agent edits; reread with them.
  useEffect(() => {
    void reload();
  }, [reload, checkout.changed, checkout.branch, checkout.ahead, checkout.behind]);

  const dirty = status.staged.length + status.changes.length;
  // No commit facts: the agents write the commits, so with changes left the
  // plan says "Commit first" rather than offering a commit.
  //
  // Two asks: local git first, which the diff and the local merge wait on and
  // which answers at once; then the host's CLI about a request, which only
  // the pull request step needs and which may be slow, offline or hung.
  const planAsked = useRef(0);
  const replan = useCallback(async () => {
    const mine = ++planAsked.current;
    const current = () => mine === planAsked.current;
    let local: ShipPlan | null = null;
    try {
      local = await shipPlan(dir, { target, local: true });
      if (current()) setPlan(local);
    } catch (e) {
      if (current()) (setPlan(null), setNote((e as Error).message));
    }
    if (current()) setPlanned(true);
    if (!local || !current()) return;
    try {
      const full = await shipPlan(dir, { target });
      if (current()) setPlan(full);
    } catch {
      // The host check failed or timed out: the local plan stands, and only the request step says so.
      if (current()) setPlan(hostCheckFailed(local));
    }
  }, [dir, target]);
  useEffect(() => {
    void replan();
  }, [replan, dirty, checkout.branch, checkout.ahead, checkout.behind]);

  const run = useCallback(
    async (work: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setNote(null);
      try {
        await work();
        return true;
      } catch (e) {
        setNote((e as Error).message);
        return false;
      } finally {
        setBusy(false);
        await reload();
        void replan();
      }
    },
    [reload, replan],
  );

  return {
    dir,
    /** The project the checkout belongs to, as the Projects hub names it. */
    folder: checkout.folder,
    status,
    graph,
    /** Whether the log may hold more than is shown. */
    more: graph.length >= limit,
    loadMore: () => setLimit(limit + GRAPH_PAGE),
    plan,
    /** Whether the plan has been asked for and answered, with a plan or without. */
    planned,
    note,
    busy,
    /** A merge, rebase, cherry-pick or revert stopped here, with what is still conflicted. */
    merge,
    run,
    refresh: () => run(async () => {}),
  };
}

export type Repo = ReturnType<typeof useRepo>;
