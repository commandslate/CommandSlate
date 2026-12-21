import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import type { ShownRead } from "../../../shared/bridge.ts";
import { SHOWN_PAGE_REPORTER } from "../../../shared/shownPage.ts";
import { l10n } from "../../l10n.ts";
import { ShownFileCard } from "./ShownFileCard.tsx";

const SHOWN = "/Users/sample/.commandslate/workspaces/acme/threads/t-1/shown";

const NOTES = [
  "# Rollout notes",
  "",
  "The flag moves to **10%** on Monday, then 50% once the error rate holds.",
  "",
  ...Array.from({ length: 14 }, (_, i) => `- Step ${i + 1}: check the dashboard and the alerts before the next one.`),
].join("\n");

/** Each story reads its own path: the card keeps what it read per path. */
const reading = (read: ShownRead) => mocked({ bridge: { methods: { readShown: async () => read } } });

/**
 * A file the agent showed in the chat, under its step: the title, the file
 * inline (text, markdown or a table, faded when it runs on), and
 * Open full view, Open in default app and Save a copy. A page (in a sandboxed frame that
 * runs its script with an opaque origin), a picture or a diagram has no card: it fills the
 * column, its actions over its corner on hover.
 */
const meta = {
  title: "Chat/ShownFileCard",
  component: ShownFileCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { file: { title: "Rollout notes", path: `${SHOWN}/a1/notes.md` } },
} satisfies Meta<typeof ShownFileCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Markdown that runs past its box: faded, with the expand button. */
export const Markdown: Story = {
  parameters: reading({ kind: "text", text: NOTES, truncated: false }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Rollout notes", { selector: "h1" })).toBeVisible();
  },
};

/** A right click on the card's head: expand, open full or in the default app, save a copy, copy its path. */
export const MenuOpen: Story = {
  parameters: reading({ kind: "text", text: NOTES, truncated: false }),
  play: async ({ canvasElement }) => {
    const title = await within(canvasElement).findByText("Rollout notes", { selector: "h1" });
    const head = canvasElement.querySelector<HTMLElement>('[data-item="shown-file"] [title]');
    if (title && head) fireEvent.contextMenu(head, { clientX: head.getBoundingClientRect().left + 40, clientY: head.getBoundingClientRect().bottom });
  },
};

const PICTURE = (width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#35507a"/><circle cx="50%" cy="50%" r="20%" fill="#e8b04a"/></svg>`)}`;

/** A picture wider than the column: the column's full width, no card. */
export const Picture: Story = {
  args: { file: { title: "Settings, new spacing", path: `${SHOWN}/b1/settings.png` } },
  parameters: reading({ kind: "url", url: PICTURE(1600, 1000) }),
};

/** A small picture keeps its own size. */
export const SmallPicture: Story = {
  args: { file: { title: "Icon", path: `${SHOWN}/b2/icon.png` } },
  parameters: reading({ kind: "url", url: PICTURE(160, 160) }),
};

const PAGE = `<!doctype html><body style="margin:0;font:16px system-ui;background:#16181d;color:#eee"><main style="padding:24px"><h1>Pricing</h1><button onclick="document.querySelector('main').append(Object.assign(document.createElement('p'),{textContent:'One more row',style:'height:120px'}))">Add a row</button></main></body>`;

/** A page, live in place and as tall as it says it is. */
export const Page: Story = {
  args: { file: { title: "Pricing mock-up", path: `${SHOWN}/b3/pricing.html` } },
  parameters: reading({ kind: "url", url: `data:text/html;charset=utf-8,${encodeURIComponent(PAGE + SHOWN_PAGE_REPORTER)}` }),
};

/** A table. */
export const Csv: Story = {
  args: { file: { title: "Error rates", path: `${SHOWN}/a2/rates.csv` } },
  parameters: reading({ kind: "text", text: "cohort,errors,requests\ncontrol,12,40210\n10%,15,4011\n\"50%, holdout\",9,20004\n", truncated: false }),
};

/** Only the start was read: the note shows once it is expanded. */
export const Truncated: Story = {
  args: { file: { title: "Build log", path: `${SHOWN}/a3/build.log` } },
  parameters: reading({ kind: "text", text: Array.from({ length: 60 }, (_, i) => `[${i}] compiled module ${i}`).join("\n"), truncated: true }),
};

/** A format nothing here draws: it says so, and the buttons are the way in. */
export const NoPreview: Story = {
  args: { file: { title: "Q4 plan", path: `${SHOWN}/a4/plan.xlsx` } },
  parameters: reading({ kind: "external", extension: "xlsx" }),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(l10n.shownFile.noPreviewFor("XLSX"))).toBeVisible();
  },
};

/** The stored copy is gone: a line says so, and nothing is offered. */
export const Gone: Story = {
  args: { file: { title: "Old mock-up", path: `${SHOWN}/a5/old.html` } },
  parameters: reading({ kind: "missing" }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(l10n.shownFile.gone)).toBeVisible();
    await expect(canvas.queryByText(l10n.shownFile.openFull)).toBeNull();
  },
};

const FLOW = `flowchart LR
  push[Push to main] --> ci{CI green?}
  ci -- yes --> canary[Canary 10%]
  ci -- no --> fix[Fix and push again]
  fix --> push
  canary --> watch{Error rate holds?}
  watch -- yes --> full[Roll out 100%]
  watch -- no --> back[Roll back]
`;

const SEQUENCE = `sequenceDiagram
  participant C as Composer
  participant E as Engine
  participant A as Agent
  C->>E: send { diagram: true }
  E->>A: diagram brief + message
  A->>E: show_in_chat(flow.mmd)
  E-->>C: shown file card
  Note over C: The card draws the .mmd inline
`;

const BROKEN = `flowchart LR
  a[Start --> b{{Missing bracket
  b -->> c
`;

/** A Mermaid flowchart, drawn inline in the app's colours, with Save as SVG. */
export const MermaidFlowchart: Story = {
  args: { file: { title: "Release flow", path: `${SHOWN}/a7/release.mmd` } },
  parameters: reading({ kind: "text", text: FLOW, truncated: false }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("img", { name: "Release flow" }, { timeout: 10_000 })).toBeVisible();
    await expect(canvas.getByRole("button", { name: l10n.shownFile.saveSvg })).toBeInTheDocument();
  },
};

/** A Mermaid sequence diagram. */
export const MermaidSequence: Story = {
  args: { file: { title: "Diagram mode", path: `${SHOWN}/a8/diagram-mode.mermaid` } },
  parameters: reading({ kind: "text", text: SEQUENCE, truncated: false }),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("img", { name: "Diagram mode" }, { timeout: 10_000 })).toBeVisible();
  },
};

/** Mermaid source that does not parse: why, then the source as text, and no Save as SVG. */
export const MermaidBroken: Story = {
  args: { file: { title: "Half-written flow", path: `${SHOWN}/a9/broken.mmd` } },
  parameters: reading({ kind: "text", text: BROKEN, truncated: false }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(l10n.shownFile.diagramFailed, undefined, { timeout: 10_000 })).toBeVisible();
    // Mermaid's error quotes the line; the source below holds it too.
    await expect(canvas.getAllByText(/Missing bracket/).at(-1)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: l10n.shownFile.saveSvg })).toBeNull();
  },
};

/** An empty file. */
export const Empty: Story = {
  args: { file: { title: "", path: `${SHOWN}/a6/blank.md` } },
  parameters: reading({ kind: "empty" }),
};
