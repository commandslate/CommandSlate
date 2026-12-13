// Issues that ask a teammate for a turn. An open issue labelled
// `bot:<name>`, or whose title or description mentions `@<name>`, asks the
// teammate of that name once (cs.team.trigger). The teammate's who-can-ask
// list decides: listed, the turn starts; not listed, the ask waits on its
// Home for the operator. The turn's brief names the issue, and the teammate
// posts its result back with comment_on_ticket, which it may do on an issue
// it was asked about without the operator confirming.
"use strict";

/** How often, with the Issues page hidden, the trackers are read for asks. */
const ASK_MS = 5 * 60 * 1000;
/** How many asks a workspace remembers. */
const MAX_ASKED = 300;
/** The most of an issue's description an ask carries (the engine keeps 4000 characters in all). */
const MAX_ASK_DESCRIPTION = 2800;

const ASK = {
  /** Set once the engine says it takes no teammate triggers. */
  off: false,
};

/** A name as a label or mention spells it: lower case, spaces as hyphens. */
const slugOf = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, "-");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How [issue] asks [mate]: "label", "mention", or null. */
function askedHow(issue, mate) {
  const slug = slugOf(mate.name);
  if (!slug) return null;
  if ((issue.labels ?? []).some((l) => slugOf(l) === `bot:${slug}`)) return "label";
  const spellings = [...new Set([String(mate.name).trim(), slug])].map(escapeRe).join("|");
  const mention = new RegExp(`(^|[^\\w@])@(?:${spellings})(?![\\w-])`, "i");
  return mention.test(`${issue.title ?? ""}\n${issue.description ?? ""}`) ? "mention" : null;
}

/** What [dir] asked: [{provider, issueId, key, teammateId, status, at}]. */
async function askedOf(dir) {
  const saved = await cs.storage.get(wsKey(dir, "asked")).catch(() => null);
  return Array.isArray(saved) ? saved.filter((a) => a && typeof a.key === "string" && typeof a.teammateId === "string") : [];
}

/** Whether [dir]'s teammate [teammateId] was asked about [key] by an issue. */
async function wasAsked(dir, teammateId, key) {
  const want = normalizeIssueKey(key);
  return Boolean(want) && (await askedOf(dir)).some((a) => a.teammateId === teammateId && normalizeIssueKey(a.key) === want);
}

/** The turn's brief for [issue]: the issue's words are quoted as the request, and where the result goes. */
function askText(issue, how) {
  const why = how === "label" ? "is labelled for you" : "mentions you";
  const description = String(issue.description ?? "").trim();
  const quoted = description ? ([...description].length > MAX_ASK_DESCRIPTION ? `${[...description].slice(0, MAX_ASK_DESCRIPTION).join("")}...` : description) : "(no description)";
  const head = [`${providerName(issue.provider)} issue ${issue.key} ${why}: ${issue.title}`, issue.url];
  if (issue.stateName) head.push(`Status: ${issue.stateName}`);
  return [
    ...head,
    "",
    "The issue says:",
    quoted,
    "",
    `Read it in full with get_ticket (key "${issue.key}") and do what it asks, within your role. When you are done, post your result on it with comment_on_ticket (key "${issue.key}"): a short comment on what you found or did, and what is left.`,
  ].join("\n");
}

/** Asks the teammates [issues] name that were not asked yet; a busy one is asked again on the next pass. */
function askTeammates(dir, issues) {
  return serial(wsKey(dir, "asked"), async () => {
    if (ASK.off || !issues?.length) return;
    const team = await cs.team.list().catch(() => []);
    if (!team.length) return;
    const asked = await askedOf(dir);
    const added = [];
    for (const issue of issues) {
      if (issue.stateType === "completed" || issue.stateType === "canceled") continue;
      for (const mate of team) {
        const how = askedHow(issue, mate);
        if (!how || asked.some((a) => a.teammateId === mate.id && a.provider === issue.provider && a.issueId === issue.id)) continue;
        try {
          const { status } = await cs.team.trigger({ teammateId: mate.id, event: how === "label" ? "issue.labelled" : "issue.mentioned", text: askText(issue, how) });
          added.push({ provider: issue.provider, issueId: issue.id, key: issue.key, teammateId: mate.id, status, at: new Date().toISOString() });
        } catch (e) {
          const message = String(e?.message ?? e);
          if (/no teammate triggers/.test(message)) {
            ASK.off = true;
            cs.log("asking teammates: this CommandSlate takes no teammate triggers");
            break;
          }
          cs.log(`asking ${mate.name} about ${issue.key}: ${message}`);
        }
      }
      if (ASK.off) break;
    }
    if (added.length) await cs.storage.set(wsKey(dir, "asked"), [...asked, ...added].slice(-MAX_ASKED));
  });
}

/** With the page hidden, reads the trackers for asks, but only when a tracker is connected and there is a teammate to ask. */
async function askFromTrackers() {
  const dir = UI.dir;
  if (!dir || ASK.off || UI.visible || !T.connections.length) return;
  const team = await cs.team.list().catch(() => []);
  if (!team.length) return;
  try {
    const reply = await issuesOf(dir, true);
    if (UI.dir !== dir) return;
    UI.reply = reply;
    await askTeammates(dir, reply.issues);
  } catch (e) {
    cs.log(`reading the issues for asks: ${e?.message ?? e}`);
  }
}

let askTimer = null;
function syncAskTimer() {
  if (T.connections.length > 0) askTimer ??= setInterval(() => void askFromTrackers(), ASK_MS);
  else if (askTimer) {
    clearInterval(askTimer);
    askTimer = null;
  }
}
changes.add(syncAskTimer);
/** Starts the timer once the connections are read; a read that failed is tried again later. */
function bootAsks() {
  load().then(syncAskTimer, () => setTimeout(bootAsks, ASK_RETRY_MS));
}
const ASK_RETRY_MS = 30 * 1000;
bootAsks();
