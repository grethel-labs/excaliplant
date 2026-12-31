# Live updates

`@grethel-labs/excaliplant/live` shows a diagram in a page and updates it in
place. An update touches only the SVG nodes of elements that look different,
were added, removed or reordered. The page keeps the same SVG element.

```js
import { render } from "@grethel-labs/excaliplant";
import { mountDiagram } from "@grethel-labs/excaliplant/live";

const diagram = mountDiagram(document.querySelector("#map"), await render(source), {
  fontUrl: "/fonts/Excalifont-Regular.woff2",
});
await diagram.update(render(changedSource));
diagram.destroy();
```

The entry contains no layout engine. A host can render on a server or in a
worker and pass the Excalidraw document, `result.excalidraw`, instead of the
render result.

## API

```ts
type Scene = ExcalidrawDocument | { excalidraw: ExcalidrawDocument }; // a RenderResult fits
type MountOptions = {
  padding?: number;
  background?: string;
  embedFont?: boolean;
  fontUrl?: string;
};
type SceneDiff = { added: string[]; removed: string[]; changed: string[]; moved: string[] };

function mountDiagram(
  container: Element | ShadowRoot,
  result: Scene,
  options?: MountOptions,
): {
  svg: SVGSVGElement;
  update(result: Scene | PromiseLike<Scene>): Promise<boolean>;
  destroy(): void;
};
function diffScenes(previous: Scene, next: Scene): SceneDiff;
```

- `mountDiagram()` appends an interactive SVG to the container and leaves its
  other content alone. The options are those of `toSvg()` and apply to every
  update. [Hooks](hooks.md) are bound. Use `onHook(diagram.svg, …)` to listen.
- Every diagram brings its own font and styles, so a page can show several. With
  many diagrams, `fontUrl` saves a copy of the font in each of them.
- Browsers load no fonts from styles in a shadow tree. For a container in one,
  the font is added to the head of the page once and stays there.
- The font and text styles are inline `<style>` elements. A content security
  policy that blocks inline styles makes the text fall back to another font.
- `update()` shows a result before it returns, and a promise as soon as it
  resolves. See [overlapping updates](#overlapping-updates).
- `destroy()` removes the SVG, unbinds its hooks and ends
  [`enableConnect()`](connect.md), [`enableDrag()`](drag.md) and
  [`enableGroups()`](groups.md) on it. Clean up your own feature functions and
  subscriptions as well.
- `diffScenes()` compares two scenes by `elements[].id` and works without a DOM.
  It returns scene IDs. `changed` contains every element with different data, also
  if it looks the same. `moved` is a smallest set of elements whose move gives the
  new drawing order.

## What stays

- Selection, hover and held buttons of hooks, focus, and listeners and attributes
  that a host adds to the group of a primitive, for as long as the primitive
  exists. Its nodes are changed in place.
- If the focused primitive disappears, focus goes to another control of the same
  node, group or edge.
- `width`, `height` and `viewBox` of the SVG, once a host has changed them. A
  host that zooms the diagram decides how to react to a new size.

A primitive that gets or loses a link can be drawn again as a new node. A click
can get lost when the pressed primitive itself moves in the drawing order or gets
a link between press and release.

Render updates of graph diagrams with the
[layout of the last result](../README.md#stable-layout), so that the existing
elements stay where they are and only what is new gets drawn:

```js
let result = await render(source);
const diagram = mountDiagram(container, result);

result = await render(changedSource, { previousLayout: result.layout });
await diagram.update(result);
```

The coordinates of the scene stay too (`result.layout.origin`), but the picture
starts at the first thing that it shows. When something new lies above or to the
left of everything else, the whole picture moves down or to the right on the
page. A host with its own zoom moves its `viewBox` by the same distance:

```js
// The parent of all primitives has the coordinates of the scene.
const place = () => svg.querySelector("[data-excaliplant-kind]").parentNode.getCTM();
const before = place();
await diagram.update(result);
const after = place();
view.x += (after.e - before.e) / after.a;
view.y += (after.f - before.f) / after.d;
svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
```

Without `previousLayout` the scene always starts at the top left. When such a
diagram grows to the left or top, all coordinates change, so all primitives count
as changed. They stay the same nodes and keep their state, but the update takes
longer than drawing the diagram again. The
[performance notes](performance.md#live-updates) have numbers.

## Overlapping updates

`update()` can be called while an earlier render is still running. A result that
arrives after a later one was shown is dropped, so the last call wins. Its
promise resolves to `false`, and to `true` for a result that was shown.

If a render fails or a scene cannot be drawn, the promise rejects and the diagram
stays as it is. After `destroy()`, updates do nothing and resolve to `false`.

## Update event

After an update that changed something, the SVG gets a `CustomEvent` named
`excaliplant:update`. It does not bubble. `event.detail` is a `SceneDiff` of the
drawn elements, where `changed` lists only those that look different. All four
lists can be empty when just the size, position or background changed. Hooks are
already up to date at this point.

A feature function takes the SVG and returns its cleanup. It listens on the SVG,
not on primitives, and refreshes what it has added:

```js
function highlightOffline(svg, isOffline) {
  const refresh = () => {
    for (const node of svg.querySelectorAll('[data-excaliplant-kind="node"]')) {
      node.classList.toggle("offline", isOffline(node.dataset.excaliplantKey));
    }
  };
  refresh();
  svg.addEventListener("excaliplant:update", refresh);
  return () => svg.removeEventListener("excaliplant:update", refresh);
}
```

- Find primitives by the attributes of [logical elements](hooks.md#logical-elements).
  New primitives come without anything a feature has added before.
- Add classes and attributes to these groups, but do not change the attributes
  and nodes of the rendering.
- Append your own nodes, such as badges, to the SVG root and not to a primitive.
- A listener may call `update()`. It takes effect when all listeners have run.

`bindHooks()` works the same way.
