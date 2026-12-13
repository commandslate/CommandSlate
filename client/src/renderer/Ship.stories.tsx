import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";

import { mocked } from "../../.storybook/mocks/index.ts";
import { playShip, shipArrive, shipBridge, shipStore, type MomentName } from "../../.storybook/samples/ship.ts";
import { App } from "./App.tsx";

/**
 * The whole window, staged for the website's shipping stills and recording
 * (e2e/stills/ship.spec.ts): a thread on Full access asked to push,
 * get checks green, answer a review, merge in order and deploy, and the same
 * thread on Ask each time with its push waiting on the card. No engine and no
 * agent, so they cost no tokens and come out the same every time.
 */
const meta = {
  title: "Stills/Ship",
  component: App,
  tags: ["!test"],
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div
        style={{
          position: "fixed",
          inset: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Fires the moment's card once the window is up, as the engine would on arrival. */
function Arrive(props: { name: MomentName; children: React.ReactNode }) {
  useEffect(() => {
    const timer = setTimeout(() => shipArrive(props.name), 400);
    return () => clearTimeout(timer);
  }, [props.name]);
  return <>{props.children}</>;
}

/** Plays the flow on a clock from Ready to Live, waiting at the deploy card for its click. */
function Player(props: { children: React.ReactNode }) {
  useEffect(() => playShip(), []);
  return <>{props.children}</>;
}

const moment = (name: MomentName): Story => ({
  parameters: mocked({ store: shipStore(name), bridge: shipBridge(name) }),
  decorators: [
    (Story) => (
      <Arrive name={name}>
        <Story />
      </Arrive>
    ),
  ],
});

/** Committed in both repos, on Full access: the access chip on the composer's foot. */
export const Ready: Story = moment("ready");

/** The ask sent: the thread says it pushes with no card, and starts. */
export const Asked: Story = moment("asked");

/** Pushed and opened with no card: the toast says what went out, with Close PR. */
export const Pushed: Story = moment("pushed");

/** Both requests' pipelines running. */
export const Checks: Story = moment("checks");

/** Maya's review read and her change being made, both requests green. */
export const Reviewed: Story = moment("reviewed");

/** Both merged in order with no card; main's staging deploys running. */
export const Merged: Story = moment("merged");

/** On main in both repos: the Landed card in the chat, main's pipelines green. */
export const Landed: Story = moment("landed");

/** Production waits on the Deploy click, in every mode. */
export const Deploy: Story = moment("deploy");

/** Deploy clicked: main tagged v4.12.0 and its release pipeline running. */
export const Release: Story = moment("release-3");

/** Live: the summary of the whole run. */
export const Live: Story = moment("live");

/** The same thread on Ask each time: its push waits on the card. */
export const Guard: Story = moment("guard");

/** The whole flow, played: the recording's story. */
export const Flow: Story = {
  parameters: mocked({ store: shipStore("ready"), bridge: shipBridge() }),
  decorators: [
    (Story) => (
      <Player>
        <Story />
      </Player>
    ),
  ],
};
