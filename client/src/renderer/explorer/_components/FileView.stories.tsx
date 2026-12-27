import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor } from "storybook/test";

import type { EditableRead } from "../../../shared/bridge.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked, type BridgeMock } from "../../../../.storybook/mocks/index.ts";
import { ARCHITECTURE_SVG, CUT_FILE, deckFrame, FILES, README_MD, threadStore, threadWork, WORKSPACE_DIR, type SampleFiles } from "../../../../.storybook/samples/deck.tsx";
import { FileView } from "./FileView.tsx";

/** The editors Open in offers for a file. */
const APPS = [
  { id: "code", label: "VS Code", kind: "editor" as const },
  { id: "zed", label: "Zed", kind: "editor" as const },
];

const reads = (files: SampleFiles = {}, methods: BridgeMock["methods"] = {}, extra: Parameters<typeof threadStore>[0] = {}) =>
  mocked({ store: threadStore({ openInApps: APPS, ...extra }), bridge: { ask: { threadWork: threadWork(files) }, methods } });

const read = (text: string, version = "1"): EditableRead => ({ kind: "text", text, version, format: { encoding: "utf8", bom: false, eol: "\n" } });

/** The files as they are on disk, so they open with View (or Preview) and Edit. */
const onDisk: BridgeMock["methods"] = {
  readEditable: async ({ repo, path }, known) =>
    known ? { kind: "same" } : read(path.endsWith(".svg") ? ARCHITECTURE_SVG : path.endsWith("README.md") ? README_MD : (FILES[`${repo}/${path}`]?.text ?? "")),
};

const DEEP = "src/components/checkout/payment/limits/RateLimitBanner.tsx";

const meta = {
  title: "Explorer/FileView",
  component: FileView,
  decorators: [deckFrame(560, 520)],
  args: { file: { repo: "acme-api", path: "src/server.ts" }, hidden: false },
  argTypes: {
    file: { control: "object", description: "A repo by folder name, a path in its checkout, and the line last asked for." },
    hidden: { control: "boolean", description: "Behind the file in front, kept mounted for its scroll." },
  },
  parameters: { layout: "centered", ...reads() },
} satisfies Meta<typeof FileView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Source with line numbers, not editable here with why at the foot, and its crumbs, copy, Open in and folder buttons. */
export const Source: Story = {};

/** A chat link's line: the file opens there. */
export const AtALine: Story = { args: { file: { repo: "acme-api", path: "src/server.ts", line: 13 } } };

/** A markdown file opens as its page; the button beside the copy shows its source. */
export const MarkdownPage: Story = { args: { file: { repo: "acme-api", path: "README.md" } } };

/** Markdown with its checkout on this machine: Preview and Edit. */
export const MarkdownEditable: Story = {
  args: { file: { repo: "acme-api", path: "README.md" } },
  parameters: reads({}, onDisk),
};

/** Editing: the dot marks unsaved changes and Save is on. */
export const MarkdownEditing: Story = {
  ...MarkdownEditable,
  play: async (context) => {
    // Edit shows only once the file is read from disk.
    await clickFirst('[data-action="file-edit"]')(context);
    const source = await waitFor(() => {
      const found = context.canvasElement.querySelector<HTMLTextAreaElement>('[data-field="file-source"]');
      if (!found) throw new Error("No source box yet");
      return found;
    });
    await userEvent.type(source, "\nA new line.");
  },
};

/** A save the disk refused: the status says why, in the OS's words. */
export const SaveFailed: Story = {
  args: { file: { repo: "acme-api", path: "README.md" } },
  parameters: reads({}, { ...onDisk, saveEditable: async () => ({ ok: false, why: "failed", os: "Permission denied" }) }),
  play: async (context) => {
    await MarkdownEditing.play?.(context);
    await clickFirst('[data-action="file-save"]:not(:disabled)')(context);
  },
};

/** Code being edited: coloured as it is typed, with its line numbers. */
export const CodeEditing: Story = { ...MarkdownEditing, args: { file: { repo: "acme-api", path: "src/server.ts" } } };

/** An agent changed the file under unsaved edits: which one stays is the operator's pick. */
export const Conflict: Story = {
  ...CodeEditing,
  parameters: reads({}, { ...onDisk, saveEditable: async () => ({ ok: false, why: "changed", now: read("// The agent's version\n", "2") }) }),
  play: async (context) => {
    await MarkdownEditing.play?.(context);
    await clickFirst('[data-action="file-save"]:not(:disabled)')(context);
  },
};

/** On a computer whose CommandSlate cannot check a save: shown only, with why. */
export const HostTooOld: Story = { parameters: reads({}, { readEditable: async () => ({ kind: "refused", why: "hostTooOld" }) }) };

/** An SVG drawn as its picture, with its source a click away. */
export const Svg: Story = {
  args: { file: { repo: "acme-api", path: "docs/architecture.svg" } },
  parameters: reads({}, onDisk),
};

/** A picture. */
export const Image: Story = { args: { file: { repo: "acme-api", path: "docs/diagram.png" } } };

/** A binary file: not shown. */
export const Binary: Story = { args: { file: { repo: "acme-api", path: "Dockerfile" } } };

/** Over the engine's cap: not shown. */
export const TooLarge: Story = { args: { file: { repo: "acme-api", path: "test/server.test.ts" } } };

/** A long file the engine cut: the foot says so. */
export const Cut: Story = {
  args: { file: { repo: "acme-api", path: "src/generated/rows.ts" } },
  parameters: reads({ files: { ...FILES, "acme-api/src/generated/rows.ts": CUT_FILE } }),
};

/** The engine could not read it. */
export const Unreadable: Story = { args: { file: { repo: "acme-api", path: "src/missing.ts" } } };

/** The engine has not answered yet. */
export const Reading: Story = { parameters: reads({ pending: true }) };

/** A repo with no checkout on this machine: no Open in, no folder button. */
export const NoCheckout: Story = { parameters: reads({}, {}, { checkouts: [] }) };

const MATE = "mate-ada";
const SCRATCH = `${WORKSPACE_DIR}/team/${MATE}/scratch`;
const MOCKUP = '<!doctype html>\n<html>\n  <body>\n    <h1>Rate limits</h1>\n  </body>\n</html>\n';

/** A page in a teammate's scratch folder: the globe opens it, served, in the teammate's deck's Browser. */
export const TeammateScratchPage: Story = {
  args: { file: { repo: "scratch", path: "mockup.html" } },
  parameters: mocked({
    store: threadStore({ view: "team", threadId: null, teammateId: MATE, teammateCheckouts: [{ folder: SCRATCH, path: SCRATCH, worktree: false, error: "not a git work tree" }] }),
    bridge: {
      ask: { threadWork: threadWork({ files: { "scratch/mockup.html": { kind: "text", size: MOCKUP.length, text: MOCKUP } } }) },
      methods: { scratchPage: async () => `http://127.0.0.1:41999/key/acme/${MATE}/mockup.html` },
    },
  }),
};

/** A deep path: the crumbs give way first, the buttons stay at the far right. */
export const DeepPath: Story = {
  decorators: [deckFrame(360, 420)],
  args: { file: { repo: "acme-web", path: DEEP } },
  parameters: reads({ files: { ...FILES, [`acme-web/${DEEP}`]: FILES["acme-web/src/App.tsx"]! } }),
};
