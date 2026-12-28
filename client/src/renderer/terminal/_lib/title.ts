// What an AI CLI running in a terminal calls it, from the title it sets
// (OSC 0/2), so the tab reads as the session instead of "Terminal".

/** The CLIs a shell's own title (oh-my-zsh and the like name the command running) gives away, by command. */
const AGENTS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  grok: "Grok",
  agy: "Antigravity",
  antigravity: "Antigravity",
  muse: "Muse Code",
  opencode: "OpenCode",
  aider: "Aider",
  cursor: "Cursor",
  "cursor-agent": "Cursor",
  copilot: "Copilot",
  amp: "Amp",
};

// A status mark at the front (Claude Code's ✳ or spinner, Gemini's ◇ and ✦): anything but a letter,
// a digit or what a path or a prompt starts with.
const MARK = /^[^\p{L}\p{N}~/.\\[(<"'$@#-]+/u;

/**
 * The name a terminal takes from a title its program set, or null to keep its own: a title led by
 * a status mark is an agent's own (the mark dropped), and one naming an agent's command is the
 * shell saying what runs. Anything else, a shell's prompt title, is not a name.
 */
export function agentTitle(title: string): string | null {
  const trimmed = title.trim();
  const mark = MARK.exec(trimmed);
  if (mark) {
    const rest = trimmed.slice(mark[0].length).trim();
    return rest || null;
  }
  const command = trimmed.split(/\s+/)[0]?.split("/").at(-1)?.toLowerCase() ?? "";
  return AGENTS[command] ?? null;
}
