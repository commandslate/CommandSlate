# The page catalog

A plugin's pages, deck widgets and cards are built from A2UI v1.0 components, drawn with
the app's own controls. Spacing, type, colour and the theme all come from the app, so
lay out with components and leave styling alone. A surface refuses a component it
doesn't know, a property a component doesn't declare, and a value outside what a
property takes. One refused component refuses the whole surface, so the operator sees
the reason, or a blank page, in place of all of it. The plugin is never told: `render`
resolves once the components are stored, before the surface checks them. A stored
component stays until a render replaces it by id, even when nothing names it any more,
and the surface checks every one it holds, so one bad component keeps the page refused
on every redraw. Check each component against this page before you render it.

**Two kinds of icon name.** The deck components that take an Icon name (`Icon`'s `name`,
`EmptyState`'s `icon`, a `Tree` node's `icon`) take only the basic set: `accountCircle`
`add` `arrowBack` `arrowForward` `attachFile` `calendarToday` `call` `camera` `check`
`close` `delete` `download` `edit` `event` `error` `fastForward` `favorite` `favoriteOff`
`folder` `help` `home` `info` `locationOn` `lock` `lockOpen` `mail` `menu` `moreVert`
`moreHoriz` `notificationsOff` `notifications` `pause` `payment` `person` `phone` `photo`
`play` `print` `refresh` `rewind` `search` `send` `settings` `share` `shoppingCart`
`skipNext` `skipPrevious` `star` `starHalf` `starOff` `stop` `upload` `visibility`
`visibilityOff` `volumeDown` `volumeMute` `volumeOff` `volumeUp` `warning`. The page parts
(`Action`, the manifest's `icon`) take Lucide names. A Lucide name such as `radar` or
`refresh-cw` on an `EmptyState` refuses the whole page.

A component is `{ "id": …, "component": …, …properties }`. Containers name their
children by id. One component has the id `"root"`. A property is a literal, or a binding
to the surface's data model (`{"@path": "/count"}`) that follows `cs.page(id).data(…)`.

The page catalog is the deck catalog plus the page parts below
(`client/src/renderer/plugins/_lib/pageCatalog.ts`).

## Keeping a page steady

A plugin that refreshes on a timer or on `threads` events redraws often, every few
seconds while agents work. Each `render` sends the surface every component it holds,
and each `data` write sends it the whole data model, even with a `path`
(`client/src/renderer/plugins/_components/PluginSurface.tsx`). So a refresh that changes
nothing still redraws the page. A Canvas gets its `send` value again whenever that value
changes, and a frame that rebuilds on each message restarts its animations and drops its
hover cards. The operator sees the page flicker and reset.

- **Send only what changed.** Keep the last components and data you sent (as JSON) and
  skip a `render` or a `data` write that would send the same again. Write changed keys at
  their own path. Forget what you kept when the page is shown again (`pageShown`), so the
  next draw sends everything.
- **No clocks in bound data.** A `Date.now()`, an "ago" text or a fade worked out from the
  time changes every write, so the data never matches and nothing is ever skipped. Send
  the timestamp the thing happened at and work out "how long ago" where it's shown, or
  round a value that drifts (a fade in tenths).
- **A Canvas frame updates in place.** Draw what never changes (axes, rings, an
  animation) once. On a message, compare it with the last one and return if it is the
  same, then replace only the layer that changed. Keep which item the pointer is on, by
  id, so its tooltip stays open across a redraw.

## The deck catalog

These are the same components agent-made plugins use, specified in
`protocol/a2ui-deck-catalog.json`. `prompts/tools/plugin_spec_guide.md` describes each
one's properties, with examples:

- **Text and media:** Text (simple Markdown), Image, Icon, Video, AudioPlayer
- **Layout:** Row, Column, List, Card, Tabs, Divider, Modal
- **Inputs:** Button, CheckBox, TextField, ChoicePicker, Slider. Their values go into
  the data model, and the plugin hears them as `data` events
- **Display:** Badge, Stat, Progress
- **Charts:** Chart, and EChart
- **Canvas:** the plugin's own HTML and scripts in a sandboxed frame
- **Interactive containers:** Accordion, Menu, Popover, Tooltip, Stepper, Splitter,
  Hotkey. See [Interactive containers](#interactive-containers) below

A deck Button's action `{"event": {"name": …, "context": {…}}}` comes to the plugin as an
`action` event with that name and context, bindings resolved.

### Charts

**Chart** draws bar, line, area, pie and donut charts in the app's own SVG. It has a
table view, a legend for two or more series, hover cards, and labels at the ends of up
to four lines where they don't collide. A reader can focus it and step through the rows
with the arrow keys, and a screen reader hears each one. An axis that reaches 10,000
writes its ticks compact (10K). Use it for a plain comparison or trend.

**EChart** draws any [Apache ECharts](https://echarts.apache.org/en/option.html) chart
from a JSON option. Use it for scatter, heatmap, candlestick, radar, gauge, funnel,
treemap, sunburst, sankey, graph, boxplot, calendar, or data zoom.

| Property | |
| --- | --- |
| `option` (required) | An ECharts option as JSON. Formatters are template strings (`"{b}: {c} ms"`), never functions |
| `data` | Rows (a list of objects) or a binding to them. They become the option's `dataset.source` (the first dataset's, when it has several), so map columns with each series' `encode` |
| `title` | Shown over the chart, and its name for screen readers |
| `height` | 120 to 640 pixels; 280 by default |
| `weight` | Its share of a Row or Column |

- **Theme:** the chart takes the app's theme and follows it as it changes. Its eight
  series colours come in a fixed order that keeps neighbours apart for colour-blind
  readers, stepped separately for light and dark themes.
- **Default style:**
  - no axis lines or ticks, and solid hairline gridlines
  - bars at most 24px thick, rounded at the data end and square at the baseline;
    stacked segments are parted by a 2px gap
  - 2px lines, smoothed without overshooting the data, with dots only on hover
  - dots ringed in the background so overlapping ones stay apart
  - areas as a 10% wash of their line
  - gapped pie slices, and a heatmap ramp in one hue
  - a tooltip when the option has none
  - a legend once there are two series, hidden for one; its keys mirror the mark
- **Leave styling out:** an option's top-level `color`, `backgroundColor`, `darkMode`
  and `textStyle` are dropped, so every chart is in the app's palette and type. What the
  option sets on a series (corners, area opacity, a legend's `show`, its own tooltip)
  stays. Give a series or item its own colour only when the colour means something,
  such as red for failures.
- **One value axis:** two measures of different scale go in two charts, never on a
  second y-axis, which invents a correlation. Eight series or slices at most: fold the
  rest into Other.
- **Sandbox:** each chart runs in a sandboxed frame with no origin and no network, so an
  HTML tooltip can't reach the app. An option can't load images or URLs.
- **Errors:** if ECharts can't draw the option, the error shows under the chart.

```js
await PAGE.render([
  {
    id: "latency",
    component: "EChart",
    title: "p50 against p95 (ms)",
    data: { "@path": "/days" },
    option: {
      tooltip: {},
      xAxis: { type: "value", name: "p50", scale: true },
      yAxis: { type: "value", name: "p95", scale: true },
      series: [{ type: "scatter", encode: { x: "p50", y: "p95", itemName: "day" } }],
    },
  },
]);
await PAGE.data([{ day: "Mon", p50: 182, p95: 410 }, { day: "Tue", p50: 176, p95: 455 }], "/days");
```

With `permissions.data: "read"`, `cs.data.query` gives rows straight from the operator's
database to chart.

### Inputs group

More inputs, beside Button, CheckBox, TextField, ChoicePicker and Slider. Each writes the
operator's choice through its bound `value` into the data model, so the plugin hears a
`data` event; one whose `value` is not bound is drawn inert. Each works from the keyboard
and is labelled for screen readers, and each takes `weight`. The ones marked ✓ take
`@checks`, whose first failing message shows under the control.

| Component | Properties (* required) | Writes |
| --- | --- | --- |
| **DateTimeInput** ✓ | `value`\*, `enableDate`, `enableTime`, `min`, `max`, `label` (A2UI v1.0's own) | `"2026-12-09"`, `"14:30"` or `"2026-12-09T14:30:00"` |
| **DateRange** ✓ | `value`\*, `label`, `startLabel`, `endLabel`, `min`, `max` | `{"start": "2026-12-01", "end": "2026-12-09"}` |
| **Switch** | `value`\*, `label`\* | `true` or `false` |
| **Select** ✓ | `options`\*, `value`\*, `label`, `placeholder`, `multiple`, `searchable` | the value, or a list with `multiple` |
| **SegmentedControl** | `options`\*, `value`\*, `label` | the value |
| **RadioGroup** ✓ | `options`\*, `value`\*, `label`, `direction` (`vertical`, `horizontal`) | the value |
| **NumberStepper** ✓ | `value`\*, `min`, `max`, `step` (1 by default), `label` | a number |
| **TagInput** ✓ | `value`\*, `suggestions`, `allowCustom`, `maxTags` (1 to 100), `label`, `placeholder` | a list of strings |
| **RangeSlider** | `value`\*, `min`\*, `max`\*, `step`, `label` | `[low, high]` |
| **CodeEditor** ✓ | `value`\*, `language`, `label`, `placeholder`, `rows` (2 to 30) | the text |
| **MarkdownEditor** ✓ | `value`\*, `label`, `placeholder`, `rows` (2 to 30) | the Markdown |

- **Options:** a literal list of `{"label", "value"}` (label optional), or a binding to a
  list of those or of plain strings, so `cs.page(id).data(…)` can change them.
- **Dates** are ISO 8601 text, never shifted by a time zone. A value outside `min` and
  `max` is held to them when the field is left, and nothing is written while a date is
  half typed. A DateRange's pickers stop at each other's day; an end typed past the other
  is kept as typed and flagged, never swapped, so read both ends.
- **Checks** show their message, and mark the field `aria-invalid`, only once the field
  has been changed or left, or the surface has fired an action.
- **Keyboard:** arrows move a SegmentedControl's or RadioGroup's choice and step a
  NumberStepper (Home and End go to its limits); a Select's list and a TagInput's
  suggestions are walked with the arrows and taken with Enter; a RangeSlider's two
  handles are range inputs, moved with the arrows, Page Up and Down, Home and End, and
  never cross. In a CodeEditor Tab indents; Escape, then Tab, moves on.
- **CodeEditor** colours `plaintext`, `bash`, `c`, `cpp`, `csharp`, `css`, `diff`, `go`,
  `graphql`, `ini`, `java`, `javascript`, `json`, `kotlin`, `lua`, `markdown`, `php`,
  `python`, `ruby`, `rust`, `scss`, `shell`, `sql`, `swift`, `typescript`, `xml` and
  `yaml` with the app's highlighter.
- An input's value can never feed a media URL.

```js
await PAGE.render([
  { id: "root", component: "Column", children: ["when", "region", "labels", "price"] },
  { id: "when", component: "DateRange", label: "Window", value: { "@path": "/window" }, min: "2026-01-01" },
  { id: "region", component: "Select", label: "Region", searchable: true, options: { "@path": "/regions" }, value: { "@path": "/region" } },
  { id: "labels", component: "TagInput", label: "Labels", value: { "@path": "/labels" }, suggestions: ["bug", "docs"] },
  { id: "price", component: "RangeSlider", label: "Price", value: { "@path": "/price" }, min: 0, max: 500, step: 10 },
]);
await PAGE.data({ window: { start: "", end: "" }, regions: ["eu-west-1", "us-east-1"], region: "", labels: [], price: [0, 500] });
```

### Display group

Read-only parts for showing what a plugin knows. None takes a colour, a size in pixels
(beyond the clamped heights below) or a class: each is drawn in the app's theme. Every
one also takes `weight`, its share of a Row or Column.

**CodeBlock** shows code in a box with a copy button, coloured by `language`. The box
scrolls, and takes keyboard focus so a long line can be scrolled sideways.

Properties: `code` (required), `language` (a file extension: `ts`, `py`, `rs`, `sh`…;
plain without), `title` (also its name for screen readers).

**DiffBlock** shows a unified diff (`@@` hunk headers, lines starting `+`, `-` or a
space), its added and removed lines marked and the `+12 −3` counts beside the title.

Properties: `diff` (required), `title`.

**Avatar** shows a person's or bot's initials in a circle, in one of the eight chart
hues picked by the name, so the same name always gets the same colour. It has no image.

Properties: `name` (required), `size` (`small`, `medium` or `large`), `showName` (writes
the name beside it; otherwise the name is its tooltip and screen-reader name).

**KeyValue** lists labelled facts, one a row, as a description list. A `true` or `false`
value reads Yes or No in the operator's language; a string is shown as given.

Properties: `items` (required): `[{ label, value }]` with a text, number or true/false
value (200 at most), or a binding to such a list.

**Timeline** lists events in order, joined by a line, each dot coloured by its `tone`.
An ISO 8601 `time` is written in the operator's locale, with the original in
`<time dateTime>`; any other text is shown as given.

Properties: `items` (required): `[{ title, time?, body?, tone? }]` (200 at most; tone is
`neutral`, `info`, `success`, `warning` or `danger`), or a binding to such a list.

**EmptyState** is what a surface shows with nothing in it: an icon, a headline, a line
under it, one primary button and an optional quieter one beside it. Each button is drawn
only with both its label and its action, and sends the action as a Button does. On a Page
with nothing else in its run, it is centred in the view.

Properties: `title` (required), `body`, `icon` (a basic Icon name such as `check`,
`search` or `info`, never a Lucide one: see the top of this page), `actionLabel`,
`action`, `secondaryLabel`, `secondaryAction`.

**Skeleton** stands in for content still loading: grey lines (`text`, the default), one
block, or the shape of the page to come: `list` (the filter row, a group heading and issue-like
rows), `board` (the filter row and columns of cards) or `cards` (the filter row, stat tiles and
chart panels). A shaped one fades in after a moment, so a quick read never flashes it, and one
light sweeps all its bones together. It is a `status` region marked busy, and its motion stops
under reduced motion.

Properties: `variant` (`text`, `block`, `list`, `board` or `cards`), `lines` (1 to 12; for
`text` its lines, 3 by default; for `list` its rows, 7; for `board` its columns, 4; for
`cards` its stat tiles, 4), `height` (24 to 480 pixels, for a block; 96 by default), `label`
(what is loading; "Loading" by default).

**Timer** counts down to `target`, an ISO 8601 time: `m:ss` or `h:mm:ss` under a day,
then its two largest units (`3d 4h`, `72y 1d`), then `0:00` and Done. A screen reader
hears the whole duration ("3 days, 4 hours, 5 minutes, 6 seconds left"). When it
reaches zero it sends `action` once. It sends
only for a target it was seen counting down to, so a surface opened (or redrawn) after
the time has passed sends nothing; a new target starts it again. Give it an `event`
action: `openUrl` and `copyText` need a click.

Properties: `target` (required; bind it to change it), `label`, `action`.

```js
await PAGE.render([
  { id: "root", component: "Column", children: ["facts", "history", "deadline", "fix"] },
  { id: "facts", component: "KeyValue", items: { "@path": "/facts" } },
  { id: "history", component: "Timeline", items: { "@path": "/events" } },
  { id: "deadline", component: "Timer", label: "Freeze starts", target: { "@path": "/freeze" },
    action: { event: { name: "freeze", context: { at: { "@path": "/freeze" } } } } },
  { id: "fix", component: "CodeBlock", language: "sh", title: "Roll back", code: "git revert v0.3.38" },
]);
await PAGE.data({
  facts: [{ label: "Version", value: "0.3.38" }, { label: "Services", value: 3 }],
  events: [{ title: "Tagged", time: "2026-12-09T09:12:00Z", tone: "info" }],
  freeze: "2026-12-09T17:00:00Z",
});
```

The Timer's action comes to the plugin as an `action` event named `freeze` with
`{ at }` as its context.

### Canvas

**Canvas** draws the plugin's own HTML, CSS and JavaScript in a sandboxed frame, for what
no other component can draw: a game board, a diagram the operator drags, a custom
visualisation, a small editor. It is the only component that runs the plugin's code, so
it is held apart from the app.

| Property | |
| --- | --- |
| `html` (required) | The frame's body: markup with inline `<style>` and `<script>`. A literal string, at most 65,536 characters |
| `title` | Shown over the frame, and its name for screen readers ("Canvas" without one) |
| `height` | 80 to 800 pixels; 240 by default. The frame doesn't grow with its content |
| `value` | A binding the frame writes with `canvas.set(v)`. The plugin hears it as a `data` event |
| `send` | A binding whose value is posted into the frame once it's ready and again on every change |
| `actions` | The action names the frame may raise with `canvas.action(name, context)`, at most 32 |
| `weight` | Its share of a Row or Column |

Inside the frame, one global, `canvas`:

| Call | Does |
| --- | --- |
| `canvas.set(value)` | Writes `value` (plain JSON) to the Canvas's `value` binding |
| `canvas.action(name, context?)` | Raises the action `name` with `context` (a JSON object), as a Button's action |
| `canvas.on("message", fn)` | `fn(data)` with what `send` holds, now if it has arrived and on each change |
| `canvas.on("theme", fn)` | `fn({ vars, dark, reducedMotion })`, now and whenever the app's theme changes |
| `canvas.data`, `canvas.theme` | The last of each to arrive, or `null` |

**What it can do:**

- **Theme:** the app's theme arrives as CSS variables on the frame's root, named as the
  app names them: `--cs-text-primary`, `--cs-bg`, `--cs-surface`, `--cs-border`,
  `--cs-accent`, the tones (`--cs-danger-text`, `--cs-success-fill`, …), the chart hues
  `--cs-chart-1` to `--cs-chart-8`, `--cs-font-ui`, the type sizes (`--cs-text-small`,
  `--cs-text-base`, …), spacing (`--cs-space-xs` to `--cs-space-xxl`), radii and motion.
  They change live with the theme. The body starts in the app's font and text colour on
  a see-through ground. Use the variables and the canvas reads as part of the app.
- **Messages both ways:** what the frame sends goes to the plugin as ordinary `data` and
  `action` events, and the plugin sends to the frame by writing what `send` is bound to
  (`cs.page(id).data(…)`, or `plugin_update_data` for an agent's plugin).
- **Draw:** canvas, SVG, WebGL, CSS animation; images, fonts and media from `data:` or
  `blob:` URLs the script makes itself.
- **Reduced motion:** `prefers-reduced-motion` works in the frame, and the theme says
  `reducedMotion`. The base style stills CSS animation and transitions when it's set.

**What it can't do:**

- **No network.** The frame's policy is `default-src 'none'` with only inline script and
  style: no `fetch`, XHR, WebSocket, EventSource, beacon, worker, form post, frame,
  external script, stylesheet, image or font. Bring data in through `send`; ask the
  plugin to fetch (`cs.http.fetch`) and send the answer in.
- **No reach into the app.** The frame is sandboxed with scripts only and no origin:
  `parent`, `window.top` and the app's globals throw, and there are no cookies,
  `localStorage`, `sessionStorage` or IndexedDB. It can't open popups or navigate the
  app. No `eval` or `new Function`.
- **Held to limits.** A message from the frame must be plain JSON under 16 KB, of a kind
  the bridge knows. `canvas.set` needs a `value` binding and runs at most 10 a second
  (bursts of 20). An action must be named in `actions`, comes from the operator's own
  press, click or key in the frame, and goes at most once every 750 ms. Anything else is
  dropped.
- **No restyling of the app.** The frame's CSS styles only what's inside it.

**Accessibility:** the frame is one stop in the tab order and is named by `title`.
Inside, the plugin owns the semantics: use real buttons and labels, keep every pointer
or drag interaction reachable by keyboard, and show focus (the base style draws
`:focus-visible` in `--cs-focus-ring`).

```js
await PAGE.render([
  {
    id: "board",
    component: "Canvas",
    title: "Pick a colour",
    height: 120,
    value: { "@path": "/picked" },
    send: { "@path": "/palette" },
    actions: ["pick"],
    html: `<div id="grid" style="display:flex;gap:var(--cs-space-sm)"></div>
<script>
  canvas.on("message", (colours) => {
    grid.replaceChildren(...colours.map((c) => {
      const b = document.createElement("button");
      b.style.cssText = "width:48px;height:48px;border:1px solid var(--cs-border);border-radius:var(--cs-radius-md);background:" + c;
      b.setAttribute("aria-label", c);
      b.onclick = () => { canvas.set(c); canvas.action("pick", { colour: c }); };
      return b;
    }));
  });
</script>`,
  },
]);
await PAGE.data(["#e5484d", "#30a46c", "#0090ff"], "/palette");
cs.on("action", ({ name, context }) => name === "pick" && cs.log(context.colour));
```

### Interactive (data) group

Parts that show rows of data and let the operator pick, order and move them. Give the
rows as a list or, better, a binding (`{"@path": "/jobs"}`) so `cs.page(id).data(…)`
moves them. What the operator picks, orders or moves is written through a binding and
comes to the plugin as a `data` event; a press comes as an `action` event. A row's,
node's, card's or event's action reads in that item's place when its list is bound
(`{"@path": "name"}` is that row's `name`, as in a List template), and the component
adds its own facts to the context (below). Each takes `weight`; none takes a colour or
a size. Every drag has a keyboard path, and nothing moves for a reader who asked for
reduced motion.

**Table** draws `rows` under `columns`. A sortable header sorts on a click (ascending,
descending, then the plugin's order), `pageSize` splits the rows into pages, and
`selection` lets the operator pick one row (written to `value` as its key) or tick
several (a list of keys; the header box ticks the page). Each of `rowActions` is a
button on every row; its context gets `key` and `index`.

| Property | |
| --- | --- |
| `rows` (required) | Row objects, or a binding to them |
| `columns` (required) | 1 to 12 of `{key, label, sortable, align}`; `align: "end"` for numbers |
| `rowKey` | The field naming each row (`"id"` by default; else its place) |
| `title` | Over the table, and its name for screen readers |
| `selection`, `value` | `none`, `single` or `multiple`, written to the bound `value` |
| `rowActions` | 1 to 3 of `{label, action}` |
| `pageSize` | 5 to 100 |

```js
await PAGE.render([{ id: "root", component: "Table", title: "Slowest jobs", rows: { "@path": "/jobs" },
  columns: [{ key: "name", label: "Job", sortable: true }, { key: "ms", label: "ms", sortable: true, align: "end" }],
  selection: "multiple", value: { "@path": "/picked" }, pageSize: 10,
  rowActions: [{ label: "Retry", action: { event: { name: "retry", context: { job: { "@path": "name" } } } } }] }]);
await PAGE.data({ jobs: [{ id: "j1", name: "build", ms: 812 }], picked: [] });
```

**Tree** draws `items`, nodes of `{id, label, caption, icon, children}`, that open and
close. It is walked as a tree is: up and down, right to open or step in, left to close or
step out, Home and End, Enter or Space to choose. Choosing writes the node's id to
`value` and sends `action` with `id`. `expandAll` opens every branch at first; `label`
names it for screen readers.

```js
await PAGE.render([{ id: "root", component: "Tree", label: "Files", items: { "@path": "/files" }, value: { "@path": "/file" },
  action: { event: { name: "openFile" } } }]);
```

**SortableList** is a bound list (`items`, of strings or objects) the operator puts in
order: drag an item's handle, or press Space on it, move it with the arrows and press
Space again (Escape puts it back; Alt with an arrow moves it one place at once). Each
move writes the reordered list back to `items`, then sends `action` with `from` and `to`
(places from 0). `labelKey` (`"label"`) and `captionKey` name the fields shown.

```js
await PAGE.render([{ id: "root", component: "SortableList", label: "Release order", items: { "@path": "/steps" },
  captionKey: "who", action: { event: { name: "reordered" } } }]);
```

**Board** draws `columns` (1 to 8 of `{id, title}`, or a binding) of `cards`, one bound
list whose cards name their column in `columnKey` (`"column"`). A card is dragged to
another place, or picked up with Space and carried with the arrows within and across
columns; without one carried, the arrows walk the cards and Enter presses one. A move
writes the cards back, then sends `moveAction` with `card` (its id, else its place),
`from` and `to` (column ids) and `index` (its place in the new column). `cardAction` is a
card's own press, with `card` and `column`. `titleKey` (`"title"`), `captionKey`
(`"caption"`) and `kickerKey` (`"kicker"`, a short mono line over the title, such as an
issue's key) name the fields shown. A title runs to two lines.

```js
await PAGE.render([{ id: "root", component: "Board", label: "Sprint", cards: { "@path": "/cards" },
  columns: [{ id: "todo", title: "To do" }, { id: "doing", title: "Doing" }, { id: "done", title: "Done" }],
  moveAction: { event: { name: "cardMoved" } } }]);
```

**Calendar** draws a `month` or `week` (`view`; the operator can switch) of days with
`events` on them, `{id, title, start, end, tone}`: `start` is `2026-12-09` or
`2026-12-09T14:30`, `end` the last day of one over several days. One over several days is
drawn as a bar across them. A month day lists three events and "+N more", which opens
its week. In a narrow panel (under about 480 pixels) each day shows a dot per event, and
the focused day's events are listed in full under the grid. The operator steps months or weeks, back to
today, and in the grid moves a day or a week with the arrows, to the week's ends with
Home and End, and a month with Page Up and Page Down. A day pressed sends `dayAction`
with `date` (`YYYY-MM-DD`); an event pressed sends `eventAction` with `event` and `date`.
`date` is the day it opens on (today by default), `weekStart` is `monday` or `sunday`.

```js
await PAGE.render([{ id: "root", component: "Calendar", label: "On call", events: { "@path": "/events" },
  dayAction: { event: { name: "planDay" } }, eventAction: { event: { name: "openEvent" } } }]);
```

## Page parts

These are the app's own page parts, taking plain data. Words are given as properties, so
every word on a page is the plugin's. In a `strings` map, a value may hold `{name}`
placeholders, which the component fills in. Icons are `Icon`s: a Lucide name, or
`{ lucide, material, phosphor }`. A `Mark` is `{ image?, color?, name? }`: an image in
the plugin's folder, tinted with `color` as a mask when given.

Actions are sent as `action` events: `cs.on("action", ({ name, context }) => …)`.
Requests are asked of `cs.handle(name, fn)`, and the component waits for the answer.

### Page

A view: the bar along the top and what's under it. Make it the root of a page.

| Property | |
| --- | --- |
| `title` (required) | The bar's title |
| `sub` | A line under the title |
| `actions` | Child ids for the bar's right end, usually Actions |
| `children` (required) | What's under the bar |
| `ruled` | A rule under the bar |

### Action

A button in a bar or a row. Sends `name` with `context`.

| Property | |
| --- | --- |
| `name` (required) | The action sent |
| `context` | Sent with it |
| `label` | The button's text. With `iconOnly`, it's the tooltip |
| `icon`, `iconOnly` | An icon, with or without the label |
| `title` | A tooltip |
| `variant` | `primary`, `danger`, `subtle` or `quiet` |
| `disabled`, `spinning` | Off, or busy with a spinning icon |
| `marks` | Up to four marks (`{ image, name?, color? }`), drawn overlapping before the label in place of the icon: the trackers an accounts button covers. The label always shows |

### Notice

A strip over a list: something to know, and what to do about it. With an `actionLabel`,
it sends `name` with `context`.

Properties: `text` (required), `actionLabel`, `busy`, `name`, `context`.

### FilterBar

The row of filters over a list: search, one-click toggles, menus and chips, and a way out
of them. It sends these actions:

- `filter` with `{ filter, value }`, where `value` is `null` for a menu's "all"
- `clearFilters`

| Property | |
| --- | --- |
| `search`, `searchPlaceholder` | The search field's text, and its placeholder. Typing sends `filter` with `{ filter: "search", value }` |
| `toggles` | `[{ filter, value, label, count, on, color? }]`; `color` (a `#hex`) puts a dot before the label, as the list's group for that value wears |
| `menus` | `[{ filter, all, value, facets: [{ value, count }] }]`. `all` is the label for no filter |
| `chips` | `[{ filter, value, label, count, on, mark? }]` |
| `clearLabel`, `filtered` | The way out, shown while `filtered` |
| `end` | Component ids drawn at the row's end: the view's own controls, such as a `SegmentedControl` or a sort `Select` |

### Split

A list, with an optional pane beside it. The list scrolls on its own.

Properties: `children` (required: the list's rows), `aside` (the pane's id), `empty`
(shown with no rows), `note` (a line under the list), `listName` (its name for screen
readers).

### SectionHeader

A group's heading in a list: its colour, name and count, then a rule to the edge.

Properties: `title` and `count` (required), `color`.

### ItemRow

One work item in a list. Pressing it sends `name` (`open` by default) with `{ item }`.

| Property | |
| --- | --- |
| `item`, `itemKey`, `title` (required) | Its id (sent back), its key (such as `ENG-142`), and its title |
| `priority`, `priorityName` | 0 none, 1 urgent to 4 low, and its name |
| `mark` | A small mark at the start, such as the provider's |
| `tags` | `[{ name, color? }]` |
| `subline` | A line under the title |
| `thread`, `threadHint` | The thread working it, and a hint |
| `updatedAt` | An ISO time, shown as how long ago |
| `url`, `openLabel` | A link out |
| `selected` | Drawn as the picked row |

### ItemDetail

A work item's pane beside the list: its fields, description and comments, with status
moves and a comment box when it takes writes.

| Property | |
| --- | --- |
| `item` (required) | The item, sent back in every request |
| `itemKey`, `title` (required) | Its key and title |
| `url`, `status` (`{ id, name, color? }`), `team`, `priority`, `priorityName`, `tags`, `description`, `thread` | What's shown |
| `writable` | Shows the status menu and the comment box |
| `block` | A note shown in place of the comment box |
| `strings` (required) | Its words. Keys: `assignee` `changeStatus` `closePane` `commentFailed` `commentPlaceholder` `commentPost` `commentPostTooltip` `commentReconnect` `commentUncertain` `comments` `inThread` `labels` `loadFailed` `moveFailed` `moveTargetsFailed` `moveTo` `noComments` `noDescription` `noMoves` `noStatus` `olderFailed` `openIn` `openThread` `priority` `readingStatuses` `showOlder` `someone` `startThread` `status` `team` `unassigned` |

It sends these actions:

- `close` with `{ item }`
- `startThread` with `{ item }`
- `openThread` with `{ item }`, when `thread` is set

| Request | Args | Answer |
| --- | --- | --- |
| `detail` | `{ item, olderThan? }` | `{ description?, assignee?, comments: [{ author?, body, at }], olderComments? }`. `olderComments` is a cursor passed back as `olderThan` |
| `moveTargets` | `{ item }` | `[{ id, name, color? }]`: the statuses it can move to |
| `move` | `{ item, state }` | Anything. Throw to refuse; code `"reconnect"` says to sign in again |
| `comment` | `{ item, body }` | Anything. Throw to refuse; codes `"reconnect"` and `"uncertain"` change the message |

### ConnectPage

Before anything is connected: what the plugin is for, and each provider with its Connect
button. It sends these actions:

- `connect` with `{ provider }` (or `actionName` with the provider's `context`)
- `cancelConnect`
- each of `more`'s `name` with its `context`

The providers' marks, one per kind, are fanned over the headline; the providers sit in one
grouped list beneath it.

Properties: `headline`, `lead`, `providers` (`[{ id, mark?, title, about, waiting?, context? }]`),
`connectLabel`, `cancelLabel` (all required), and `actionName` (what each provider's button
sends instead of `connect`: turning a signed-in account on for a space, say), `more` (up
to three quieter buttons under the list, `[{ label, name, context? }]`), `busy`, `note`, `error`.

### AccountsDialog

Every sign-in, its sites shown here or not, their rules, signing in again or out, and
adding another.

It sends these actions:

- `close`
- `reconnect` with `{ provider }`
- `disconnect` with `{ account }`
- `show` with `{ site, shown }`
- `setRules` with `{ site, rules }`
- `connect` with `{ provider }`

| Property | |
| --- | --- |
| `title`, `lead` (required) | Its heading |
| `accounts` (required) | `[{ id, provider, name, about, warn?, mark?, disconnectHint?, sites: [{ id, label, status?, shown, noAccess?, rules? }] }]`. `rules` is `{ title, events: [{ event, label, value }], names, agentsMayClose }` |
| `add` (required) | `[{ provider, label }]`: the providers you can add another account for |
| `busy`, `waiting`, `refused` | State |
| `strings` (required) | Keys: `agentsMayClose` `agentsMayCloseHint` `close` `disconnect` `reconnect` `rulesDoNothing` `rulesHint` `rulesReadFailed` `showHere` |

### NewItemDialog

A form for a new work item: account, team, title, description, priority and labels. It
reads from the plugin as it's filled in. It sends these actions:

- `create` with `{ connectionId, teamId, title, description, priority, labelIds }`
- `close`

| Property | |
| --- | --- |
| `priorities` (required) | The priority names, from none to low |
| `strings` (required) | Keys: `account` `cancel` `create` `description` `descriptionHint` `dialogTitle` `labels` `labelsFailed` `labelsHint` `loadFailed` `loading` `newItem` `noLabels` `noPriority` `noTeams` `noTracker` `pickTeam` `priority` `team` `title` `titleRequired`. A key may be specialised by account kind as `<key>.<kind>`; `{provider}` is filled in |
| `initial` | `{ connectionId?, teamId?, title?, description?, priority?, labelNames? }`: what it starts filled with |

| Request | Args | Answer |
| --- | --- | --- |
| `teams` | | `[{ id, name, label, kind?, priority?, teams: [{ id, key, name }], error? }]`: the accounts and their teams. `priority: false` hides the priority field |
| `labels` | `{ connectionId, teamId }` | `[{ id, name }]` |
| `defaultTeam` | `{ connectionId }` | The team id to start on, or `null` |

### FileDrop

A place to drop files on. Pressing it opens the system's file picker instead. It sends
`name` with `context` and `files: [{ handle, name, size, type }]`, which `cs.files.image`
reads (that needs `permissions.files`). With `accept: "images"` (the default) only PNG,
JPEG, GIF, WebP and AVIF files are taken, and anything else is turned away with a line
under it.

Properties: `label` (required), `hint`, `accept` (`images` or `any`), `multiple`, `busy`,
`name` (required), `context`.

### ColorSwatch

A colour shown as itself: a chip, its label, and its hex (or `sub`). With `on`, a
background colour, it shows the contrast ratio on it, marked low under `min` (3 by
default; give 4.5 for text).

Properties: `color` (required), `label`, `sub`, `on`, `min`, `size` (`small` or `large`).

### ColorInput

A colour the operator changes with the system's colour picker: the chip opens it. It
sends `name` with `context` and `value` (`#rrggbb`) shortly after they stop moving
through the picker. Render the new value back to keep it.

Properties: `value` (required), `label`, `sub`, `disabled`, `name` (required), `context`.

## Interactive containers

Deck catalog components (`client/src/renderer/plugins/_components/Containers.tsx`), so
agent-made plugins, installed plugins' deck widgets and pages all have them. Each is
built over the app's own controls and takes its theme, type and spacing; none takes a
colour, size or class. Each answers the keyboard, and none animates under
`prefers-reduced-motion`.

### Accordion

Sections that fold open under their titles. Only one is open at a time unless `multiple`.
A header is a button (`aria-expanded`); Enter or Space opens it, and the up and down
arrows, Home and End move between headers.

Properties: `items` (required, 1 to 50 of `{title, child, open?}`: `open` starts it
unfolded), `multiple`.

```json
{"id": "settings", "component": "Accordion", "items": [
  {"title": "Notifications", "child": "notify", "open": true},
  {"title": "Retries", "child": "retries"}]}
```

### Menu

A button that opens a menu of actions. Each row's `action` is a Button's: an `event`
comes to the plugin as an `action` event, or `openUrl` / `copyText`. The menu takes
focus on its first row when opened from the keyboard, the arrows walk its rows (Home and
End go to the first and last), typing a row's first letters goes to it, and Escape gives
focus back to the button. Keys pressed while it opens are kept and played once it is up. On macOS it is the system's own menu.

Properties: `label` (required), `items` (required, 1 to 30 of `{label, action, danger?}`),
`variant` (`default`, `primary` or `borderless`).

```json
{"id": "more", "component": "Menu", "label": "More", "variant": "borderless", "items": [
  {"label": "Copy the link", "action": {"functionCall": {"@call": "copyText", "args": {"text": {"@path": "url"}}}}},
  {"label": "Close", "danger": true, "action": {"event": {"name": "close", "context": {"id": {"@path": "id"}}}}}]}
```

### Popover

A button that opens a panel of other components beside it (filters, a short form,
details). Focus moves into the panel and Tab stays in it, going round its controls;
Escape or a click outside closes it. Inputs in
it write to the data model like any other.

Properties: `label` (required), `content` (required, a component id), `variant`.

```json
{"id": "filters", "component": "Popover", "label": "Filters", "content": "filter_form"}
```

### Tooltip

Its child with the app's own tooltip (ui/Tooltip's bubble, in the theme), shown after the
app's short rest on pointing at it or on keyboard focus, and put away on leaving, a press
or Escape. A child with a control of its own (a Button) is the trigger; anything else,
such as an Icon, becomes a Tab stop. The trigger is described by the `role="tooltip"`, so a
screen reader hears the text. For a short explanation, never for something the operator
must read.

Properties: `text` (required), `child` (required).

```json
{"id": "why", "component": "Tooltip", "text": "Up from 280 ms since Tuesday", "child": "why_icon"}
```

### Stepper

Steps one at a time with Back and Next. The step on screen (from 0) is written through
`value`, so the plugin hears each move as a `data` event and can move it by writing the
data. Steps already passed carry a check and go back with a click on their titles; a line
joins the steps. Every step's content is laid out at once, the others hidden, so the box
is as tall as the tallest and Back and Next stay put. A screen reader hears "Step 2 of 3:
Notes" on each move. On the last step, Finish (or `finishLabel`) sends `action`; with no
`action` there is no Finish.

Properties: `steps` (required, 1 to 12 of `{title, child}`), `value` (required, a
binding), `action`, `finishLabel`.

```json
{"id": "wizard", "component": "Stepper", "value": {"@path": "/step"}, "finishLabel": "Tag it",
 "action": {"event": {"name": "tag"}},
 "steps": [{"title": "Version", "child": "version"}, {"title": "Notes", "child": "notes"}]}
```

### Splitter

Two panes with a seam between them, side by side (`horizontal`, the default) or one above
the other (`vertical`). The seam is a separator the pointer drags and the arrow keys move
(Home and End take it to either limit); a double click puts it back. `value` is the first pane's share, 0.1 to 0.9 (0.5 by
default); bound, a move writes it back. Whatever the share, drag or key, each pane keeps
at least 120px (half the split, if it is smaller than 240px).

Properties: `first` (required), `second` (required), `direction`, `value`, `label` (the
seam's name for a screen reader), `height` (120 to 640; a vertical split is 280 by default).

```json
{"id": "split", "component": "Splitter", "first": "notes", "second": "preview",
 "value": {"@path": "/split"}, "label": "Notes and preview"}
```

### Hotkey

A key chord that sends `action` while the operator is working in the container holding
it (focus inside it, or their last click there); put it in the root for the whole
surface. It shows its label and keys. `keys` is modifiers (`mod`, `ctrl`, `alt`, `shift`,
`meta`) joined by `+` before one key: a letter, digit, punctuation, `f1` to `f24`, or a
named key (`arrowup`, `enter`, `space`, `pageup` and so on). `mod` is Cmd on macOS and
Ctrl elsewhere.

It never takes the app's keys. A chord that would type into a field (a printable key
without `mod`, `ctrl` or `meta`) is off, and so is every CommandSlate shortcut, as the
operator has bound it and by default, and the window's own (copy, paste, undo, Settings,
quit, find, zoom, full screen, the dev tools). The chord is the author's mistake, not the
operator's, so an off Hotkey shows nothing and does nothing. The author hears of it:
`plugin_save` saves the plugin and answers with `warnings` for a chord that types or is
one of the app's defaults on macOS or elsewhere, and the console warns of a chord the
operator has since rebound an action to. It listens after the app's own handlers, never
stops a key going on, fires once for a held key however long it repeats, and does nothing while Settings > Keyboard records a chord.

Properties: `keys` (required), `action` (required), `label`.

```json
{"id": "recheck", "component": "Hotkey", "keys": "mod+shift+u", "label": "Check again",
 "action": {"event": {"name": "recheck"}}}
```
