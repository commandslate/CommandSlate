# client/src/renderer/ui

The shared parts every surface is built from. Use one of these before
writing a new button, field or dialog. Each has a `.module.scss` and a
`.stories.tsx` beside it.

## Controls

- `Button`: labelled; outlined, filled for the main or destructive answer,
  subtle or quiet.
- `IconButton`: one icon, square; `aria-pressed` shows it switched on.
- `CopyButton`: copies text and ticks for a moment.
- `Field`, `TextArea`: one-line and multi-line text.
- `Select`: one of a few choices.
- `Switch`, `Checkbox` (with a mixed state), `Slider`.
- `ColorInput`: a colour chip that opens the system's picker, and its hex.
- `FileDrop`: a box a file is dropped on or clicked to choose one, held to
  an `accept` list and a size cap.

## Containers and overlays

- `Dialog`: titled, over a scrim, portalled to the body; closes on Escape
  or a click outside.
- `Confirm`: the question before something irreversible or that leaves the
  machine.
- `Menu`: portalled, so it lies over neighbouring panels instead of being
  clipped. `ContextMenu`, and a `Menu` of only `MenuItem`/`MenuSeparator`
  rows (not `bare`), is the OS's own menu in a macOS app window, each
  `MenuItem` icon drawn to a PNG by `menuIcons.ts` in the Settings > Icons
  pack in use (cached per icon and pack).
- `Tooltip`: `TooltipLayer`, mounted once in `App.tsx`, draws every
  `title` as the app's own tooltip (quick, themed, kept in the window). Give
  anything a tooltip with a plain `title`; never write another tooltip.
- `HoverCard`, `Flyover` (a side panel over the view when there is no room
  to dock it).
- `Panel` (and `PanelJoin` for two panels sharing one fill), `Splitter` (the
  drag handle between panels; remembers the size).
- `EmptyState`: what a view shows with nothing in it.
- `useAttempt.ts`: a dialog's work: runs it, closes on success, keeps a
  refusal on screen.

## Display

- `Text`: `Note`, `Refusal`, `Spacer`, the quiet lines inside lists.
- `Eyebrow` (a section's small label), `Count` (a count chip), `Dot` (the
  status light; amber, `working`, for agents working in a space),
  `ChangeCount` (`+12 −3`).
- `Code` (highlighted code via lowlight), `DiffBlock` (drawn as a
  `diffLook.ts` look says: numbers, signs or bars, colours, wrapping,
  headers, density, height).
- `MentionList`: the `@` list under or over a box: threads (title, state
  pill, repos and branch), then folders, and a `note` line when no more can
  be picked.
- `ColorSwatch`: a colour chip for a hex value, with its WCAG AA contrast
  on a background.
- `FileTypeMark` (a file's coloured mark), `SurfaceMark` (the app's own
  marks for its views).
- `icons/`: icon packs (`iconPack.ts`, `lucidePacked.tsx`, `packs.css`) and
  their fonts.
- `cx.ts`: joins the class names that apply.
