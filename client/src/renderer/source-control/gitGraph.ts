// The graph's log and its lane pass: pure topology over a newest-first,
// topo-ordered log.

export type GraphCommit = {
  hash: string;
  short: string;
  parents: string[];
  subject: string;
  author: string;
  /** Relative, as git words it: `3 days ago`. */
  when: string;
  /** The author date, ISO 8601 in the commit's own zone; '' when the log had none. */
  date: string;
  /** The message after the subject, trimmed. */
  body: string;
  /** The branches and tags pointing at it, short names. */
  refs: GraphRef[];
};

export type GraphRef = { name: string; kind: "head" | "branch" | "remote" | "tag" };

/** A stroke across half a row, from one lane to another. */
export type Edge = { from: number; to: number; color: number };

export type GraphRow = {
  commit: GraphCommit;
  lane: number;
  color: number;
  /** Strokes ending at the node, in the row's top half; none for a tip. */
  above: Edge[];
  /** Strokes leaving the node, in the bottom half; none for a root. */
  below: Edge[];
  /** Rails that pass the row untouched. */
  through: Edge[];
  lanes: number;
};

/** How many colours the rails cycle through; the stylesheet names each. */
const GRAPH_COLORS = 8;

const UNIT = "\x1f";
const RECORD = "\x1e";

/** The log the lane pass needs: parents after children, whatever the clocks say. */
export const graphArgs = (limit: number, revs: string[]): string[] => [
  "log",
  "-n",
  String(limit),
  "--topo-order",
  "--decorate=full",
  // The body last: it is the one field that may run over lines.
  `--pretty=format:%H${UNIT}%h${UNIT}%P${UNIT}%s${UNIT}%an${UNIT}%ar${UNIT}%D${UNIT}%aI${UNIT}%b${RECORD}`,
  ...revs,
  "--",
];

function parseRefs(decoration: string): GraphRef[] {
  const refs: GraphRef[] = [];
  for (const raw of decoration.split(", ")) {
    const head = raw.startsWith("HEAD -> ");
    const ref = (head ? raw.slice(8) : raw).replace(/^tag: /, "");
    if (ref.startsWith("refs/heads/")) refs.push({ name: ref.slice(11), kind: head ? "head" : "branch" });
    else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) refs.push({ name: ref.slice(13), kind: "remote" });
    else if (ref.startsWith("refs/tags/")) refs.push({ name: ref.slice(10), kind: "tag" });
  }
  return refs;
}

export function parseGraph(out: string): GraphCommit[] {
  const commits: GraphCommit[] = [];
  for (const record of out.split(RECORD)) {
    const [hash = "", short = "", parents = "", subject = "", author = "", when = "", refs = "", date = "", body = ""] = record.replace(/^\n/, "").split(UNIT);
    if (!hash) continue;
    commits.push({ hash, short, parents: parents.split(" ").filter(Boolean), subject, author, when, date, body: body.trim(), refs: parseRefs(refs) });
  }
  return commits;
}

/**
 * The one ref a row has room for, then how many more the hover card lists.
 * The checked-out branch first, then local branches, remotes, tags; a remote
 * that only repeats a local branch here (`origin/main` beside `main`) is not
 * counted.
 */
export function rowRefs(refs: GraphRef[]): { shown: GraphRef | null; hidden: number } {
  const order: GraphRef["kind"][] = ["head", "branch", "remote", "tag"];
  const locals = new Set(refs.filter((r) => r.kind === "head" || r.kind === "branch").map((r) => r.name));
  const kept = refs
    .filter((r) => r.kind !== "remote" || !locals.has(r.name.slice(r.name.indexOf("/") + 1)))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { shown: kept[0] ?? null, hidden: Math.max(0, kept.length - 1) };
}

/** `2026-08-31T14:07:22+01:00` as `31 Aug 2026, 14:07`, in the commit's own zone; '' when unreadable. */
export function commitDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(iso.trim());
  if (!m) return "";
  const month = new Date(Date.UTC(2000, Number(m[2]) - 1, 1)).toLocaleString(undefined, { month: "short", timeZone: "UTC" });
  return `${Number(m[3])} ${month} ${m[1]}, ${m[4]}`;
}

/**
 * A commit lands on the leftmost rail expecting it, and the others expecting
 * it curve in and free. Its first parent keeps the rail; each further parent
 * curves out to a rail already expecting it, or to a new one in the leftmost
 * vacant column. A commit no rail expects opens one.
 */
export function layoutGraph(commits: GraphCommit[]): GraphRow[] {
  const rails: (string | null)[] = [];
  const vacant = () => {
    const free = rails.indexOf(null);
    return free < 0 ? rails.length : free;
  };
  return commits.map((commit) => {
    const expecting = rails.flatMap((sha, i) => (sha === commit.hash ? [i] : []));
    const lane = expecting[0] ?? vacant();
    const above = expecting.map((from) => ({ from, to: lane, color: from % GRAPH_COLORS }));
    const through = rails.flatMap((sha, i) => (sha !== null && sha !== commit.hash ? [{ from: i, to: i, color: i % GRAPH_COLORS }] : []));
    for (const i of expecting) rails[i] = null;

    const below: Edge[] = [];
    commit.parents.forEach((parent, index) => {
      let to = rails.indexOf(parent);
      if (to < 0) {
        // The first parent stays on the commit's own rail.
        to = index === 0 ? lane : vacant();
        rails[to] = parent;
      }
      below.push({ from: lane, to, color: to % GRAPH_COLORS });
    });
    while (rails.length > 0 && rails[rails.length - 1] === null) rails.pop();
    const lanes = Math.max(lane + 1, rails.length, ...above.map((e) => e.from + 1));
    return { commit, lane, color: lane % GRAPH_COLORS, above, below, through, lanes };
  });
}
