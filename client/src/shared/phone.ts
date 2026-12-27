// What the phone page, its server (`main/phone/`) and Settings > Environments
// say to each other. A phone never sees the bridge or an engine request: it
// asks for one of `PHONE_VERBS`, which `main/phone/policy.ts` checks.
import type { ChatMessage, OperatorQuestion, ThreadChatReply, ThreadChatUpdateReply, ToolApproval } from "../engine/wire.ts";

/** What the engine must be able to do before phone access is offered. */
export const PHONE_NEEDS = ["thw1", "tchat2", "tlist1", "run1", "ask1", "queue2"] as const;

/** Whether an engine with [capabilities] can serve a phone. */
export const canServePhones = (capabilities: readonly string[] | undefined): boolean => PHONE_NEEDS.every((need) => capabilities?.includes(need));

/** Everything a phone may ask, and nothing else. None is an engine request's name. */
export const PHONE_VERBS = ["earlier", "reply", "stopTurn", "answer", "approve", "start"] as const;
export type PhoneVerb = (typeof PHONE_VERBS)[number];

/** One checked and rebuilt ask. */
export type PhoneAct =
  /** The page of turns before the message [before]. */
  | { verb: "earlier"; thread: string; before: string }
  | { verb: "reply"; thread: string; text: string }
  | { verb: "stopTurn"; thread: string }
  | { verb: "answer"; thread: string; requestId: string; dismissed: true }
  | { verb: "answer"; thread: string; requestId: string; selected: string[]; freeText?: string }
  | { verb: "approve"; thread: string; requestId: string; allow: boolean }
  /** A new thread in [project], one the list names, begun with [text]. */
  | { verb: "start"; project: string; text: string };

/** What an act answers: the chat page an `earlier` asked for, or the thread a `start` made. */
export type PhoneDone = { page?: PhoneChat; thread?: string };

/** The phone server's paths. Every one but the page's own files is a POST of JSON. */
export const PHONE_PATHS = { begin: "/api/pair/begin", wait: "/api/pair/wait", act: "/api/act", live: "/api/live" } as const;

/** The pairing link's fragment, which never leaves the phone's browser. */
export const PAIR_FRAGMENT = "pair=";
/** After the code in a local network link: the SHA-256 of this computer's certificate, which the phone app holds it to. */
export const PIN_PARAM = "&pin=";

/** One thread in the phone's list. */
export type PhoneThread = {
  id: string;
  title: string;
  /** The space it is in, as shown; empty for a thread with none. */
  space: string;
  /** What it waits on the operator for. */
  waiting?: "question" | "approval" | "you";
  /** `you`: what its agent said it needs. */
  note?: string;
  working: boolean;
  /** When it last did anything, ISO 8601. */
  at: string;
};

/** A project a phone may start a thread in. Its id is the server's own, and says nothing of where it is. */
export type PhoneProject = {
  id: string;
  /** As shown; empty for the home of threads with no project. */
  name: string;
};

/** A chat read or update as a phone gets it: the engine's own, cut to what the page draws. */
export type PhoneChat = (ThreadChatUpdateReply | ThreadChatReply) & { messages: ChatMessage[] };

/** What the live stream sends, by its event name. */
export type PhoneNews =
  /** The engine is there, or restarting. */
  | { event: "engine"; data: { ready: boolean } }
  | { event: "threads"; data: PhoneThread[] }
  | { event: "projects"; data: PhoneProject[] }
  | { event: "chat"; data: PhoneChat }
  /** The thread asked for is not one this phone can open. */
  | { event: "gone"; data: { thread: string } }
  /** This phone was removed on the computer. */
  | { event: "revoked"; data: Record<string, never> };

/** Why the server said no, for the page to word. */
export type PhoneRefusal = "unpaired" | "pairingClosed" | "tooMany" | "refused" | "failed";

export type { OperatorQuestion, ToolApproval };

/** Where phone access has got to. Each state but `off`, `starting` and `ready` is something the operator can fix. */
export type PhoneState =
  | "off"
  | "starting"
  | "ready"
  /** No `tailscale` command found. */
  | "missing"
  /** Installed, but its service is not running. */
  | "notRunning"
  /** Running and signed out. */
  | "signedOut"
  /** Signed in, but the tailnet's admin has not approved this computer. */
  | "needsApproval"
  /** Signed in and disconnected. */
  | "stopped"
  /** The tailnet has HTTPS certificates or Serve switched off. */
  | "noHttps"
  /** This account may not change Tailscale's settings (Linux). */
  | "denied"
  /** Every port phone access can use serves something else. */
  | "portsTaken"
  /** Funnel publishes phone access's port to the internet, so nothing is served. */
  | "funnel"
  | "failed";

/** Where phone access on the local network has got to. */
export type PhoneLanState =
  | "off"
  | "starting"
  | "ready"
  /** This computer is on no private network: none, or one with a public address. */
  | "noNetwork"
  | "failed";

export type PhoneLan = {
  /** The operator's switch. */
  on: boolean;
  state: PhoneLanState;
  /** Where the phone app reaches it. */
  address?: string;
  /** The words of a failure, from the system. */
  detail?: string;
};

export type PairedPhone = { id: string; name: string; pairedAt: number; lastUsedAt: number; connected: boolean };

export type PhonePairingView = {
  /** The link the QR code holds; gone once a phone has used it. */
  link?: string;
  /** The same code for the phone app on the local network, with the certificate's pin. */
  lanLink?: string;
  expiresAt: number;
  /** The phone asking, with the digits it shows. */
  request?: { id: string; digits: string; device: string; user?: string };
};

export type PhoneStatus = {
  /** The operator's switch. */
  on: boolean;
  state: PhoneState;
  /** The words of a failure, from Tailscale or the system. */
  detail?: string;
  /** A page where the operator can fix it. */
  fixUrl?: string;
  /** This computer's name on the tailnet, which its certificate makes public. */
  machine?: string;
  /** Where phones open it. */
  address?: string;
  pairing?: PhonePairingView;
  /** Phone access with no Tailscale, for the phone app on this computer's own network. */
  lan: PhoneLan;
  phones: PairedPhone[];
};

/** What Settings asks of phone access; every one answers with the status after it. */
export type PhoneAction =
  | { do: "status" }
  /** Finds this computer's tailnet name and what stands in the way, changing nothing. */
  | { do: "look" }
  | { do: "turnOn" }
  | { do: "turnOff" }
  | { do: "lanOn" }
  | { do: "lanOff" }
  | { do: "openPairing" }
  | { do: "closePairing" }
  | { do: "answerPairing"; id: string; approve: boolean }
  | { do: "revoke"; id: string };
