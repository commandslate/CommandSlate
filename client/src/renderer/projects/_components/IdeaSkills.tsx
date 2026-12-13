import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import { SlashList } from "../../chat/_components/SlashList.tsx";
import { draftCatalog, matches, slashQueryAt, slashToSkill } from "../../chat/_lib/slash.ts";
import { pickSkill, skillMatches, skillQueryAt, type SkillAt, type SkillOption } from "../../chat/_lib/skills.ts";
import { l10n } from "../../l10n.ts";
import { loadDraftSkills, useStore } from "../../store.ts";
import styles from "./IdeaBox.module.scss";

/**
 * The new-thread box's skills, as a thread's composer offers them: `$` lists
 * every skill the thread will have (its tagged repos' and the operator's own,
 * as [provider] would see them), and a `/` opening the message the ones that
 * make sense as part of it, never a session command like `/clear`. Picking
 * finishes the name; [firstTurn] turns a leading `/name` into `$name`, so
 * the engine hands the agent the skill whatever its CLI.
 */
export function useIdeaSkills(repos: string[], provider: string | undefined, text: string, setText: (text: string, caret: number) => void) {
  const [skills, setSkills] = useState<SkillOption[]>([]);
  const [skill, setSkill] = useState<SkillAt | null>(null);
  const [slash, setSlash] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);

  // The computer the box's Run on names, as IdeaBox reads it: its skills are the thread's, not this one's.
  const runOn = useStore((s) => {
    const picked = s.workspaceDir ? (s.spaceEnvironmentDefaults[s.workspaceDir] ?? "local") : "local";
    return picked !== "local" && s.environments.some((e) => e.id === picked) ? picked : "local";
  });
  // What the host's answer turns on: whether it is there, and which clones its mirror has.
  const hostKey = useStore((s) => {
    if (runOn === "local" || !s.workspaceDir) return "";
    const mirrored = s.mirroredWorkspaces[s.workspaceDir]?.[runOn];
    const ready = s.environments.find((e) => e.id === runOn)?.state === "ready";
    return `${ready}\n${mirrored?.workspaceDir ?? ""}\n${(mirrored?.repos ?? []).filter((r) => r.cloned).map((r) => r.path).join("\n")}`;
  });
  // Reread as the tags, the agent or the computer change: which ones the CLI loads itself moves with all three.
  const key = `${provider ?? ""}\n${repos.join("\n")}\n${runOn}\n${hostKey}`;
  useEffect(() => {
    let live = true;
    void loadDraftSkills(repos, provider, runOn).then((found) => {
      if (live) setSkills(found.filter((s) => s.userInvocable).map((s) => ({ name: s.name, description: s.description, origin: s.origin })));
    });
    return () => void (live = false);
    // The key holds both the repos and the provider.
  }, [key]);
  const commands = useMemo(() => draftCatalog(skills), [skills]);

  const skilled = skill === null ? [] : skillMatches(skill.query, skills);
  const named = slash === null ? [] : matches(slash, commands);
  const rows = skill !== null ? skilled.length : named.length;
  const open = rows > 0;

  const close = () => (setSkill(null), setSlash(null));

  /** Follows the caret after each edit: a `/` opening the message, else a `$word`. */
  const typed = (next: string, caret: number) => {
    const naming = commands.length > 0 ? slashQueryAt(next, caret) : null;
    setSlash(naming);
    setSkill(naming === null && skills.length > 0 ? skillQueryAt(next, caret) : null);
    setHighlight(0);
  };

  const pick = (index: number) => {
    if (skill !== null) {
      const at = skilled[index];
      if (!at) return;
      const next = pickSkill(text, skill, at);
      setText(next.text, next.caret);
    } else {
      const at = named[index];
      if (!at) return;
      const rest = text.replace(/^\/\S*\s*/, "");
      setText(`/${at.name} ${rest}`, at.name.length + 2);
    }
    close();
  };

  /** Takes the list's keys while it is open; true when the key was its. */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    if (e.key === "Escape") return close(), true;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((highlight + (e.key === "ArrowDown" ? 1 : -1) + rows) % rows);
      return true;
    }
    // Enter on a name typed in full starts the thread; Tab always completes.
    const whole = slash !== null && named[highlight]?.name.toLowerCase() === slash;
    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !whole)) {
      e.preventDefault();
      pick(highlight);
      return true;
    }
    return false;
  };

  const list: ReactNode = open ? (
    <div className={styles.skills}>
      <SlashList
        label={skill !== null ? l10n.composerSkills : undefined}
        rows={
          skill !== null
            ? skilled.map((s) => ({ id: s.name, name: `$${s.name}`, description: s.description, source: s.origin }))
            : named.map((c) => ({ id: c.name, name: `/${c.name}`, description: c.description, source: c.source }))
        }
        highlight={highlight}
        onHighlight={setHighlight}
        onPick={pick}
      />
    </div>
  ) : null;

  return { typed, onKeyDown, close, list, open, firstTurn: (words: string) => slashToSkill(words, commands) };
}
