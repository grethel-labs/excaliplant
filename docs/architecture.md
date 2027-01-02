# Architecture

excaliplant turns PlantUML text into Excalidraw scenes. SVG and PNG are
rendered _from_ the Excalidraw scene, so all three outputs always agree.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pipeline-dark.png" />
  <img src="assets/pipeline.png" alt="excaliplant pipeline from PlantUML to Excalidraw, SVG and PNG" />
</picture>

## Pipeline

| Stage      | Code                                        | Responsibility                                                                                                                                                                                                                                                                                          |
| ---------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source     | `src/core/source.mjs`                       | Split `@startX … @endX` blocks, strip `'` and `/' '/` comments, split `newpage` pages.                                                                                                                                                                                                                  |
| Preprocess | `src/core/preprocess/`                      | Variables, macros, conditionals, loops, procedures, functions, builtins, `!include` via resolver, bundled C4/ArchiMate shims. Fully budgeted.                                                                                                                                                           |
| Resolve    | `src/core/registry.mjs`                     | Pick the module for the block. Dedicated starts (`@startjson`) map directly; `@startuml` uses each module's `detect` score, with `sequence` as fallback.                                                                                                                                                |
| Parse      | `src/diagrams/<kind>/`                      | Lines → model. Shared commands (`title`, `skinparam`, `<style>`, …) via `parseCommon`.                                                                                                                                                                                                                  |
| Theme      | `src/draw/theme.mjs`, `src/syntax/skin.mjs` | Start from a theme (`sketch`, `plain`, `hachure`, `mono`, `dark`, `blueprint`), apply `skinparam`/`<style>` overrides per role.                                                                                                                                                                         |
| Layout     | module + `src/layout/`                      | Geometry. Text is measured with real Excalifont advance widths.                                                                                                                                                                                                                                         |
| Draw       | module + `src/draw/`                        | Shapes and text on the `Canvas`; chrome (title, legend, …) is added by `decorate`.                                                                                                                                                                                                                      |
| Render     | `src/render/`                               | Excalidraw document, SVG via roughjs with the element seeds, PNG via resvg.                                                                                                                                                                                                                             |
| Browser    | `src/browser/`                              | Hook events on inline SVG, and [live updates](live.md) that render and patch only the changed elements of a mounted scene, [path highlighting](path.md), [connecting nodes](connect.md), [moving them](drag.md), [controls of groups](groups.md), and the [React component](react.md) over all of them. |

[Graph data](graph-data.md) (`renderGraph`) joins the pipeline after Parse. `src/diagrams/graph/data.mjs` checks the data and builds the same graph model, hooks and tooltips that parsing produces; `renderParsed` in `src/core/pipeline.mjs` then runs Theme, Layout, Draw and Render for both inputs.

## Diagram modules

```js
export default defineDiagram({
  kind: "example",
  title: "Example diagram",
  starts: ["uml"], // or a dedicated start like "example"
  detect: (lines) => score, // only needed for shared starts
  parse: (lines, ctx) => model, // model.meta = createMeta()
  layout: (model, ctx) => laidOut, // may be async
  draw: (laidOut, canvas, ctx) => {},
  snapshot: (laidOut, origin) => layout, // optional, for modules that understand previousLayout
  collapse: (model, options) => result, // optional, for modules with groups
});
```

Families:

- **Graph diagrams** (class, object, use case, component, deployment, state, ArchiMate, Chen, DOT, legacy activity) share `src/model/graph.mjs` and `src/diagrams/graph/` (declarations, links, notes, containers, ELK layout with hierarchy, shape drawing, edge labels).
- **Custom engines**: sequence (column/row table), activity (structured blocks with port-based orthogonal routing and swimlanes), timing, Gantt, chronology, nwdiag, salt, railroad (EBNF/regex), math box layout, ditaa grid tracing, chart.
- **Trees and data**: mind map / WBS (shared outline parser), files, JSON/YAML (linked tables).

## Keeping a layout

`layoutGraph` measures nodes and labels, then runs ELK. With `previousLayout` it
goes another way, because ELK cannot fix coordinates:

1. `src/model/layout_snapshot.mjs` writes `RenderResult.layout` and reads it
   back. A snapshot is untrusted input: only IDs that the diagram has are looked
   up, and one invalid value rejects it.
2. `src/diagrams/graph/arrange.mjs` puts the known nodes back, moves apart what
   overlaps now, and finds places for new nodes. Connected new nodes are laid out
   by ELK on their own and placed as one block. It works from the innermost
   groups outwards and does not depend on snapshots: callers say which nodes are
   held where, and `exact` marks positions that nothing may change.
3. `src/diagrams/graph/router.mjs` finds orthogonal routes for new edges and for
   those that no longer fit.

[Positions that people chose](drag.md#stored-positions) take the same way, with
`exact`. `src/diagrams/graph/pins.mjs` adds them to the snapshot, or to the layout
of the plain render if there is none. `src/model/positions.mjs` checks them.

Both choose by cost. `test/stable-layout-quality.test.mjs` adds up what makes a
drawing hard to read over many random edits: merged lines, crossings, covered
labels and titles, moved nodes and more. A new rule or another weight has to
show there, and one that does not is not worth its code.

The placement counts its work instead of measuring time (`ARRANGE_LIMITS`), so
the result does not depend on the machine. If it needs too much, or finds no
place or route, ELK lays out the whole diagram and a diagnostic says why.

Chosen positions have no such way back, so there the routes that were found stay.
The router finds the best ways it can, and measures how much work they need for
their length. Only when what is left is clearly too little for the edges that are
still missing, it searches less carefully. Edges that get nothing, or have no way
at all, become straight lines, marked with `direct` in the snapshot. Nothing is
searched for an unchanged input. When anything is different, these lines are tried
again at the end, with a small part of the work, so that a small change in a large
diagram stays fast.

## Rows

ELK puts elements without an order among themselves side by side, however many
there are. `src/diagrams/graph/rows.mjs` turns a line that got too long into rows,
between the first run of ELK and the drawing:

1. `row_lines.mjs` looks at the finished layout for such lines, group by group.
2. `row_block.mjs` and `row_cells.mjs` replace the elements of a line by one node of
   the size that the rows need, with a port for every shared lane.
3. ELK lays out the diagram with this node, so it still decides on everything
   else. Then the rows are put into their place.

All of this happens on a draft. Without a line that is too long, the result of ELK
is used as it is, so small diagrams do not change. Otherwise the rows have to beat
the layout without them: with a wanted ratio `t` of width to height (1 unless the
caller sets `aspectRatio`), `width / √t + height · √t` must be at least a tenth
smaller. The second layout is skipped when the rows already beat what the longest
line alone would take, and above 400 elements and connections, because ELK can
take many seconds for long lines. Of two attempts for a wanted ratio, the one that
fits into the smaller frame of that shape is used.

Lines share a lane only at the element that they have in common, called the hub,
and only when they look the same. A reader must be able to tell a crossing from a
branch. So the lanes of one hub run through a gap in the middle of the rows, and
those of two hubs along opposite sides. All elements belong to the first hub, and
the lanes of the second one are further out. Its lines cross those of the first hub
only in front of an element that has both. When the two cross on their way to the
rows, they swap sides if that helps. A third hub would break that, so
elements connected to one stay out of the rows. Every trunk that ELK lays out
carries the look of its lines and the names of the ports at both ends, because
blocks can lie in blocks and can be connected to each other.

`row_places.mjs` tells the placement of a stable layout which place of a grid is
free next, and which way a new line takes to the lane of its row. It works with
the sizes of the elements, since a new one can be larger than the others.

## Collapsed groups

Collapsing changes the model between Parse and Layout, so layout and drawing only
see an ordinary graph. `src/core/collapse.mjs` checks the option and leaves out
hooks, tooltips, statuses and badges of hidden elements.
`src/diagrams/graph/collapse.mjs` gives every element its ID first and then takes
the content out of the model, and `merged_edges.mjs` leads the edges to the
collapsed group. `src/diagrams/graph/content.mjs` names what is hidden for the browser
modules. `src/model/collapsed_layout.mjs` moves the arrangement of the
content into and out of the layout snapshot.

## Canvas and themes

`Canvas` is the single producer of Excalidraw elements (`rect`, `ellipse`,
`diamond`, `line`, `arrow`, `text`, `richText`, `group`). Arrowheads that
Excalidraw lacks (UML cross, socket, crow's-foot variants) are drawn as extra
primitives. Themes map semantic roles (`class`, `note`, `edge`, `participant`,
…) to fills, strokes and text colours, so styling is uniform across diagram
types.

## Determinism and safety

- Element ids and stroke seeds derive from `stableHash32(seed|block|page)`.
  Primitives of a node, group or edge add their logical element
  (`src/model/identity.mjs`) and part number, so unrelated changes do not affect
  them. Draw them inside `Canvas.withElement()`, and put optional parts inside
  `Canvas.withPart()`. Everything else is numbered in drawing order.
- `DEFAULT_LIMITS` bounds input size, lines, preprocessor work, nodes, edges, elements and raster size.
- SVG output escapes every string and validates every colour; links are restricted to `http(s)` and `mailto`.
