# Highlight a path

`@grethel-labs/excaliplant/path` shows which way something takes through a
diagram, and where it stops. `highlightPath()` emphasizes the nodes and edges of
a path and dims the rest. `findPath()` finds a shortest path for hosts that have
none of their own.

```js
import { renderGraph } from "@grethel-labs/excaliplant";
import { mountDiagram } from "@grethel-labs/excaliplant/live";
import { findPath, highlightPath } from "@grethel-labs/excaliplant/path";

const result = await renderGraph(data);
const diagram = mountDiagram(document.querySelector("#map"), result);

const path = findPath(result, "internet", "db"); // { nodes, edges } or null
const clear = highlightPath(diagram.svg, {
  ...path,
  states: { "core->sw1#1": "failed", sw1: "unknown" },
});
clear.missing; // what the diagram does not have, see below
clear(); // remove the highlight
```

The function works on an SVG rendered with `interactive: true`, which
`mountDiagram()` always does. It is a [feature function](live.md#update-event)
like `bindHooks()`: it listens on the SVG, follows `excaliplant:update` and
changes no markup of the drawing.

## API

```ts
type PathState = "ok" | "failed" | "unknown";
type PathInput = {
  nodes?: string[];
  edges?: string[];
  states?: Record<string, PathState>;
};
type MissingStep =
  { kind: "node" | "edge"; id: string } | { kind: "step"; from: string; to: string };
type PathHandle = (() => void) & { readonly missing: MissingStep[] };
type PathOptions = {
  flow?: boolean;
  dim?: number;
  colors?: { path?: Colors; ok?: Colors; failed?: Colors; unknown?: Colors };
};
type Colors = { fill?: string; stroke?: string; text?: string };

function highlightPath(svg: SVGSVGElement, path: PathInput, options?: PathOptions): PathHandle;
function findPath(
  scene: Scene, // a RenderResult or its Excalidraw document
  from: string,
  to: string,
  options?: { directed?: boolean },
): { nodes: string[]; edges: string[] } | null;
```

## What a path is

- `nodes` are IDs of nodes or groups in the order of the path. Between two of
  them the first edge that links them is highlighted. An edge counts in both
  directions: a link drawn from B to A is a link between A and B. The edge drawn
  in the direction of the path wins over one drawn against it. Of several
  parallel edges the first in drawing order wins.
- `edges` are edge IDs, either `<from>-><to>#<n>` or the ID an author gave. An
  edge between two consecutive nodes is used there, which chooses between
  parallel edges. Any other edge is highlighted together with its two ends.
- A path keeps its IDs when groups are [collapsed](#collapsed-groups).
- `states` is keyed by node, group or edge ID. An ID that names both a node and
  an edge applies to both. A step without a state is only emphasized.
- IDs are the [stable IDs](hooks.md#logical-elements) of the diagram. IDs and
  states may be anything, even `__proto__`. Wrong types and more than 10000
  nodes, edges or states throw a `TypeError`.

`highlightPath(svg, null)` removes the current highlight and shows none, so the
result of `findPath()` can be passed on as it is.

Only nodes, groups and edges have IDs. The messages of sequence diagrams carry
no metadata, so they cannot be part of a path.

## Missing elements

Unknown IDs never throw and never stop the rest of the path from showing.
Elements that a collapsed group hides are not missing. `missing` lists them, each once, in the order they are met:

- `{ kind: "node", id }`: no node or group has this ID.
- `{ kind: "edge", id }`: no edge has this ID.
- `{ kind: "step", from, to }`: both nodes exist, but no edge links them. The
  nodes are shown.

The handle is the cleanup function, like the one `bindHooks()` returns, so
`const clear = highlightPath(...)` is all a host needs to remember. `missing` is
a property of it that is read again each time, so it follows an update that
brings a node or removes it. If nothing of the path exists, nothing is dimmed.

The SVG gets a bubbling `CustomEvent` named `excaliplant:path` with
`detail: { active, missing }` when the highlight starts, when it is removed, and after an
update that changes `missing`.

A second call on the same SVG replaces the first one. The handle of the first
one does nothing afterwards.

## Collapsed groups

A path through hidden elements shows on what is drawn for them: a hidden node or
group on its [collapsed group](groups.md), an edge within the group on the group
too, and any other edge on the line that ends at the group, which can stand for
several. A host passes the same path whether a group is collapsed or expanded,
and the highlight changes with the update.

- The group and a merged line have the worst state of the steps they stand for:
  `failed`, then `unknown`, then `ok`, then none. As elsewhere, a state counts
  only if its element is in the path.
- A step uses an edge that ends at the named elements themselves, as in the
  expanded diagram. Only without one does a collapsed group in the path stand for
  what is inside, and the step uses an edge of something hidden.
- `missing` is the same as in the expanded diagram, unless the path names a
  collapsed group. Then a step that only exists while the group is collapsed is
  not missing.
- A path can also name what is drawn, for example `["internet", "office"]` or the
  ID of a merged line. This is only a path while the group is collapsed, unless
  an edge ends at the group itself.

`findPath()` searches the expanded diagram too, and returns the IDs of hidden
nodes and edges. So a way that does not exist inside the group is not found,
although lines lead to it and away from it. A collapsed group as `from` or `to`
stands for everything in it: the path starts or ends at the nearest element
there, and `nodes` has the ID of that element. In all other cases the result is
the one of the expanded diagram.

## How a step looks

A step is never told by colour alone.

| State     | Line                          | Node or group                 | Symbol                       |
| --------- | ----------------------------- | ----------------------------- | ---------------------------- |
| none      | solid underlay along the line | solid halo around the outline |                              |
| `ok`      | solid underlay                | solid halo                    | disc with a check mark       |
| `failed`  | underlay in long dashes       | dashed halo                   | disc with a cross            |
| `unknown` | underlay in dots              | dotted halo                   | diamond with a question mark |

- The underlay and the halo are copies of the drawn outline in an overlay layer,
  so they follow the hand-drawn geometry and change neither layout nor strokes.
  The overlay is appended to the SVG root and rebuilt after every update.
- A symbol on an edge sits on the line, away from its label. On a node it sits
  at the top left, on the outline of the shape (at 45 degrees on an ellipse or a
  cloud), where status symbols and badges of a node do not.
  The symbol has `role="img"` and an `aria-label` such as "Step failed".
- [Status symbols and badges](status.md) of a highlighted node stay above the
  halo. A symbol that `setStatus()` draws is dimmed together with its node.
- Everything else is dimmed to `dim` (default 0.25). A group that surrounds a
  highlighted node, judged by where it is drawn, is dimmed half as much, so that
  a server stays inside its room.
- Dimmed elements become nearly opaque, with all their primitives, such as shape
  and label, while they are hovered or have focus, and while a hook shows its
  hover or click variant on them. Highlighted
  elements are not dimmed, so hook states look as usual.
- Marks are attributes on the primitive groups that stay through updates:
  `data-excaliplant-path="step" | "context" | "dim"` and, on steps with a state,
  `data-excaliplant-path-state`. The overlay is
  `<g data-excaliplant-path-layer>`. A `<style>` inside it needs a content
  security policy that allows inline styles, like the font.

A diagram that is not shown (for example in a `display: none` container) has no
layout. It is dimmed at once and the underlays and symbols are drawn when it
becomes visible, which a `ResizeObserver` reports.

## Flow animation

`{ flow: true }` moves a line of dots along each highlighted edge that is not
`failed` or `unknown`, in the direction of the path. It is off by default and
stays off while the visitor prefers reduced motion. The preference is followed
while the highlight is shown.

## Colours

The colours come from the theme the diagram was drawn with. Four theme roles
have `fill`, `stroke` and `text` like the status roles:

| Role           | Used for                                         |
| -------------- | ------------------------------------------------ |
| `path`         | a step without a state, orange in the base theme |
| `path-ok`      | a step that works, green                         |
| `path-failed`  | a step that is broken, red                       |
| `path-unknown` | a step that is not known, violet                 |

`fill` is the underlay, halo and symbol, `stroke` is the ring around a symbol,
and `text` is the sign inside it. Every theme checks the contrast of the symbol
and the line against the canvas with `npm run themes`.

A render writes them to the interactive SVG as
`data-excaliplant-path-colors="path=<fill>,<stroke>,<text>;ok=…;failed=…;unknown=…"`
(six or eight digit hex colours, or `transparent`). They come from
`appState.excaliplantPathColors` of the scene, which diagrams with nodes and
edges have. A mounted diagram updates the attribute when a scene brings other
colours. A scene without them, for example one that was not made by excaliplant,
gets colour keywords that read on light and dark pages.
`options.colors` overrides single colours: `#rgb`, `#rrggbb`, `#rrggbbaa`,
`transparent` or `currentColor`. Other values throw a `TypeError`.

## Find a path

`findPath(scene, from, to, { directed })` works from the logical elements in
`customData.excaliplantElement` of a render result or its document. It does not
render, parse or need a DOM, so a server can call it.

- It returns `{ nodes, edges }` with the edge IDs chosen, ready for
  `highlightPath()`, or `null` for an unknown ID or when there is no way.
  From and to the same node it returns that node alone.
- Edges count in both directions. `directed: true` follows an edge only from its
  start to its end. Of parallel edges, one drawn in the direction of the path
  wins over one drawn against it, as in `highlightPath()`.
- It is a breadth first search, linear in nodes plus edges, and copes with
  cycles and self-loops. The result is always the same for the same scene: of
  several shortest paths, the one over edges that come first in the drawing
  order wins, and so does the first of parallel edges. In graph data the drawing
  order is the order of the data.
- A group is a node like any other. An edge that ends at a group links the
  group, not what it contains: a path from a gateway to the group "Server room"
  ends there. Give the content its own edges if a way is to lead into it.
- An edge that was not drawn, such as a hidden one, or whose end is not in the
  scene, does not exist.
