// The card a tool step's result becomes (its `card`, worked out in the
// engine's `chat_cards`): ready for review, setup needed. Each is one quiet
// line while its call runs. A refused or failed review call has no card, and
// is a plain step.
import type { ChatMessage } from "../../../engine/wire.ts";
import { ReviewCard } from "./ReviewCard.tsx";
import { SetupStep } from "./SetupCard.tsx";
import { ToolStep } from "./ToolStep.tsx";

export function ToolCard(props: { step: ChatMessage }) {
  const { card } = props.step;
  switch (card?.kind) {
    case "readyForReview":
      return <ReviewCard card={card} />;
    case "setup":
      return <SetupStep step={props.step} />;
    default:
      return <ToolStep message={props.step} />;
  }
}
