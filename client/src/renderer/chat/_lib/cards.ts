// What a slash command the window carried out says back: a card in the
// conversation. It is this window's own and is never part of the transcript.

type CardTone = "info" | "success" | "warning" | "error";

/** One line of a card: a labelled fact, or a name with what it is. */
export type CardRow = {
  label?: string;
  value: string;
  detail?: string;
  trailing?: string;
  mono?: boolean;
  /** How the row's thing stands, as a dot ahead of it. */
  status?: "ok" | "warning" | "error" | "off";
  /** What a click on the row does. */
  open?: () => void;
};

/** One of a card's choices; the one in force is `selected`. */
export type CardOption = { id: string; label: string; detail?: string; selected: boolean };

type CardAction = { id: string; label: string; run: () => void };

export type CommandCard = {
  id: number;
  /** Epoch milliseconds, which is where it sits among the messages. */
  at: number;
  /** The command as it was typed. */
  command: string;
  title: string;
  tone: CardTone;
  /** Still waiting on what it asked for. */
  busy?: boolean;
  /** What an agent wrote for the card, drawn as markdown. */
  body?: string;
  /** A line under the rows; backticks mark code. */
  note?: string;
  rows?: CardRow[];
  /** Rows past this many fold away behind a "show all". */
  collapseAfter?: number;
  options?: CardOption[];
  onPick?: (id: string) => void;
  actions?: CardAction[];
  /** A one-line field at the card's foot, and what its words are sent to. */
  reply?: { placeholder: string; send: (text: string) => void };
};

/** What a handler gives to make a card; the store numbers and times it. */
export type CardDraft = Omit<CommandCard, "id" | "at" | "tone"> & { tone?: CardTone };
