# Status and badges

A node or group can show a status symbol and a few short badges. They are
drawn after everything else and take no part in the layout, so a status change
moves nothing, and they are placed so that they keep away from labels and titles.

- **Nodes:** the symbol sits on the top line at the top right corner. Badges
  stand to its left, in the order they were written from left to right. Badges
  that do not fit within the width of the node continue in rows above it.
- **Groups:** on the top outline, reaching only a few pixels into the group.
  For `package` and `folder` they use the space right of the tab. Badges that do
  not fit before the title or the left edge continue to the right of the symbol.
- **Icons and ellipses** (`actor`, `interface`, `usecase`, `cloud` and others):
  the symbol sits on the icon or on the outline, and the badges go to its right
  so that they do not cover the shape.
- **Choosing the place:** the symbol always stays in its corner. The badge row
  takes the first place where it covers no edge end (the last 20 px of a line
  of that node, with its head), no other mark, and no label: 1. as described
  above, 2. to the right of the symbol, outward, in one row, 3. along the bottom
  edge at the right corner (beside the lower half of the icon for icons). If no
  place is free, the first one is used. Only the edges of that node are looked
  at, so the choice is cheap and always the same. `setStatus` draws only the
  symbol and does not move anything.
- A badge wider than its shape is cut with an ellipsis. The text alternative
  keeps the whole text.

## Statuses

| Status    | Symbol                            |
| --------- | --------------------------------- |
| `ok`      | disc with a check mark            |
| `warning` | triangle with an exclamation mark |
| `error`   | disc with a cross                 |
| `busy`    | disc with a circular arrow        |
| `off`     | disc with a dash                  |
| `unknown` | diamond with a question mark      |

The symbols differ in shape, so they can be read without colour. The optional
text is not drawn. It is the tooltip of the symbol and what a screen reader
reads: "Status: warning. Disk 91%".

## PlantUML

```text
@status alias:<target> <status> ["<text>"]
@badge alias:<target> "<text>"
```

Put them in the same preamble as `@hook` and `@tooltip`. The text is a JSON
string literal on one line. `alias:` is a node, group or sequence participant;
on a participant the marks sit on the head at the top. A node has at most one
`@status` and 4 `@badge`. Status text is at most 200 characters, badge text at
most 24. A longer text or a fifth badge throws a `LimitError`. Other mistakes
(unknown status, duplicate, unknown target, a diagram type without nodes) are
warnings, or a `ParseError` with code `INVALID_STATUS` or `INVALID_BADGE` with
`strict: true`. In raw formats a line that is not a valid directive stays
payload.

```plantuml
@startuml
@status alias:queue warning "Backlog is 91% of the limit"
@badge alias:queue "12k"
queue "Jobs" as queue
@enduml
```

## Graph data

```json
{ "id": "queue", "status": { "state": "warning", "text": "Backlog is 91%" }, "badges": ["12k"] }
```

`status.state` is required, `status.text` and `badges` are optional and can be
`null`. Errors name the path, for example `nodes[2].status.state: must be one of …`.

## Output

- Primitives of a symbol or badge carry the `customData.excaliplantElement` of
  their node and `customData.excaliplantMark = { kind: "status" | "badge", state?, alt? }`.
  The first primitive has the text alternative in `alt`.
- In an interactive SVG they have `data-excaliplant-mark`, `data-excaliplant-status`,
  `role="img"` with `aria-label` on the first primitive and `aria-hidden` on the
  others, and a `<title>`. They keep their colours when the node is hovered or
  clicked, and a hook's `aria-label` never comes from a badge.
- Roles in every theme: `statusOk`, `statusWarning`, `statusError`, `statusBusy`,
  `statusOff`, `statusUnknown` (fill is the symbol, text the mark inside, stroke
  the ring) and `badge`. Contrast is checked by `npm run themes`.

## Change a status in the browser

```js
import { renderGraph } from "@grethel-labs/excaliplant";
import { setStatus } from "@grethel-labs/excaliplant/status";

const result = await renderGraph(data, { liveStatus: true });
host.innerHTML = await result.toSvg({ interactive: true });
const svg = host.querySelector("svg");
setStatus(svg, "router", { state: "error", text: "Down since 10:42" });
setStatus(svg, "router", null); // no status, also if the scene had one
```

`setStatus(svg, id, status)` returns `false` if the SVG has no place for that ID.
An element that a [collapsed group](groups.md) hides has its place at that group.
`status` is `{ state, text? }` or `null`. It throws a `TypeError` for an SVG that
is not inline or an invalid status.

`resetStatus(svg, id)` takes back what `setStatus()` did to a node or group, so
that it shows the status of the scene again, if it has one. It returns `false` if
there was nothing to take back.

The symbols are drawn with `pointer-events: none`, so hover and clicks reach the
node below them. Two consequences: where a symbol lies outside the shape, a click
on it hits the background, and the tooltip of a symbol set with `setStatus` is not
shown (screen readers still read its `aria-label`). A symbol from the scene has
its tooltip.

`liveStatus: true` is a render option (also in `GraphOptions`). It keeps the
place of the symbol at every node and group, with the six colours, in
`customData.excaliplantStatusSlot` and `data-excaliplant-status-slot` on one
primitive of each node, and moves the badges aside to make room. The scene bounds include the place, so a symbol is not cut at the edge, even with `padding: 0`, and a later status does not shift the drawing. Without it the
SVG is smaller and `setStatus` has nothing to attach to. The symbols are drawn
in an overlay layer appended to the SVG root, so nothing in the drawing changes.

After an update of a mounted diagram (`excaliplant:update`), a node that has a
status in the new scene shows that status, and the status set with `setStatus`
is dropped. Other nodes keep it and follow their node if it moved.

### Statuses in collapsed groups

The same statuses give the same picture, whether they are in the data or set with
`setStatus()`. So a collapsed group without a status of its own shows the
[worst one inside](groups.md#hooks-tooltips-statuses-and-badges), and its text
names the element: "Status: error. NAS: disk full (+2)".

- A status set on a hidden element replaces the one that the element had in the
  data. If the only error inside is set to `ok`, the group is no longer red.
- `null` on a hidden element means that it has no status. `resetStatus()` brings
  back the one from the data.
- A status of the group itself wins, from the data or from `setStatus()`. `null`
  on the group shows none, whatever is inside.
- A status that was set stays with its element when the group is collapsed or
  expanded by an update. After the update, a status of the element in the data
  wins as usual, also if the element is hidden.
