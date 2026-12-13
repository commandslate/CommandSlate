// Rewind in a chat: what the action beside the operator's own message needs
// from the chat it sits in. A thread's chat gives it; a chat without one
// (a teammate's) shows no Rewind.
import { createContext } from "react";

import type { RewindNotice, RewindPlanReply } from "../../../engine/wire.ts";

export type RewindMode = RewindNotice["mode"];

export type Rewinding = {
  /** A turn is running, so the menu offers Stop instead. */
  working: boolean;
  stop?: () => void;
  /** What a code rewind to just before the turn would overwrite. */
  plan: (turnId: string) => Promise<RewindPlanReply | null>;
  run: (turnId: string, mode: RewindMode) => Promise<boolean>;
};

export const RewindContext = createContext<Rewinding | null>(null);

/** How many hand-edited files the warning lists before "and N more". */
export const WARNING_LIST_MAX = 8;

/** Whether a code rewind must ask first: it would overwrite outside edits, or keep later commits. */
export const needsWarning = (plan: RewindPlanReply): boolean => plan.commitsMade || plan.handEdited.length > 0;
