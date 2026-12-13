"use strict";

// A standup, written three ways: the palette command opens a form in the
// app's dialog (no page needed), any right-click menu or a thread row's
// button adds a note to it, and the composer's button or /standup puts it in
// the box. Kept in memory: it goes when the plugin restarts.

/** The notes picked up today, and the standup last written. */
const notes = [];
let standup = null;

const FORM = [
  { id: "root", component: "Column", children: ["yesterday", "today", "blockers"] },
  { id: "yesterday", component: "TextField", label: "Yesterday", value: { "@path": "/yesterday" } },
  { id: "today", component: "TextField", label: "Today", value: { "@path": "/today" } },
  { id: "blockers", component: "TextField", label: "Blockers", value: { "@path": "/blockers" } },
];

/** The form, filled with what was written before, or today's notes. */
const form = () => ({
  title: "Today's standup",
  components: FORM,
  data: standup ?? { yesterday: notes.join("; "), today: "", blockers: "" },
  submitLabel: "Save",
  validate: (data) => (String(data.today ?? "").trim() ? null : "Say what you'll do today"),
});

const written = (s) => `Yesterday: ${s.yesterday || "…"}\nToday: ${s.today}\nBlockers: ${s.blockers || "none"}`;

/** A target as a line of notes. */
function noteOf(where, target) {
  switch (where) {
    case "thread":
      return `thread ${target.title || target.id}`;
    case "message":
      return target.text ? `"${target.text.slice(0, 80)}"` : `a message in ${target.threadId ?? target.teammateId}`;
    case "file":
      return target.path;
    case "repo":
      return `repo ${target.name}`;
    case "teammate":
      return `with ${target.name}`;
    default:
      return target.title ?? target.id;
  }
}

async function write() {
  const { action, data } = await cs.ui.dialog(form());
  if (action !== "submit") return null;
  standup = { yesterday: data.yesterday ?? "", today: data.today ?? "", blockers: data.blockers ?? "" };
  return standup;
}

cs.on("command", async ({ command }) => {
  if (command !== "write-standup") return;
  if (await write()) void cs.ui.notify("success", "Standup saved. /standup puts it in a composer.");
});

cs.on("menu", ({ id, where, target }) => {
  const line = noteOf(where, target);
  notes.push(id === "blocker" ? `blocked on ${line}` : line);
  void cs.ui.notify("success", `Added to standup: ${line}`);
});

cs.on("rowAction", ({ where, target }) => {
  notes.push(noteOf(where, target));
});

cs.on("composer", async ({ composer }) => {
  const s = standup ?? (await write());
  if (s) await cs.composer.insert(written(s), { composer });
});

cs.on("slash", ({ name, args }) => {
  if (name === "standup-note") {
    if (args) notes.push(args);
    return null;
  }
  if (name !== "standup") return undefined;
  if (standup) return { replace: written(standup) };
  // None yet: ask, then put it in the same box.
  return {
    dialog: form(),
    answer: (result) => {
      if (result.action !== "submit") return null;
      standup = result.data;
      return { replace: written(standup) };
    },
  };
});
