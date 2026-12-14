import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";

import type { RepoRequest as Asked } from "../../../engine/wire.ts";
import { SAMPLE_FOLDERS, SAMPLE_ROOT } from "../../../../.storybook/samples/hub.tsx";
import { RepoRequest } from "./RepoRequest.tsx";

const [API, WEB, MOBILE] = SAMPLE_FOLDERS as [string, string, string];

const asked = (fields: Partial<Asked>): Asked => ({
  requestId: "rr-1",
  repo: WEB,
  linked: true,
  reason: "the sign-in page reads the limit headers and needs the new names",
  candidates: [],
  askedAt: Date.now() - 20_000,
  timeoutSeconds: 600,
  ...fields,
});

const meta = {
  title: "Chat/RepoRequest",
  component: RepoRequest,
  args: { asked: asked({}), onAnswer: fn(async () => {}) },
  argTypes: { asked: { control: "object" } },
} satisfies Meta<typeof RepoRequest>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One of the workspace's repos, and nothing else to offer. */
export const OneRepo: Story = {};

/** No reason given. */
export const NoReason: Story = { args: { asked: asked({ requestId: "rr-plain", reason: "" }) } };

/** Other repos the thread could take instead, one of them not linked yet. */
export const WithCandidates: Story = {
  args: {
    asked: asked({
      requestId: "rr-pick",
      candidates: [
        { path: MOBILE, linked: true },
        { path: `${SAMPLE_ROOT}/acme-docs`, linked: false },
      ],
    }),
  },
};

/** A repo in the workspace root that is not one of its folders: it is linked when added. */
export const Unlinked: Story = {
  args: { asked: asked({ requestId: "rr-unlinked", repo: `${SAMPLE_ROOT}/acme-docs`, linked: false, reason: "the API reference lives there", candidates: [{ path: API, linked: true }] }) },
};

/** `create_project`: a new project, put on the thread too by default. */
export const NewProject: Story = {
  args: {
    asked: asked({
      requestId: "rr-new",
      repo: "acme-limits",
      newProject: true,
      addToThread: true,
      reason: "the limiter is shared by three services and should live on its own",
      path: `${SAMPLE_ROOT}/acme-limits`,
    }),
  },
};

const projectField = (selector: string) => document.querySelector<HTMLElement>(selector)!;

/** `create_project` opens Create project on the agent's name; Create makes it under that name. */
export const NewProjectConfirmed: Story = {
  args: NewProject.args,
  play: async ({ args }) => {
    await expect(projectField("[data-field=project-name]")).toHaveValue("acme-limits");
    await expect(document.body).toHaveTextContent(`Made at ${SAMPLE_ROOT}/acme-limits`);
    await userEvent.click(projectField("[data-action=project-create]"));
    await waitFor(() => expect(args.onAnswer).toHaveBeenCalledWith("rr-new", { accept: true, addToThread: true }));
  },
};

/** The operator names it otherwise: the new name goes with the yes. */
export const NewProjectRenamed: Story = {
  args: NewProject.args,
  play: async ({ args }) => {
    await userEvent.clear(projectField("[data-field=project-name]"));
    await userEvent.type(projectField("[data-field=project-name]"), "rate-limits");
    await expect(document.body).toHaveTextContent(`Made at ${SAMPLE_ROOT}/rate-limits`);
    await userEvent.click(projectField("[data-action=project-create]"));
    await waitFor(() => expect(args.onAnswer).toHaveBeenCalledWith("rr-new", { accept: true, addToThread: true, name: "rate-limits" }));
  },
};

/** Don't create: the agent hears no. */
export const NewProjectDeclined: Story = {
  args: NewProject.args,
  play: async ({ args }) => {
    await userEvent.click(projectField("[data-action=project-decline]"));
    await waitFor(() => expect(args.onAnswer).toHaveBeenCalledWith("rr-new", { accept: false }));
  },
};

/** A new project whose folder is already there, and which the agent wants off the thread. */
export const NewProjectFolderExists: Story = {
  args: {
    asked: asked({ requestId: "rr-exists", repo: "acme-limits", newProject: true, addToThread: false, reason: "", path: `${SAMPLE_ROOT}/acme-limits`, exists: true }),
  },
};

/** A name that cannot be a folder: no path to show. */
export const NewProjectNoPath: Story = {
  args: { asked: asked({ requestId: "rr-nopath", repo: "limits: shared", newProject: true, reason: "a home for the shared limiter" }) },
};

/** Answered and waiting on the agent. */
export const Answering: Story = {
  args: { onAnswer: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-action="repo-add"]')!.click();
  },
};
