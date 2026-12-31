# Status and badges

A node or group can show a status symbol and a few short badges. They sit at the
top right corner of the shape, partly over the outline, with the symbol first
and the badges to its left. They are drawn after everything else and take no
part in the layout, so a status change moves nothing and never covers a label.
A row of badges that would reach beyond the left edge of the shape continues in
a row above it.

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
`status` is `{ state, text? }` or `null`. It throws a `TypeError` for an SVG that
is not inline or an invalid status.

`liveStatus: true` is a render option (also in `GraphOptions`). It keeps the
place of the symbol at every node and group, with the six colours, in
`customData.excaliplantStatusSlot` and `data-excaliplant-status-slot` on one
primitive of each node, and moves the badges aside to make room. Without it the
SVG is smaller and `setStatus` has nothing to attach to. The symbols are drawn
in an overlay layer appended to the SVG root, so nothing in the drawing changes.

After an update of a mounted diagram (`excaliplant:update`), a node that has a
status in the new scene shows that status, and the status set with `setStatus`
is dropped. Other nodes keep it and follow their node if it moved.
