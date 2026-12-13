// The account switcher's engine view (hacct1) in its states, for stories.
import type { AccountProvider, AccountSlot, AccountsView, LoginStatus } from "../../src/renderer/accounts/accounts.ts";
import type { Accounts } from "../../src/renderer/accounts/accounts.ts";
import { mocked, SAMPLE_STATUS, type AskHandler, type MockParameters } from "../mocks/index.ts";

const slot = (id: string, change: Partial<AccountSlot> = {}): AccountSlot => ({
  id,
  isAmbient: id === "ambient",
  state: "signedIn",
  probed: true,
  mismatched: false,
  mergePostponed: false,
  ...change,
});

export const AMBIENT = slot("ambient", { label: { email: "sam@example.com", subscriptionType: "max" }, probedLabel: { email: "sam@example.com", subscriptionType: "max" } });
export const WORK = slot("acct-1a2b3c4d", {
  nickname: "Work",
  label: { email: "sam@acme.dev", orgName: "Acme", subscriptionType: "team" },
  probedLabel: { email: "sam@acme.dev", orgName: "Acme", subscriptionType: "team" },
});
export const SIGNED_OUT = slot("acct-5e6f7a8b", { label: { email: "side@example.com" }, state: "notSignedIn" });

const provider = (id: string, displayName: string, slots: AccountSlot[], change: Partial<AccountProvider> = {}): AccountProvider => ({
  id,
  displayName,
  binary: id,
  configDirName: `.${id}`,
  hasProbeableIdentity: id === "claude",
  pinnedHere: false,
  probing: false,
  resolvedSlotId: "ambient",
  notice: null,
  stale: [],
  restarting: false,
  slots,
  ...change,
});

export const CLAUDE = provider("claude", "Claude Code", [AMBIENT, WORK, SIGNED_OUT], { resolvedSlotId: WORK.id });
export const CODEX = provider("codex", "Codex", [slot("ambient"), slot("acct-9c0d1e2f", { nickname: "Account 1", state: "unknown", reason: "timedOut" })]);
export const GROK = provider("grok", "Grok", [slot("ambient")]);
export const ANTIGRAVITY = provider("antigravity", "Google Antigravity", [slot("ambient")], { binary: "agy", configDirName: ".gemini", canAdd: false });

export const view = (providers: AccountProvider[], change: Partial<AccountsView> = {}): AccountsView => ({
  revision: 1,
  providers,
  signingIn: null,
  loginStatus: null,
  ...change,
});

export const ALL = view([CLAUDE, CODEX, GROK, ANTIGRAVITY]);

/** [p] with the slots in [names] given those names. */
const named = (p: AccountProvider, names: Record<string, string>): AccountProvider => ({ ...p, slots: p.slots.map((s) => (names[s.id] ? { ...s, nickname: names[s.id] } : s)) });

/** Every account named, the system ones too: no email shows anywhere. */
export const NAMED = view([
  named(CLAUDE, { ambient: "Personal", [SIGNED_OUT.id]: "Side project" }),
  named(CODEX, { ambient: "Personal" }),
  named(GROK, { ambient: "Personal" }),
  named(ANTIGRAVITY, { ambient: "Personal" }),
]);

export const AWAITING_BROWSER: LoginStatus = {
  phase: "awaitingBrowser",
  url: "https://claude.ai/oauth/authorize?code=true&client_id=sample&state=sample",
};

/** A sign-in running on Claude Code's signed-out slot, waiting on the browser. */
export const SIGNING_IN = view([CLAUDE, CODEX, GROK, ANTIGRAVITY], { signingIn: { providerId: "claude", slotId: SIGNED_OUT.id }, loginStatus: AWAITING_BROWSER });

/** An engine that runs the switcher. */
export const READY = { ...SAMPLE_STATUS, capabilities: ["hacct1"] };

/** The engine answering every read and action with [answer]. */
export function engine(answer: AccountsView, settings: Record<string, unknown> = {}): MockParameters {
  const reply: AskHandler<"harnessAccounts"> = () => ({ type: "harnessAccounts", ...answer });
  const acted: AskHandler<"harnessAccountAction"> = () => ({ type: "harnessAccounts", ...answer });
  return mocked({
    store: { status: READY, workspaceDir: "/Users/sample/Developer/Workspaces/acme", settings },
    bridge: { ask: { harnessAccounts: reply, harnessAccountAction: acted } },
  });
}

/** A fixed [Accounts] for the panel's stories, which draw it without the hook. */
export const accountsOf = (v: AccountsView, reading = false): Accounts => ({
  available: true,
  view: v,
  reading,
  refresh: async () => {},
  act: async () => v,
});
