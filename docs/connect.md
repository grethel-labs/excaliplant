# Connect two objects

`@grethel-labs/excaliplant/connect` lets people pick two nodes or groups of a
diagram, for example to request a link between two systems. The diagram does not
change: the host gets the pair, adds the edge to its data and renders again.

```js
import { renderGraph } from "@grethel-labs/excaliplant";
import { mountDiagram } from "@grethel-labs/excaliplant/live";
import { enableConnect } from "@grethel-labs/excaliplant/connect";

const data = {
  version: 1,
  nodes: [{ id: "internet" }, { id: "router" }, { id: "nas" }],
  edges: [{ from: "internet", to: "router" }],
};
const diagram = mountDiagram(document.querySelector("#map"), await renderGraph(data));

const stop = enableConnect(diagram.svg, {
  canConnect: (from, to) => !data.edges.some((edge) => edge.from === from && edge.to === to),
});

diagram.svg.addEventListener("excaliplant:connect", ({ detail }) => {
  data.edges.push({ from: detail.from, to: detail.to });
  diagram.update(renderGraph(data));
});
```

The function works on an SVG rendered with `interactive: true`, which
`mountDiagram()` always does. It is a [feature function](live.md#update-event)
like `bindHooks()`: it listens on the SVG and follows `excaliplant:update`.
On an SVG without the interactive attributes there is nothing to pick.

## API

```ts
type ConnectOptions = {
  canConnect?: (from: string, to: string) => boolean;
  allowSelf?: boolean;
};

function enableConnect(svg: SVGSVGElement, options?: ConnectOptions): () => void;
```

- The returned function cancels a running action and removes everything that was
  added: listeners, marks and attributes. Call it when the mode ends.
  `destroy()` of a [mounted diagram](live.md) does it too. An element that has
  the focus keeps its tab stop, name and role until the focus leaves it, so that
  a binding that follows keeps the focus. Before you remove the
  SVG any other way, call it yourself, or the status element and listeners stay.
  Moving the SVG keeps it working.
- A second call on the same SVG replaces the first one.
- `from` and `to` are the [IDs](hooks.md#logical-elements) of nodes and groups.
  Edges cannot be picked.
- `canConnect()` marks the possible targets when the start is chosen, and after
  an update. It is asked once more right before the event, so an answer that
  changed in between counts. It has to answer at once. A call that throws or
  returns a promise refuses the pair, and the first error of an action is
  reported with `reportError()`.
- `allowSelf` allows `from === to`. It is off by default.

## The event

A completed action sends one `CustomEvent` named `excaliplant:connect` to the
SVG. It bubbles, is cancelable, and has `detail: { from, to }`. A refused pair
and a cancelled action send nothing.

If a listener calls `preventDefault()`, the start stays chosen and the target is
marked as refused, like a pair that `canConnect()` refuses.

## How people connect

| Input    | Drag                                  | Two steps                                        |
| -------- | ------------------------------------- | ------------------------------------------------ |
| Mouse    | press on the start, release on target | click the start, then the target                 |
| Touch    | the same with a finger                | tap the start, then the target                   |
| Keyboard |                                       | Tab to the start, Enter or Space, then to target |

- Only the primary button and the primary pointer count. Clicks with Ctrl, Alt,
  Shift or Meta keep their usual meaning.
- A movement of a few pixels is still a click, and so is a drag that ends where
  it began.
- Where nodes and groups are nested, the innermost one is meant. A node counts
  everywhere inside its frame, also where nothing is painted. A group counts
  where none of its nodes is, but not on an edge that crosses it.
- A refused or missed target: after a drag to a refused target and after a
  refused click, the start stays chosen. A drag that ends beside every node
  cancels.
- Choosing the start a second time cancels, unless `allowSelf` is set.
- `Escape`, a click on the background of the diagram, a window that loses focus,
  and a pointer the browser takes away cancel. A click outside the diagram does
  not.

## Clicks, hooks and links

While connecting is enabled, **a click, tap, Enter or Space on a node or group is
for connecting**. [Hooks](hooks.md) on it do not report a click and do not change
their selection, and links do not navigate. Hover states, tooltips, edges and the
background behave as before. After cleanup everything does.

The click that ends a mouse, pen or touch action on a node or group is taken by
connecting even if a listener of the event, or `canConnect()`, ends or restarts
it right then. So a host can connect once and leave the mode:

```js
const stop = enableConnect(diagram.svg);
diagram.svg.addEventListener("excaliplant:connect", stop, { once: true });
```

To switch between this and another mode that uses clicks or drags, such as
[moving elements](drag.md), call the
cleanup of one before you enable the other:

```js
let stop = null;
toggle.onchange = () => {
  stop?.();
  stop = toggle.checked ? enableConnect(diagram.svg) : null;
};
```

A pointer press on a node or group is marked with `preventDefault()`. A host that
pans or zooms the diagram by dragging should leave such events alone
(`event.defaultPrevented`).

## Keyboard and screen readers

- Every node and group gets one tab stop. One that already has it, from a hook,
  a link or the host, keeps it with its name and role. The others get
  `tabindex="0"`, `role="button"` and an `aria-label` with their text. Bind hooks
  before you enable connecting, as `mountDiagram()` does. Hooks bound later keep
  the tab stops, names and roles they use when connecting ends.
- While the mouse or a finger is used, the node with keyboard focus is not the
  target. Once the keyboard is
  used again, it is.
- A `role="status"` element next to the SVG says, in English, where the
  connection starts and how many targets there are, when a pair is refused, when
  the action is cancelled and when it was requested. Focus on a node that is not
  a possible target says so.

## How the states look

Each state differs in shape, not only in colour.

| State                         | Mark                               |
| ----------------------------- | ---------------------------------- |
| the start                     | double line                        |
| a possible target             | dashed line                        |
| target under pointer or focus | thick line with a plus             |
| refused target under the same | dotted line with a slashed circle  |
| keyboard focus                | four corners                       |
| preview line                  | dashed, solid on a possible target |

The marks are drawn in a layer above the diagram,
`<g data-excaliplant-connect-layer>`, and leave the drawing as it is. The colours
are those of the [path roles](path.md#colours) of the theme: `path` for the start,
the preview and the focus, `path-ok` for targets and `path-failed` for refused
ones. A diagram without them gets colour keywords.

Browsers do not apply `touch-action` to parts of an SVG. A touch that starts on a
node or group is therefore claimed while connecting is enabled, and does not
scroll the page. A touch on the background scrolls as usual and keeps the chosen
start.

## Updates

After an update of a mounted diagram the marks follow their nodes, new nodes
become possible targets and focus stays. If the start was removed, the action is
cancelled.
