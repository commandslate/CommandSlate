import type { Meta, StoryObj } from "@storybook/react-vite";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_STATUS, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../../.storybook/samples/deck.tsx";
import {
  CLOUDFLARE,
  CLOUDFLARE_NO_CLI,
  CLOUDFLARE_NPX,
  deployLogs,
  deployStatus,
  previewFailed,
  previewShipped,
  productionShipped,
  secretSet,
  signedIn,
  signedOut,
  VERCEL_OFF,
  VERCEL_ON,
  WORKER_REPO_BLOCKED,
} from "../../../../.storybook/samples/deploy.ts";
import { API_CHECKOUT, WEB_CHECKOUT } from "../../../../.storybook/samples/git.ts";
import type { DeployTarget } from "../deploy.ts";
import { Deploy } from "./Deploy.tsx";

type Answers = {
  account?: AskHandler<"deployAccount">;
  preview?: AskHandler<"deployPreview">;
  nodeFound?: boolean;
};

const withDeploys = (targets: DeployTarget[], answers: Answers = {}) =>
  mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["deploy1"] }, settings: { disabledDeployPlugins: targets.filter((t) => !t.enabled).map((t) => t.id) } }),
    bridge: {
      ask: {
        deployStatus: deployStatus(targets, { nodeFound: answers.nodeFound }),
        deployAccount: answers.account ?? signedIn,
        deployPreview: answers.preview ?? previewShipped,
        deployProduction: productionShipped,
        deployLogs: deployLogs(),
        deploySecret: secretSet,
        deployLogin: () => ({ ok: true, reply: { type: "deployed", ok: true, message: "wrangler is signed in." } }),
        setSettings: ({ values }) => ({ type: "settings", values }),
      },
    },
  });

/**
 * Deploy in Source Control: each deploy plugin with its switch, its CLI's
 * sign-in, the repos it deploys with Preview, Production, Logs and Secret,
 * a set up for the rest, and the previews and production deploys shipped.
 */
const meta = {
  title: "Source Control/Deploy",
  component: Deploy,
  decorators: [deckFrame(420, 720)],
  args: { dirs: [API_CHECKOUT.path, WEB_CHECKOUT.path] },
  parameters: { layout: "centered", ...withDeploys([CLOUDFLARE, VERCEL_OFF]) },
} satisfies Meta<typeof Deploy>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Cloudflare on and signed in, a Worker repo with its previews and production; Vercel off. */
export const Signed: Story = {};

/** Both on: a Vercel project too. */
export const BothOn: Story = { parameters: withDeploys([CLOUDFLARE, VERCEL_ON]) };

/** Both off, as they start. */
export const Off: Story = { parameters: withDeploys([{ ...CLOUDFLARE, enabled: false, repos: [], unclaimed: [], previews: [], production: [] }, VERCEL_OFF]) };

/** The CLI is signed out: Sign in. */
export const SignedOut: Story = { parameters: withDeploys([CLOUDFLARE, VERCEL_OFF], { account: signedOut }) };

/** No CLI anywhere: install it, globally or into the repo. */
export const NoCli: Story = { parameters: withDeploys([CLOUDFLARE_NO_CLI, VERCEL_OFF]) };

/** Only npx could run it, so the sign-in waits on a click. */
export const ViaNpx: Story = { parameters: withDeploys([CLOUDFLARE_NPX, VERCEL_OFF]) };

/** No Node.js on the machine. */
export const NoNode: Story = { parameters: withDeploys([CLOUDFLARE_NO_CLI, VERCEL_OFF], { nodeFound: false }) };

/** A preview that cannot work from here says why. */
export const PreviewBlocked: Story = { parameters: withDeploys([{ ...CLOUDFLARE, repos: [WORKER_REPO_BLOCKED] }, VERCEL_OFF]) };

/** A preview shipped: its address. */
export const PreviewShipped: Story = { play: clickFirst("[data-action=deploy-preview]") };

/** A preview that failed: the CLI's last lines. */
export const PreviewFailed: Story = { parameters: withDeploys([CLOUDFLARE, VERCEL_OFF], { preview: previewFailed }), play: clickFirst("[data-action=deploy-preview]") };

/** Still reading. */
export const Loading: Story = { parameters: mocked({ store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["deploy1"] } }), bridge: { ask: {} } }) };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
