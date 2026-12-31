# Move elements

`@grethel-labs/excaliplant/drag` lets people move the nodes and groups of a graph
diagram. The diagram does not change by itself: the host gets the new position,
stores it, and renders again with the [`positions`](#stored-positions) option.

```js
import { renderGraph } from "@grethel-labs/excaliplant";
import { mountDiagram } from "@grethel-labs/excaliplant/live";
import { enableDrag } from "@grethel-labs/excaliplant/drag";

const data = {
  version: 1,
  nodes: [{ id: "internet" }, { id: "router" }, { id: "nas" }],
  edges: [{ from: "internet", to: "router" }],
};
const first = await renderGraph(data);
const diagram = mountDiagram(document.querySelector("#map"), first);
let positions = {};
let layout = first.layout;

const stop = enableDrag(diagram.svg, { grid: 10 });

diagram.svg.addEventListener("excaliplant:move", async ({ detail }) => {
  positions = { ...positions, ...detail.positions };
  const rendering = renderGraph(data, { positions, previousLayout: layout });
  if (await diagram.update(rendering)) ({ layout } = await rendering);
  // Store `positions` and `layout` with the diagram.
});
```

Somebody can move the next element while the host still renders. Give the
promise to `update()`, not the finished result: then a render that ends late
[never replaces a newer one](live.md#overlapping-updates). `update()` resolves to
`true` only for a result that was shown, and `layout` belongs to that one.

The function works on an SVG rendered with `interactive: true`, which
`mountDiagram()` always does. It is a [feature function](live.md#update-event)
like `bindHooks()`. Only graph diagrams have positions. In others, such as
sequence diagrams, nothing can be moved.

## API

```ts
type DragOptions = {
  grid?: number;
  canMove?: (id: string, kind: "node" | "group") => boolean;
  hold?: number;
};

function enableDrag(svg: SVGSVGElement, options?: DragOptions): () => void;
```

- The returned function cancels a running move and removes everything that was
  added: listeners, marks and attributes. Call it when the mode ends.
  `destroy()` of a [mounted diagram](live.md) does it too. An element that has
  the focus keeps its tab stop, name and role until the focus leaves it, so that
  a binding that follows keeps the focus.
- A second call on the same SVG replaces the first one.
- `grid` puts the upper left corner of what is moved on a grid with this
  distance, counted from the origin of the drawing. Without it nothing snaps.
- `canMove()` says what can be moved. It is asked for every node and group when
  moving is enabled and after each update, and again when a move starts.
  Dragging a node that cannot move moves its group, if that can. A call that
  throws or returns a promise answers no, and the first error is reported with
  `reportError()`.
- `hold` is how long a dropped element waits for the update of the host, in
  milliseconds. The default is 3000.

## The event

A finished move sends one `CustomEvent` named `excaliplant:move` to the SVG. It
bubbles and is cancelable. A cancelled move, and one that ends where it began,
send nothing.

| Field       | Meaning                                                                      |
| ----------- | ---------------------------------------------------------------------------- |
| `id`        | The moved node or group.                                                     |
| `kind`      | `"node"` or `"group"`.                                                       |
| `position`  | `{ x, y }` where it was dropped.                                             |
| `previous`  | `{ x, y }` where it was before.                                              |
| `positions` | Everything to store, by ID. Merge it into what is stored, as in the example. |

`positions` contains the moved element. For a group it also contains the nodes
and groups inside that already have a position of their own, because those would
stay behind otherwise. That includes what a [collapsed group](#collapsed-groups)
hides.

After the drop the element stays where it is, so nothing jumps while the host
renders. The wait ends with the first update that draws the element somewhere
else than before. An update that still has it at the old place does not end it.
If no such update comes within `hold`, the element goes back. If a listener calls
`preventDefault()`, it goes back at once.

## Stored positions

Pass the stored positions to `render()` or `renderGraph()` as `positions`. In
[graph data](graph-data.md) a node or group can also carry its `position` itself.
If both name an element, the option wins.

```js
await renderGraph(data, { positions: { router: { x: 240, y: 80 } } });
```

- A position is the upper left corner of the node, or of the frame of the group,
  in the coordinates of the scene. That is where the element is drawn, whatever
  else changes, also after the diagram has grown to the left or top. Negative
  numbers are fine. Values are limited to ±100000.
- A group takes its content along, except for what has a position of its own.
- Everything without a position keeps its place or makes way. Two elements with
  positions that overlap are drawn that way, because both were asked for. The
  same goes for two groups: their content stays where it is in each of them.
- In rare cases there is no room to make way. The element then stays below the one
  with the position, and a diagnostic names it.
- A node keeps its group. If it is dragged out of it, a group with a position
  stays where it is, and the node lies outside. A group without one can move or
  grow with the node. Changing the group itself is up to the host, with `parent`.
- Edges are routed again around the elements.
- Pass `previousLayout` too, and store `result.layout` next to the positions. They
  answer different questions: `positions` says what people have chosen,
  `previousLayout` keeps [the rest where it was](../README.md#stable-layout).
  **Without `previousLayout` a move can also shift elements that have no
  position.** Every render then starts from the layout of the diagram without
  positions, so what made way for an earlier move goes back, and nodes that were
  added since can change it.
- To give an element back to the layout, remove its entry. With `previousLayout`
  it stays where it is until something needs the room.
- IDs that the diagram does not have and entries without usable numbers are left
  out, with a diagnostic, and so is the whole option in diagrams without a graph
  layout. An invalid `position` in graph data is an error, like any other field
  there.

## Collapsed groups

Positions and [collapsed groups](groups.md) work together. Pass all three options
to every render: `collapsed`, `positions` and `previousLayout`.

- Positions of elements that a collapsed group hides have no effect and give no
  diagnostic. Keep them: they count again when the group is expanded.
- A position of a group is the upper left corner of what is drawn, collapsed or
  not. So the corner stays where it is when the group is expanded or collapsed.
- Moving a collapsed group moves the hidden positions by the same way as its
  corner. The event has the new ones in `positions`, at any depth, also if the
  collapsed group is inside the one that is moved. After expanding, everything is
  where it was in the group. Elements without a position come along through
  `previousLayout`.
- A collapsed group without a position can make way for something else. If it hides
  elements with positions, it is expanded around those, not where it went.
- Without `previousLayout`, and in a diagram that was never shown expanded, nobody
  knows where the hidden positions are in the group. If the group has no position
  of its own yet, moving it then puts them into its upper left part, with their
  distances to each other.
- The control of a group never starts a move, whichever of `enableGroups()` and
  `enableDrag()` was called first.

## A picture that keeps still

The picture starts at the first thing it shows. If the element that is furthest
to the left or top is moved, the picture gets larger or smaller on that side, and
everything shifts on the page. The coordinates stay the same. To keep everything
still, give the SVG a view of its own and move it by the same distance:

```js
const { svg } = diagram;
const { x, y, width, height } = svg.viewBox.baseVal;
const view = { x, y, width, height };
const size = { width: svg.getAttribute("width"), height: svg.getAttribute("height") };
// Where the picture has the origin of the drawing.
const origin = () =>
  svg.querySelector("[data-excaliplant-kind]").parentNode.transform.baseVal[0].matrix;
let last = { x: origin().e, y: origin().f };

svg.addEventListener("excaliplant:update", () => {
  const next = { x: origin().e, y: origin().f };
  view.x += next.x - last.x;
  view.y += next.y - last.y;
  last = next;
  svg.setAttribute("width", size.width);
  svg.setAttribute("height", size.height);
  svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
});
```

A host with zoom and pan has such a view already.

## How people move

| Input    | Start                       | Drop               | Cancel                             |
| -------- | --------------------------- | ------------------ | ---------------------------------- |
| Mouse    | press and move              | release            | `Escape`                           |
| Touch    | the same with one finger    | lift the finger    |                                    |
| Keyboard | an arrow key on the element | `Enter` or `Space` | `Escape`, or moving the focus away |

- An arrow key moves by 10 units, or to the next grid line. With `Shift` it is
  five times as far.
- A window that loses focus and a pointer that the browser takes away cancel too.
- Where nodes and groups are nested, the innermost one is meant. A group is
  dragged anywhere inside its frame where none of its nodes is, but not by an edge
  that crosses it.
- While something is moved, it has a dashed frame and a dotted one marks where it
  came from. The content of a group, status symbols, badges and a
  [highlighted path](path.md) go along. The lines of its edges follow roughly:
  the next render draws the real route.
- If the picture shows the whole diagram, a dragged element can leave it. A host
  that shows a part of the diagram keeps its clipped view.
- What is dragged lies above everything else. A picture of it is drawn there, and
  the primitives themselves are invisible (`opacity` in their style) until the drop.
- If the host zooms or pans during a drag by changing the `viewBox`, the size, the
  style or the class of the SVG, or by scrolling, the element stays under the
  pointer. After another change, such as a CSS transform on a parent, it follows
  with the next movement.
- Pressing another mouse button during a drag changes nothing.
- An update during a move does not stop it, unless the element is gone or
  `canMove()` refuses it now.

## Clicks, hooks and links

A press without movement stays a click, and [hooks](hooks.md) and links work as
before. A movement of a few pixels still counts as a click. The click at the end
of a drag is swallowed, also if a listener of the event ends or replaces the
binding.

`Enter` and `Space` go to hooks and links unless they drop something.

A pointer press on something movable is marked with `preventDefault()`. A host that
pans the diagram by dragging should leave such events alone
(`event.defaultPrevented`). A touch that starts there does not scroll the page. A
touch beside it does.

Moving and [connecting](connect.md) use the same gestures, so enable one at a
time and call the cleanup of the other first.

## Keyboard and screen readers

Every movable node and group gets one tab stop. One that already has it, from a
hook, a link or the host, keeps it with its name and role. The others get
`tabindex="0"`, `role="button"` and an `aria-label` with their text. A
`role="status"` element next to the SVG says, in English, where the element is and
whether it was dropped, refused or cancelled.
