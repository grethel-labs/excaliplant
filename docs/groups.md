# Collapse and expand groups

A large diagram becomes readable when groups can be closed. The render option
`collapsed` lists the groups that are drawn as one node with the number of
elements inside. `collapsible: true` draws a control before the title of every
group, and `enableGroups()` from `@grethel-labs/excaliplant/groups` makes these
controls usable in the browser.

```js
import { renderGraph } from "@grethel-labs/excaliplant";
import { mountDiagram } from "@grethel-labs/excaliplant/live";
import { enableGroups } from "@grethel-labs/excaliplant/groups";

const data = {
  version: 1,
  nodes: [
    { id: "internet" },
    { id: "office", label: "Office" },
    { id: "router", parent: "office" },
    { id: "nas", parent: "office" },
  ],
  edges: [
    { from: "internet", to: "router" },
    { from: "internet", to: "nas" },
  ],
};
const collapsed = new Set(["office"]);
let layout = null;
const draw = async () => {
  const options = { collapsed: [...collapsed], collapsible: true, previousLayout: layout };
  const result = await renderGraph(data, options);
  layout = result.layout;
  return result;
};

const diagram = mountDiagram(document.querySelector("#map"), await draw());
enableGroups(diagram.svg);
diagram.svg.addEventListener("excaliplant:toggle-group", ({ detail }) => {
  if (detail.collapsed) collapsed.add(detail.id);
  else collapsed.delete(detail.id);
  diagram.update(draw());
});
```

The state belongs to the host: the library never changes the list. Store it with
the diagram, also together with `layout`.

## Render options

| Option        | Type       | Meaning                                                     |
| ------------- | ---------- | ----------------------------------------------------------- |
| `collapsed`   | `string[]` | [IDs](hooks.md#logical-elements) of the groups to collapse. |
| `collapsible` | `boolean`  | Draw a control before the title of every group.             |

- They work for `render()`, `renderAll()`, `renderPlantUml()` and
  `renderGraph()`, in every graph diagram: packages, nodes, frames, composite
  states, C4 boundaries, DOT clusters and groups of graph data. Diagram types
  without groups ignore `collapsible`, and report `collapsed` with a diagnostic.
- An ID that is no group of the diagram gives one diagnostic, and the rest of the
  list counts. One list can serve all `newpage` pages, and with `renderAll()` all
  blocks: only IDs that are a group on none of them are reported. A value that is not an array of strings, or has more entries than
  `limits.maxNodes`, is ignored with a diagnostic. Neither stops a strict render.
- A group with nothing to see inside stays as it is and gets no control. The
  regions of a composite state cannot be collapsed on their own.
- Without the options the output does not change.

## What a collapsed group looks like

A collapsed group is a node with the title, the symbol and the colours of the
group. The number beside the title counts the nodes and groups inside, at any
depth. With `collapsible: true` the control stands before the title: a frame with
a minus when the group is expanded, and with a plus when it is collapsed. Title
and layout make room for it, so it covers neither the title nor a status.

In the scene the group keeps its ID and `kind: "group"` and has the number as
`hidden`, see [logical elements](hooks.md#logical-elements).

**Nested groups.** Collapsing a group hides the groups inside. An inner group
keeps its own state: as long as its ID stays in `collapsed`, it is still
collapsed when the outer one is expanded.

## Edges

An edge to something hidden ends at the collapsed group. Edges within the group,
and between the group and its own content, are not drawn.

- An edge that is alone between two ends in its direction keeps its ID, label,
  line style, hook and tooltip. Its `from` and `to` name what is drawn at its ends.
- Several of them become one line. Edges `a->b` and `b<-a` have the same
  direction. Lines without heads and lines with two heads are merged separately.
- Only edges that end somewhere else because of a collapsed group are merged.
  Edges that the source has at the group itself, and those between visible nodes,
  stay as they are.
- A merged line shows its number, such as `×3`, after the label if all have the
  same one. Heads, line style, width and colour are kept if all agree. If not,
  the line is solid, has the normal width and colour and the usual arrowhead.
  Labels that differ and labels at the ends of the edges are not shown.
- Notes on the links (`note on link`) follow below the number, three at most. If
  there are more, `(+2)` says how many are missing.
- Its ID is `<from>-><to>#merged`, with `--` for lines without heads and `<->` for
  two heads, and its scene metadata has the number as `count`. It has no hook and
  no tooltip, because those of its parts may contradict each other.

The IDs of all other nodes and edges are the same as in the expanded diagram,
including the numbers of parallel edges.

## Hooks, tooltips, statuses and badges

What belongs to a hidden element is not drawn, and gives no diagnostic. It is back
when the group is expanded. Hooks, tooltips, statuses and badges of the group
itself stay.

A hook or tooltip for `element:<id>` can name a part that is only drawn while a
group is collapsed, such as the number or a merged line. While the group is
expanded, that part is missing: this gives a diagnostic, and an error with
`strict`. Use the alias of the group instead, or add such a directive only while
the group is in `collapsed`.

A collapsed group without a status of its own shows the worst one inside. The
order is `error`, `warning`, `unknown`, `busy`, `off`, `ok`. The text of the status
names the element: `NAS: disk full (+2)` means that two more are in the same
state. A status of the group itself always wins. Statuses that a host sets with
[`setStatus()`](status.md#statuses-in-collapsed-groups) on hidden elements count
in the same way, and a [highlighted path](path.md#collapsed-groups) leads through
the group.

## Layout

With [`previousLayout`](../README.md#stable-layout) the surroundings stay in place.
A collapsed group shrinks to the place of its title, and an expanded one gets its
content back, moved with the group. Neighbours only move
when they would overlap.

Usually the drawing is the same as before. In some diagrams a detail stays
different after collapsing and expanding: a title that made room for a line keeps
its new position, a group that a wide collapsed node made wider keeps the width, or
a connection keeps a new route.

`result.layout` also holds the arrangement inside collapsed groups. It
is plain JSON, contains only elements of the diagram, and does not grow with
repeated use. A diagram that is collapsed from its first render on has no such
arrangement, so expanding finds a new one.

[Chosen positions](drag.md#collapsed-groups) of hidden elements count again when
their group is expanded.

## Browser API

```ts
type GroupsOptions = {
  label?: (group: { id: string; title: string; collapsed: boolean; hidden: number }) => string;
};

function enableGroups(svg: SVGSVGElement, options?: GroupsOptions): () => void;
```

It needs an SVG rendered with `collapsible: true` and `interactive: true`.
`mountDiagram()` always does the second. The returned function removes everything
that was added. `destroy()` of a [mounted diagram](live.md) does it too. A second
call on the same SVG replaces the first one.

Each use of a control sends one `CustomEvent` named `excaliplant:toggle-group` to
the SVG. It bubbles, is cancelable, and has `detail: { id, collapsed }`, where
`collapsed` is the wanted state. Nothing in the diagram changes before the host
renders again.

- Every control is a button with a tab stop, `aria-expanded` and the title of the
  group as its name, followed by the number of hidden elements when it is
  collapsed. `label()` returns another name. Enter and Space use it.
- After an update the keyboard focus is still on the control.
- A small control reacts to an area of 24 by 24 CSS pixels, and 40 by 40 for
  touch, where that is free.
- A click or a key on a control is only for the control. [Hooks](hooks.md) and links
  of the group, [`enableConnect()`](connect.md) and [`enableDrag()`](drag.md) do not react. The press is
  marked with `preventDefault()`: a host that drags or pans should leave such
  events alone (`event.defaultPrevented`).

Without `enableGroups()` the control in an SVG rendered with `interactive: true` is
an image with the text `Expanded` or `Collapsed, 3 hidden`, not a button. Other SVG
files, PNG and `.excalidraw` files show the drawing without such a text. Use
`collapsed` without `collapsible` for a static picture.
