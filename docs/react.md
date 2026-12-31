# React component

`@grethel-labs/excaliplant/react` shows a diagram in a React application and
keeps it up to date with its props. It works with React 18 and 19, in
`StrictMode` and with server rendering.

```sh
npm install @grethel-labs/excaliplant react react-dom
```

React is an optional peer dependency: the rest of the package works without it.
The entry is a plain ES module, so it needs no build step of its own.

## Example

A network map. People move devices, connect them, close the office and see which
way the traffic takes. The component reports what they do and the application
decides.

```jsx
import { useState } from "react";
import { Excaliplant } from "@grethel-labs/excaliplant/react";

const network = {
  version: 1,
  title: "Office network",
  direction: "LR",
  nodes: [
    { id: "internet", label: "Internet", shape: "cloud" },
    { id: "office", label: "Office", shape: "package" },
    { id: "router", label: "Router", parent: "office", hook: "router" },
    { id: "nas", label: "NAS", parent: "office", shape: "database", hook: "nas" },
    { id: "printer", label: "Printer", parent: "office", hook: "printer" },
  ],
  edges: [
    { from: "internet", to: "router" },
    { from: "router", to: "nas" },
  ],
};

export function NetworkMap() {
  const [data, setData] = useState(network);
  const [positions, setPositions] = useState({});
  const [collapsed, setCollapsed] = useState([]);
  const [mode, setMode] = useState("drag");
  const [selected, setSelected] = useState(null);
  const [problem, setProblem] = useState(null);
  const [layoutVersion, setLayoutVersion] = useState(0);

  return (
    <>
      <button
        onClick={() => {
          setPositions({});
          setLayoutVersion((version) => version + 1);
        }}
      >
        Reset layout
      </button>
      <button onClick={() => setMode(mode === "drag" ? "connect" : "drag")}>
        {mode === "drag" ? "Connect devices" : "Move devices"}
      </button>
      <p role="alert">{problem}</p>
      <p>{selected ? `Selected: ${selected}` : "Click a device"}</p>
      <Excaliplant
        key={layoutVersion}
        label="Office network"
        style={{ overflow: "auto" }}
        graph={data}
        positions={positions}
        collapsed={collapsed}
        collapsible
        mode={mode}
        connectOptions={{
          canConnect: (from, to) => !data.edges.some((e) => e.from === from && e.to === to),
        }}
        statuses={{ nas: { state: "error", text: "Disk failed" } }}
        highlight={{ nodes: ["internet", "router", "nas"], states: { nas: "failed" } }}
        onRender={() => setProblem(null)}
        onError={(error) => setProblem(String(error))}
        onHook={({ id, type, active }) => type === "click" && setSelected(active ? id : null)}
        onMove={({ positions: moved }) => setPositions((all) => ({ ...all, ...moved }))}
        onConnect={({ from, to }) => setData((d) => ({ ...d, edges: [...d.edges, { from, to }] }))}
        onToggleGroup={({ id, collapsed: close }) =>
          setCollapsed((ids) => (close ? [...ids, id] : ids.filter((other) => other !== id)))
        }
      />
    </>
  );
}
```

## What to show

Give exactly one of these props.

| Prop     | Content                                                                          |
| -------- | -------------------------------------------------------------------------------- |
| `source` | PlantUML text. `options` are those of `render()`, also `block` and `include`.    |
| `graph`  | [Graph data](graph-data.md). `options` are those of `renderGraph()`.             |
| `result` | A finished render, or `null` while there is none. See [large maps](#large-maps). |

The options `positions`, `collapsed`, `previousLayout` and `collapsible` are not
part of `options`: the first two and `collapsible` are props, and the component
passes the layout itself.

`source`, `graph` and `result` can be `null`, which means that there is nothing
new to show, for example while data loads. The shown diagram stays as it is, and a
render for an earlier input that is still under way is dropped. Without a first
diagram the container is empty. To remove a diagram, do not render the component.

## Props

| Prop               | Type and meaning                                                               |
| ------------------ | ------------------------------------------------------------------------------ |
| `positions`        | Chosen [positions](drag.md#stored-positions).                                  |
| `collapsed`        | IDs of [collapsed groups](groups.md).                                          |
| `collapsible`      | Draw a control at every group and report its use.                              |
| `defaultLayout`    | A stored `layout`, used for the first render only.                             |
| `statuses`         | `{ [id]: { state, text? } \| null }`, [without a render](#statuses-and-path).  |
| `highlight`        | The path of [`highlightPath()`](path.md), without a render.                    |
| `highlightOptions` | Its options.                                                                   |
| `mode`             | `"drag"` or `"connect"`. Without it pointer and keyboard do neither.           |
| `dragOptions`      | `{ grid, hold, canMove }` of [`enableDrag()`](drag.md).                        |
| `connectOptions`   | `{ canConnect, allowSelf }` of [`enableConnect()`](connect.md).                |
| `groupsOptions`    | `{ label }` of [`enableGroups()`](groups.md).                                  |
| `mountOptions`     | `{ padding, background, embedFont, fontUrl }`, read at the first render.       |
| `label`            | Accessible name of the SVG. By default the title of the diagram, or `Diagram`. |

Every other attribute, such as `className`, `style`, `id`, `role` and
`aria-*`, goes to the `<div>` around the SVG. The SVG has `role="group"` and the
name from `label`.

| Callback        | Called with                                                         |
| --------------- | ------------------------------------------------------------------- |
| `onRender`      | `(result, diagram)` after a diagram is shown.                       |
| `onError`       | `(error)`, see [errors](#errors).                                   |
| `onHook`        | `(detail, event)` of [`excaliplant:hook`](hooks.md#browser-api).    |
| `onMove`        | `(detail, event)` of [`excaliplant:move`](drag.md#the-event).       |
| `onConnect`     | `(detail, event)` of [`excaliplant:connect`](connect.md#the-event). |
| `onToggleGroup` | `(detail, event)` of [`excaliplant:toggle-group`](groups.md).       |

`result.diagnostics` in `onRender` has the warnings of the render, and
`result.layout` the [layout](../README.md#stable-layout) to store.

`event` is the DOM event. To refuse a move or a connection, call
`event.preventDefault()` before the callback returns: the element goes back, or
the start stays chosen with the target marked as refused. A return value and a
later call have no effect. A toggle changes nothing by itself, so to refuse it,
leave `collapsed` as it is. [`excaliplant:path`](path.md#missing-elements) has no
prop, but bubbles to the container. For
[`excaliplant:update`](live.md#update-event) listen on `diagram.svg`.

```jsx
<Excaliplant
  graph={data}
  mode="drag"
  onMove={(detail, event) => {
    if (locked.has(detail.id)) return event.preventDefault();
    setPositions((all) => ({ ...all, ...detail.positions }));
  }}
/>
```

## The application owns the state

`positions` and `collapsed` are what you pass, and nothing else. The component
only reports: without `onMove` updating `positions`, a moved element goes back
after `dragOptions.hold`, and without `onToggleGroup` a control changes nothing.
The three lines for each are in the [example](#example). There is no
`defaultPositions` or `defaultCollapsed`.

The layout is different: the component passes the `layout` of the shown diagram as
`previousLayout` to the next render, so that existing elements stay where they are.
To keep it between visits, store `result.layout` in `onRender` and pass it as
`defaultLayout`.

### Reset the layout

Removing an entry of `positions` does not move the element back: it stays where it
is until something needs the room, because the last layout is passed on. To let
the layout engine place everything again, render without the old layout. Give the
component another `key`, remove the positions and, if you store a layout, stop
passing it as `defaultLayout`:

```jsx
<button
  onClick={() => {
    setPositions({});
    setStoredLayout(null);
    setLayoutVersion((version) => version + 1);
  }}
>
  Reset layout
</button>
<Excaliplant
  key={layoutVersion}
  graph={data}
  positions={positions}
  defaultLayout={storedLayout}
  onRender={(result) => setStoredLayout(result.layout)}
/>
```

The new component starts with an empty container, so the focus and the zoom of the
old diagram are gone. Another `key` is also the way to show a diagram that has
nothing to do with the last one.

## When it renders

A change of `source`, `graph`, `options`, `positions`, `collapsed` or
`collapsible`, or `statuses` appearing for the first time, renders again. Changing
a callback, `mode`, `label`, `highlight` or the content of `statuses` does not.

One render runs at a time. Props that change during a render are rendered
afterwards, only their last state, on top of the layout of what is shown then. An
older result never replaces a newer one. A diagram whose props change faster than
it renders still shows each finished render.

Props are compared **by value** for plain JSON data: arrays item by item, plain
objects key by key in any order, dates by their time. So a new but equal object,
such as `positions={{ ...stored }}` or `options={{ theme: "dark" }}`, does not
render. A key that is `undefined` is like a missing one. Do not change objects
that you have passed, as usual in React.

A function in `options`, such as `include`, can be inline: a new one does not
render, and the next render calls it. To render because it answers differently,
change another prop or the `key`.

Instances of classes, such as a `registry` of your own, and functions deeper
inside can only be compared by identity. So can inputs of more than one million
values, which count as changed every time. Keep them between renders, with
`useMemo` or outside of the component: together with an `onRender` that sets state,
a new instance each time renders without end. The component warns in the console,
once, after ten renders in a row for input that it could not compare.

A `result` is compared by identity of its document.

## Modes

`mode` is one prop, so that moving and connecting are never enabled together.
Changing it ends the one and starts the other. Controls of groups work in both.
[Hooks](hooks.md) are always bound; while connecting, a click on a node is for
connecting, as [described](connect.md#clicks-hooks-and-links).

Features stay bound through updates, and keyboard focus stays with them. They are
bound again only if `mode`, `dragOptions.grid`, `dragOptions.hold` or
`connectOptions.allowSelf` changes, which keeps the focus too. Right after a drop
such a change waits until the move is drawn, at the latest after
`dragOptions.hold`, so that the element does not jump back. The functions (`canMove`, `canConnect`,
`label`) are read when they are needed, so they can be inline. `canMove` is asked
when the mode starts, after each update and when a move starts. An element that
becomes movable without an update gets its tab stop with the next one.

## Statuses and path

`statuses` changes [status symbols](status.md) with `setStatus()`, without a
render. The component renders with `liveStatus: true` for it, so pass `{}` from
the start if statuses arrive later, to avoid a second render. An entry wins over
the status in the diagram, also after updates. Removing an entry shows that one
again, and `null` shows none. With `result`, render with `liveStatus: true`
yourself. Unknown IDs are ignored, also those of elements that a collapsed group
hides: give the group the status that it shall show.

`highlight` follows updates by itself. `null` removes it.

## Errors

If a render fails, or a prop is wrong, the last diagram stays and `onError` gets
the error. The next changed input is rendered again. Equal input is not retried,
except that other `mountOptions` try again if no diagram could be shown.

A prop that stays wrong, such as a status, a path or a function that is none, is
reported again after each `onRender`, so that an `onRender` that clears a message
does not hide it.
Without `onError` the error goes to `reportError()`, so it shows in the console
and reaches `window.onerror`. An error before the first diagram leaves the
container empty. Errors that your callbacks throw go to `reportError()` too, and
the diagram goes on.

## The ref

```tsx
import { useRef } from "react";
import { Excaliplant, type ExcaliplantRef } from "@grethel-labs/excaliplant/react";

const map = useRef<ExcaliplantRef>(null);
<Excaliplant ref={map} source={source} />;
map.current?.diagram?.svg; // for zoom, pan and listeners
```

`map.current.element` is the container, and `map.current.diagram` the
[mounted diagram](live.md), `null` until the first render is shown. `onRender`
is the moment at which it exists. The component updates and destroys it: do not
call `update()` or `destroy()`.

## Server rendering

`renderToString()` gives the empty container with its attributes, and hydration
matches it. The diagram is drawn in the browser. The module has the
`"use client"` directive, so a server component can render it.

## Large maps

The parsers and the layout engine are loaded when `source` or `graph` is first
used. With a bundler that splits code, a page that only passes `result` never
downloads them.

Rendering runs on the main thread. For large maps, render in a worker or on a
server and pass the finished result. `result` accepts a render result or
`result.excalidraw`. A new object shows the new diagram.

```js
// worker.js
import { renderGraph } from "@grethel-labs/excaliplant";

let layout = null;
let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    // Caught for every message: a rejected queue would not render anymore.
    try {
      const result = await renderGraph(data, { previousLayout: layout });
      layout = result.layout;
      postMessage({ result: result.excalidraw });
    } catch (error) {
      postMessage({ error: String(error) });
    }
  });
};
```

```jsx
// WorkerMap.jsx
import { useEffect, useRef, useState } from "react";
import { Excaliplant } from "@grethel-labs/excaliplant/react";

export function WorkerMap({ data }) {
  const worker = useRef(null);
  const [result, setResult] = useState(null);
  const [problem, setProblem] = useState(null);
  // One worker, which keeps the layout between renders.
  useEffect(() => {
    worker.current = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.current.onmessage = ({ data }) => {
      setProblem(data.error ?? null);
      if (data.result) setResult(data.result);
    };
    return () => worker.current.terminate();
  }, []);
  useEffect(() => worker.current.postMessage(data), [data]);

  return (
    <>
      <p role="alert">{problem}</p>
      <Excaliplant
        result={result}
        label="Office network"
        onError={(error) => setProblem(String(error))}
      />
    </>
  );
}
```

The layout, `positions` and `collapsed` then belong to whoever renders.
