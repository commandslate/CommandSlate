# client/src/renderer/chat

A chat: the timeline and the composer under it. A thread's chat and a
teammate's are both `Chat.tsx`, with different data. The engine folds and
judges (its `chat_work`, `chat_cards`, `sub_agents`); this folder words and
draws what it sends.

## Where to start

- `Chat.tsx`: the surface.
- `_components/Timeline.tsx`: its `Item` switch maps each message kind to
  its component. A new kind of row starts there.
- `_lib/timeline.ts`: turns the engine's flat message list into timeline
  items (turns, folds, clusters).
- `_lib/chatSync.ts`: the open chat as the engine pushes it; `chatViews.ts`
  keeps recent chats' last view so reopening is instant.
- `_components/Composer.tsx`: the input (`callThread` puts the voice call's
  Talk and End call buttons on a thread's own box), with `PlusMenu`, `SlashList`,
  `FileChips`, `PlusChips`, `ThreadChips` and `QueuedMessages` around it.
  An `@` lists, on an engine with `tref1`, other threads to refer the
  message to, then repos to add (`lib/mention.ts`, `ui/MentionList.tsx`);
  `ThreadChips` shows the picked threads, and again under the sent
  message, and a picked repo is added once a `Confirm` is answered yes.
  With `tref2` a teammate's chat (`team/TeamView.tsx`) and the side chats
  (`side/SideChats.tsx`) take the same `@` threads. A bare `@` lists eight;
  typing searches every non-archived thread by title, branch, repo and id.
  Rows show the state and the repos and branch; at `MAX_REFS` the list says
  so in place of the rows.
- The stash: `StashMenu` lists the drafts set aside (the `stashPrompt`
  chord), fed by `_lib/stash.ts` from `main/promptStash.ts`. A box stashes
  what it holds before it takes one back, and takes that one off the stash
  last, so a draft is always kept somewhere. The new thread box
  (`projects/_components/IdeaBox.tsx`) uses the same list. A box refuses a
  prompt it cannot hold whole (files, quotes, threads of another space).
- `_lib/recall.ts`: Up and Down through the sent messages, only from an empty
  box or an unchanged recalled message, and only on the text's edge line.
- Chips (`FileChips`, `PlusChips`, `ThreadChips`) share the `chip`,
  `chip-label` and `chip-remove` mixins in `styles/_mixins.scss`: one
  height (`--cs-button-height`), padding, gap and remove target.

## _components/ by role

- Messages: `UserMessage`, `AssistantMessage`, `RelayMessage`,
  `ErrorMessage`, `Markdown`, `CodeBlock`, `FileLink`, `MessageActions`,
  `MessageMenu` (a message's right-click menu, left to the native edit menu
  over a selection, link or picture).
- A turn's work: `TurnFold`, `StepRow`, `ToolStep`, `ToolCluster`,
  `ThinkingStep`, `PlanChecklist`, `TodoList`, `BuildCard`, `CommandCard`,
  `TurnChanges`, `TurnStatus` (with `WorkingSpheres`, its mark while a
  turn works), `UsageFooter`, `CancelledRow`.
- Sub-agents and workflows: `SubAgentLine` (one line per agent
  where it was started, a turn's many folded past a few, and one at the end
  of the chat counting those that still work; a click opens its conversation
  in the deck's Agents tab, `sub-agents/`), `SubAgentCard` (its hover card,
  and `SubAgentLogo`: an agent always wears the mark of the provider that
  ran it, never a generic one),
  `SubAgentLogRow`, `SubAgentOutput`, `WorkflowRunCard`.
- An orchestrator's sub-threads: `SubThreadsCard` (one live card, pinned over
  the composer while any works, settled into the timeline after), fed by
  `_lib/subThreadGroup.tsx` and worded by `_lib/subThreads.ts`. A
  sub-thread's report relay draws as one line in `RelayMessage`.
- Cards from tool results (`ToolCard` picks one): `ShownFileCard`,
  `ReviewCard`, `SetupCard`, `ChatPluginCard`,
  `ThreadProposalCard`, `ThreadContextCard`.
- Waiting on the operator: `Approval`, `Question`, `RepoRequest`,
  `ThreadSignIn` (in `accounts/`), `UsageLimitCard`, `SessionNotice`.
- Rewind: `RewindAction`, `RewindBar`, `RewindWarning`.
- Forks and what is brought in: `ForkAction` (beside `RewindAction`, given
  by `_lib/fork.ts`), `ForkMarker` (a fork's first line), `BroughtCard` (a
  side chat's answer or a fork's summary merged back). Both draw a relay
  message that starts no turn.
- Quotes: `CiteToolbar` (Cite over a selection of anything marked
  `data-cite`, in the chat or the deck), `QuoteChips` (waiting in the
  composer), `QuoteCards` (under a sent message). `_lib/quotes.ts` is the
  format they travel in, inside the message's text; `_lib/citeSelection.ts`
  reads a selection as one. Something pointed at on a Browser page comes in
  as one too, with its picture attached (`browser/_lib/pick.ts`).
- Pictures: `ChatImageGallery`, `ChatImageLightbox`.
- The voice call: `VoiceLine` (something the call's assistant said aloud, a
  row where it was said; `voice/call.ts` keeps the lines, `Chat.tsx` hands
  them to the timeline as settled rows).
- Chrome: `FindBar`, `GoalBar`, `JumpToLatest`, `Divider`, `Shimmer`,
  `WakeWord`, `CompactionCard`, `ModelSwitchMarker` (under the first
  message that went out on a new model or reasoning level, from the
  message's `switched`).

## _lib/

- Rendering: `timeline.ts`, `virtual.ts` (only rows near the view are
  drawn), `markdownBlocks.ts`, `textCache.ts`, `steps.ts`, `took.ts`.
- Engine reads and actions: `chatExtras.ts`, `images.ts`, `toolCards.ts`,
  `usageNotices.ts`, `workflowRuns.ts`, `chatPlugins.ts`, `liveWork.ts`,
  `subAgents.ts`, `rewind.ts`, `find.ts`.
- Composer: `drafts.ts` (the words and quotes not yet sent, per chat),
  `quotes.ts`, `citeSelection.ts`, `attachments.ts`, `slash.ts`,
  `skills.ts`, `cards.ts`, `pendingSends.ts`, `pendingContext.ts`.
- Wording: `approvals.ts`, `noticeCopy.ts`, `imageProblems.ts`, `usage.ts`,
  `fileRef.ts`, `fileLinks.ts`, `quoteWords.ts`.

Tests sit beside their file as `*.test.ts`.
