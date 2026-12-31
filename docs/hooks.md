# Element hook specification

Element hooks are available from excaliplant 1.11.0. Nested hook metadata and
click forwarding are available from 1.12.0. This contract covers PlantUML input,
Excalidraw scene metadata and the inline SVG browser API. The
machine-readable [JSON Schema](hooks.schema.json) defines `sceneHook`,
`sceneElement` and `hookEventDetail` for consumers that validate JSON. Use the schema root for
scene metadata and `hooks.schema.json#/$defs/hookEventDetail` for serialized
event details. It uses [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12).

Use an author-supplied hook ID or class as an application identifier. Treat
additional metadata and event fields as extensible. Incompatible changes to
this contract follow excaliplant's [major release policy](releasing.md).

## PlantUML input

```text
@hook [#id] (alias:<target> | element:<target>) [.class ...] [click-from-children] [parent:#id] [click-mode:toggle|button]
@hook (#id | .class) (hover | click) <property> <value>
```

- Put the directives before the first diagram body line, or in the preamble
  of a `newpage` page. Bindings and styles apply to that page. In raw formats
  such as JSON and Ditaa, a line matching the binding grammar opens the
  preamble. Other leading lines are treated as diagram payload.
- A binding requires an ID, at least one class, or both. IDs are unique within a
  page. A class can be shared by several bindings. Names are case-sensitive,
  match `[A-Za-z_][A-Za-z0-9_-]{0,63}` and are stored without `#` or `.`.
  A binding accepts up to 32 distinct classes. Repeated classes are deduplicated
  in first-occurrence order. The `#` is optional on ID directives in PlantUML.
  The `click-from-children`, `parent:#id` and `click-mode` modifiers follow the
  class list and can appear in any order. A binding accepts each modifier once.
- `click-mode:toggle` selects or deselects the hook on each activation and is the
  default. `click-mode:button` triggers an action on each activation and shows
  the click style while the pointer or activation key is held down.
- `alias:` selects a graph node or a sequence participant by its PlantUML
  identifier, including the drawing primitives that make up its shape and
  caption. Sequence bindings include both the head and the footbox when drawn.
  Double-quote an alias containing spaces.
- `element:` selects one `elements[].id` in the rendered scene, including in
  diagram families with no alias support. To look up that ID, render with the
  same seed, diagram block and page. The IDs of nodes, groups, edges and
  sequence participants stay the same when other elements are added, removed or
  reordered, see [logical elements](#logical-elements). Other scene IDs can
  change with the drawing order.
- A drawing primitive can have one binding. When targets overlap, the first
  binding takes precedence and the entire later binding is skipped. Missing
  targets and overlaps are diagnosed at render time. Invalid parsed directives,
  duplicate IDs and style references to undeclared IDs or classes also produce diagnostics. With
  `strict: true`, hook diagnostics throw a `ParseError` with `code` set to
  `INVALID_HOOK` and the original 1-based source line. In other modes, valid
  bindings and style declarations remain usable after warnings.

```plantuml
@startuml
@hook #orders alias:orders .service .navigation click-mode:button
@hook alias:payments .service
@hook .service hover FontColor navy
@hook #orders click BackgroundColor gold
@tooltip alias:orders "Tracks orders after checkout"
component "Orders" as orders
component "Payments" as payments
orders --> payments
@enduml
```

### Connections and labels

Connections and their labels are separate drawing primitives. Look up the
connection shape and label in `result.excalidraw.elements` and bind their IDs
individually. A shared class lets one listener handle both. The
[logical element](#logical-elements) finds all primitives of one connection:

```js
const parts = result.excalidraw.elements.filter(
  ({ customData }) => customData?.excaliplantElement?.id === "orders->payments#1",
);
```

```text
@hook #dispatchLine element:<connection-id> .connection
@hook #dispatchLabel element:<label-id> .connection
```

### Tooltips

A primitive can have a tooltip and a hook. See the [element tooltip
specification](tooltips.md) for `@tooltip` syntax, examples and output behavior.

### Nested hooks

In a graph diagram, a bound node or node primitive inherits its closest bound
container as its parent. Use `parent:#id` on a binding to specify the parent
directly, including for connectors and diagram families without structural
hook nesting. The reference resolves to an author ID in the same page. It takes
priority over inferred nesting. An ambiguous container with multiple separate
primitive bindings requires an explicit parent reference to select one.

Hover applies to the hit hook. A click or keyboard activation also applies
to the hit hook by default. Add `click-from-children` on a parent to activate
that hook when a descendant hook is activated. The direct hook emits its click
event first. Enabled ancestors follow in order from the closest parent outwards,
including through any intermediate hooks that have forwarding disabled. Each
receiving hook uses its own click mode. Moving the pointer from a child
onto the visible area of its parent activates that parent's hover state.
Unbinding or removing the inline SVG during an event stops further forwarding.

```plantuml
@startuml
@hook #checkout alias:checkout click-from-children
@hook #orders alias:orders .service
package "Checkout" as checkout {
  component "Orders" as orders
}
@enduml
```

Missing explicit parents, self-references and cycles produce hook diagnostics.
In normal mode the affected hooks keep their direct interactions.

## Styles and precedence

`@hook`, `alias` and `element`, the state keywords, and property names are
case-insensitive. A colon between a property and value is optional. Colours use
excaliplant's normal PlantUML colour syntax and are normalized to hex or
`transparent`.

| PlantUML property                               | Scene field   | Effect                                                                  |
| ----------------------------------------------- | ------------- | ----------------------------------------------------------------------- |
| `BackgroundColor`                               | `fill`        | Shape fill                                                              |
| `LineColor`, `BorderColor`, `Color`             | `stroke`      | Shape outline or connector colour                                       |
| `FontColor`                                     | `text`        | Text colour                                                             |
| `FontSize`                                      | `fontSize`    | Font size clamped to 6–72                                               |
| `LineThickness`, `BorderThickness`, `Thickness` | `strokeWidth` | Line width clamped to 0.5–12                                            |
| `LineStyle`, `BorderStyle`                      | `strokeStyle` | `solid`, `dashed` or `dotted`                                           |
| `RoundCorner`                                   | `rounded`     | A positive value rounds rectangle corners. Zero selects square corners. |

For each state, the renderer starts with the element's normal appearance and
overlays the corresponding theme role, `roles.hook-hover.*` or
`roles.hook-click.*`. Class styles overlay those defaults in binding order.
ID-specific styles overlay class styles. A later declaration of the same
property for a given ID or class and state takes precedence.

In the live view, selected toggles and held buttons display the click style.
Other hooks display their hover style while hovered and their normal appearance
on exit.
The existing diagram layout and pointer hit geometry remain fixed during
state changes. A larger font in an interaction state can extend past its
original label bounds.

## Excalidraw scene metadata

The `RenderResult.excalidraw` document and `.excalidraw` export expose this
object at `elements[].customData.excaliplantHook` on each targeted primitive.

| Field               | Meaning                                                                             |
| ------------------- | ----------------------------------------------------------------------------------- |
| `id`                | Optional author-supplied hook ID.                                                   |
| `classes`           | Optional nonempty list of author-supplied classes in binding order.                 |
| `name`              | Opaque grouping token shared by the primitives of one binding in the current scene. |
| `hover`             | Resolved style overrides for hover.                                                 |
| `click`             | Resolved style overrides for selected toggles and held buttons.                     |
| `clickMode`         | Optional `toggle` or `button`. Defaults to `toggle`.                                |
| `parent`            | Optional `name` of the nearest enclosing hook in the same scene.                    |
| `clickFromChildren` | Optional `true` enabling click forwarding from descendant hooks.                    |

Other fields in `customData` remain available. A host that uses Excalidraw
directly implements pointer input and state rendering through its own viewer.

## Logical elements

Every primitive of a node, group or edge names it at
`elements[].customData.excaliplantElement`. This covers shapes, captions, edge
labels and drawn arrowheads, with or without a hook.

| Field        | Meaning                                                                |
| ------------ | ---------------------------------------------------------------------- |
| `kind`       | `node`, `group` for a container, or `edge`.                            |
| `id`         | ID of the element, see below.                                          |
| `from`, `to` | Edges only: IDs of the nodes or groups at both ends, as in the source. |
| `hidden`     | [Collapsed groups](groups.md) only: number of hidden nodes and groups. |
| `count`      | Edges only: number of edges that a collapsed group merges into one.    |

- A node or group has its PlantUML alias as ID, or its name when it has no
  alias. Nodes and groups share one set of IDs. Edge IDs are separate.
- An edge has the ID `<from>-><to>#<n>`, for example `orders->payments#1`. `n`
  counts the edges without an ID of their own from the same start to the same
  end in source order. The label is not part of the ID.
- An element without a name in the source is numbered within its neighbor. The
  first note at `orders` is `orders.note#1`. Chen attributes have IDs such as
  `PERSON.Name#1` and legacy activity decisions such as `Check.if#1`. Initial
  and final states have a fixed ID for each enclosing state.
- If two of these IDs would be equal, for example because an alias contains
  `->` or `#1`, the later one takes the next free number.
- Numbers follow the source. Inserting an edge before a parallel one, or a note
  before another note at the same node, moves the later numbers up, and removing
  one moves them down. An ID chosen by the author does not move, such as `N1` in
  `note "text" as N1`. PlantUML has no such ID for edges.
- Collapsing a group changes no ID. An edge to something hidden has the collapsed
  group in `from` or `to`, and merged edges have an ID such as `a->b#merged`.

Graph diagrams have this metadata: class, object, use case, component,
deployment, state, ArchiMate, Chen, DOT and legacy activity. In sequence
diagrams, participants are nodes, with their head, footbox and lifeline.

`elements[].id`, stroke seeds and `groupIds` of these primitives depend on the
render seed, block, page, logical element and part within the element. They do
not depend on other elements, apart from the numbers above. Titles, legends and other
primitives are numbered in drawing order. Scene IDs contain only letters,
digits, `_` and `-`. Their spelling is an implementation detail, so read the
metadata instead of parsing them.

IDs are repeated on every primitive. A diagram whose repeated IDs take more than
8 million characters plus 512 for each primitive throws a `LimitError`. Only
names of thousands of characters get there.

With `toSvg({ interactive: true })` the SVG group of each primitive has the
same data as attributes. The default SVG output does not contain them.

| Attribute                                      | Scene field  |
| ---------------------------------------------- | ------------ |
| `data-excaliplant-kind`                        | `kind`       |
| `data-excaliplant-key`                         | `id`         |
| `data-excaliplant-from`, `data-excaliplant-to` | `from`, `to` |
| `data-excaliplant-hidden`                      | `hidden`     |
| `data-excaliplant-count`                       | `count`      |

In graph diagrams the first primitive of each node and group also has
`data-excaliplant-position` with its `x y` in the scene, and in a group
`data-excaliplant-parent` with the ID of that group. The scene has them in
`customData.excaliplantPosition`. [Moving elements](drag.md) uses them.

The first primitive of a collapsed group, and of each line that ends at one
instead of a hidden element, names what it stands for in
`customData.excaliplantContent` and as JSON in `data-excaliplant-content`:
`{ own?, nodes?: [[id, name, state, text], …], edges?: [[id, from, to, at], …] }`.
`at` is the place of the edge among all edges of the expanded diagram, from 0.
Every hidden element appears once, so the size follows that of the source. Names,
statuses and `own`, which says that the group has a status itself, need
`liveStatus: true`. Values at the end of a node that are `null` are left out, and
a name that equals the ID is `null`. [Statuses](status.md#statuses-in-collapsed-groups)
and [paths](path.md#collapsed-groups) use it.

An ID with characters that XML cannot represent gives no attributes.

## Browser API

Render a document with `result.toSvg({ interactive: true })`, mount the markup
as inline SVG, then import the helpers from `@grethel-labs/excaliplant/hooks`.
Use the exported helpers and event payload as the public API. SVG element
structure and interaction markers are renderer implementation details, except
for the attributes of [logical elements](#logical-elements).

| Function                          | Contract                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bindHooks(svg)`                  | Enables pointer and keyboard interaction on the SVG and returns a cleanup function. Calling it twice on the same bound SVG returns the same cleanup. Cleanup unbinds events and restores the normal styles. |
| `onHook(svg, selector, listener)` | Subscribes to one author `#id` or `.class` and returns an unsubscribe function. The listener receives the custom DOM event. Call its unsubscribe independently of the SVG binding cleanup.                  |

Each interaction sends a DOM `CustomEvent` named `excaliplant:hook` with
`bubbles: true` and `cancelable: false`. Listeners receive the updated visual
state. The payload is `event.detail`.
Both helpers require a live inline SVG root. `onHook()` throws a `TypeError`
for a selector outside the `#id` and `.class` forms above.

```ts
type HookEventDetail = {
  id: string | undefined;
  classes: string[];
  type: "hover" | "click";
  active: boolean;
  elementId: string;
  sourceElementId?: string;
  clickMode?: "button";
};
```

- `id` is `undefined` for a class-only binding. JSON serialization omits that
  field. `classes` is an empty array for an ID-only binding.
- `type: "hover"` reports pointer entry (`active: true`) and exit
  (`active: false`). Movement between parts of one hook stays within the same
  hover state. Touch pointers can activate a hook by tapping it.
- Toggle clicks report selection (`active: true`) and deselection
  (`active: false`). Each toggle has independent selection state.
- A button emits one `type: "click"` event with `active: true` and
  `clickMode: "button"` per activation. Pointer release or cancellation clears
  the pressed style. Enter activates a focused hook on press and Space
  activates it on release. Ordinary SVG hyperlinks retain their navigation.
- `elementId` is the Excalidraw primitive ID that received the interaction. On
  a compound element the outline and caption can report different primitive
  IDs with the same hook ID and classes.
- A forwarded click names the receiving ancestor's representative primitive in
  `elementId` and the directly activated child primitive in `sourceElementId`.
  Forwarded clicks activate the ancestor and notify its listeners. Normal link
  navigation follows the directly activated SVG link.

A binding follows the [live updates](live.md) of a mounted diagram. Selection,
hover, held buttons and focus stay with a hook as long as it exists: one with an
ID is recognized by the ID, a class-only one by its primitives. If an update
removes the primitive under the pointer or gives it another hook, the hovered
hook reports `active: false`, also when the hook itself is gone. The hook that is
under the pointer then reports `active: true`. A removed hook that was selected
sends no click event.

```js
import { bindHooks, onHook } from "@grethel-labs/excaliplant/hooks";

const cleanUp = bindHooks(svg);
const stopOrders = onHook(svg, "#orders", ({ detail }) => {
  if (detail.type === "click" && detail.active) openOrders();
});
const stopServices = onHook(svg, ".service", ({ detail }) => {
  if (detail.type === "hover") setServiceHoverIndicator(detail.active);
});
```

The host supplies its own actions. PlantUML supplies identifiers and styles as
data. The default SVG output, SVG displayed as an image, and PNG provide static
renderings. Excalidraw exports carry the hook metadata for a compatible host.
