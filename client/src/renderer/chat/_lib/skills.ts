// A `$` in a thread's composer names a skill: one from the thread's repos or
// the operator's own CLI folders. The engine rewrites it at send time into
// the form the chat's CLI takes, so the box only finishes the name.

/** A skill as the picker offers it. */
export type SkillOption = { name: string; description: string; origin: string };

/** The `$word` the caret is at the end of: where its `$` is and what follows it. */
export type SkillAt = { start: number; query: string };

/** The skill name being typed at the caret: a `$` at the start or after a space or bracket, then name characters. */
export function skillQueryAt(text: string, caret: number): SkillAt | null {
  const found = /(^|[\s([])\$([A-Za-z0-9:_-]*)$/.exec(text.slice(0, caret));
  if (!found) return null;
  // Editing the middle of a word is not naming a skill.
  if (/^[A-Za-z0-9:_-]/.test(text.slice(caret))) return null;
  const query = found[2] ?? "";
  // `$5` is money, not a skill.
  if (/^[0-9]/.test(query)) return null;
  return { start: found.index + (found[1]?.length ?? 0), query: query.toLowerCase() };
}

function rank(query: string, skill: SkillOption): number | null {
  const name = skill.name.toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  // A later word of the name, or the name past its origin: `rel` finds `web:release`.
  if (name.split(/[:\-_]/).slice(1).some((word) => word.startsWith(query))) return 2;
  if (name.includes(query)) return 3;
  return skill.description.toLowerCase().includes(query) ? 4 : null;
}

/** The picker's matches, best first, the engine's order within a rank. An empty query lists all. */
export function skillMatches(query: string, skills: SkillOption[]): SkillOption[] {
  if (query === "") return skills;
  return skills
    .map((skill, index) => ({ skill, index, rank: rank(query, skill) }))
    .filter((m): m is { skill: SkillOption; index: number; rank: number } => m.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((m) => m.skill);
}

/** [text] with the `$word` at [at] replaced by the picked skill's name and a space, and where the caret goes. */
export function pickSkill(text: string, at: SkillAt, skill: SkillOption): { text: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const inserted = `$${skill.name} `;
  return { text: `${text.slice(0, at.start)}${inserted}${text.slice(end).trimStart()}`, caret: at.start + inserted.length };
}
