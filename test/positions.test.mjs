// Contracts of `positions` and `position`: an element is exactly where somebody
// put it, and the rest is arranged around it.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { prng } from "../scripts/elk-corpus.mjs";
import { arrangeGraph } from "../src/diagrams/graph/arrange.mjs";
import { layoutGraph } from "../src/diagrams/graph/layout.mjs";
import { Router } from "../src/diagrams/graph/router.mjs";
import { createTheme } from "../src/draw/theme.mjs";
import { parse, render, renderGraph } from "../src/index.mjs";
import { readLayout, snapshotLayout } from "../src/model/layout_snapshot.mjs";
import { edit, problemsOf, randomDiagram, sourceOf } from "./graph_geometry.mjs";

const COMPONENT = { kind: "component", theme: "plain" };
const wrap = (...lines) => ["@startuml", ...lines, "@enduml"].join("\n");

/** What a host does between two renders. */
const stored = (value) => JSON.parse(JSON.stringify(value));

/** Corner of a node or group in the scene. */
function placeOf({ layout }, id) {
  const n = layout.nodes[id] ?? layout.groups[id];
  return { x: n.x + layout.origin.x, y: n.y + layout.origin.y };
}

/** Not hidden by a collapsed group. */
const isDrawn = ({ layout }, id) => Object.hasOwn({ ...layout.nodes, ...layout.groups }, id);

/** Moved by a distance, rounded as `excaliplant:move` does it. */
const shifted = ({ x, y }, dx, dy) => ({
  x: Math.round((x + dx) * 100) / 100,
  y: Math.round((y + dy) * 100) / 100,
});

/** What the scene says about the position of an element. */
const sceneOf = ({ excalidraw }, id) =>
  excalidraw.elements.find(
    ({ customData: c }) => c?.excaliplantElement?.id === id && c.excaliplantPosition,
  )?.customData.excaliplantPosition;

function assertPlaced(result, positions, message) {
  for (const [id, { x, y }] of Object.entries(positions)) {
    if (!isDrawn(result, id)) continue;
    const at = placeOf(result, id);
    assert.ok(Math.abs(at.x - x) < 0.01 && Math.abs(at.y - y) < 0.01, `${message ?? ""} ${id}`);
    const scene = sceneOf(result, id);
    assert.deepEqual([scene.x, scene.y, scene.fixed], [x, y, true], `${message ?? ""} ${id}`);
  }
}

const NETWORK = wrap(
  'cloud "Internet" as internet',
  'node "Router" as router',
  'package "LAN" as lan {',
  '  component "Switch" as sw',
  '  component "PC" as pc',
  '  component "Printer" as printer',
  "}",
  'database "NAS" as nas',
  "internet --> router",
  "router --> sw : trunk",
  "sw --> pc",
  "sw --> printer",
  "router --> nas",
);
const NETWORK_IDS = ["internet", "router", "sw", "pc", "printer", "nas", "lan"];

test("a node is where it was put and the others stay", async () => {
  const before = await render(NETWORK);
  const positions = { nas: shifted(placeOf(before, "nas"), 260, 40) };
  for (const previousLayout of [undefined, null, stored(before.layout)]) {
    const after = await render(NETWORK, { positions, previousLayout });
    assert.deepEqual(after.diagnostics, []);
    assertPlaced(after, positions);
    assert.deepEqual(problemsOf(after.layout, new Set(["nas"])), []);
    for (const id of NETWORK_IDS) {
      if (id === "nas") continue;
      assert.deepEqual(placeOf(after, id), placeOf(before, id), id);
      assert.equal(sceneOf(after, id).fixed, undefined, id);
    }
    const edges = Object.keys(before.layout.edges).filter((id) => id !== "router->nas#1");
    for (const id of edges) assert.deepEqual(after.layout.edges[id], before.layout.edges[id], id);
  }
});

test("without a previous layout the result is the same as with the one of a plain render", async () => {
  const sources = [NETWORK, ...Array.from({ length: 12 }, (_, i) => sourceOf(randomDiagram(i)))];
  for (const source of sources) {
    for (const extra of [{}, { liveStatus: true }]) {
      const plain = await render(source, { ...COMPONENT, ...extra });
      const [id] = Object.keys(plain.layout.nodes);
      const positions = { [id]: shifted(placeOf(plain, id), 90, -60) };
      const alone = await render(source, { ...COMPONENT, ...extra, positions });
      const both = await render(source, {
        ...COMPONENT,
        ...extra,
        positions,
        previousLayout: stored(plain.layout),
      });
      assert.deepEqual(alone.excalidraw, both.excalidraw);
      assert.deepEqual(alone.layout, both.layout);
    }
  }
});

test("a group moves with its content, except for what has its own position", async () => {
  const before = await render(NETWORK);
  const lan = shifted(placeOf(before, "lan"), 400, 120);
  const moved = await render(NETWORK, { positions: { lan }, previousLayout: before.layout });
  for (const id of ["lan", "sw", "pc", "printer"]) {
    const at = shifted(placeOf(before, id), 400, 120);
    assert.deepEqual(shifted(placeOf(moved, id), 0, 0), at, id);
  }
  const positions = { lan, pc: shifted(placeOf(before, "pc"), 410, 300) };
  const both = await render(NETWORK, { positions, previousLayout: before.layout });
  assertPlaced(both, positions);
  assert.deepEqual(placeOf(both, "sw"), placeOf(moved, "sw"));
});

test("an element dropped above and left of everything keeps the coordinates of all others", async () => {
  const before = await render(NETWORK);
  let previousLayout = before.layout;
  for (const [x, y] of [
    [-300, -200],
    [-700.5, -10.25],
    [40, 900],
  ]) {
    const positions = { printer: { x, y } };
    const after = await render(NETWORK, { positions, previousLayout });
    assertPlaced(after, positions);
    assert.deepEqual(after.layout.origin, before.layout.origin);
    for (const id of NETWORK_IDS)
      if (id !== "printer") assert.deepEqual(placeOf(after, id), placeOf(before, id), id);
    previousLayout = stored(after.layout);
  }
});

test("stored positions stay exact while elements are added and removed", async () => {
  const first = await render(NETWORK);
  const positions = {
    nas: shifted(placeOf(first, "nas"), 200.25, 60.5),
    pc: shifted(placeOf(first, "pc"), 15, 30),
    lan: shifted(placeOf(first, "lan"), -80, 40),
  };
  let layout = (await render(NETWORK, { positions, previousLayout: first.layout })).layout;
  const lines = [];
  for (let i = 0; i < 8; i++) {
    lines.push(`component "New ${i}" as x${i}`, `${["router", "nas", "pc"][i % 3]} --> x${i}`);
    const source = NETWORK.replace("@enduml", `${lines.join("\n")}\n@enduml`);
    for (const previousLayout of [layout, undefined]) {
      const result = await render(source, { positions, previousLayout });
      assert.deepEqual(result.diagnostics, []);
      assertPlaced(result, positions, `step ${i}`);
      assert.deepEqual(problemsOf(result.layout, new Set(Object.keys(positions))), []);
      if (previousLayout) layout = stored(result.layout);
    }
  }
  const without = NETWORK.replace(/.*(printer|internet).*\n/g, "");
  assertPlaced(await render(without, { positions, previousLayout: layout }), positions);
});

test("without its entry an element stays, and may move again", async () => {
  const before = await render(NETWORK);
  const positions = { nas: shifted(placeOf(before, "nas"), 260, 40) };
  const { layout } = await render(NETWORK, { positions, previousLayout: before.layout });
  const free = await render(NETWORK, { previousLayout: layout });
  assert.deepEqual(free.layout.nodes.nas, layout.nodes.nas);
  assert.equal(sceneOf(free, "nas").fixed, undefined);
});

test("two elements at one place overlap as asked, and the rest keeps clear", async () => {
  const before = await render(NETWORK);
  const at = placeOf(before, "pc");
  const positions = { nas: shifted(at, 5, 5), router: at };
  const after = await render(NETWORK, { positions, previousLayout: before.layout });
  assertPlaced(after, positions);
  assert.deepEqual(after.diagnostics, []);
  assert.deepEqual(problemsOf(after.layout, new Set(Object.keys(positions))), []);
  assert.equal(Object.keys(after.layout.edges).length, 5, "every edge is drawn");
});

test("a moved node takes over from labels and lines that were there", async () => {
  const before = await render(NETWORK);
  const { label } = before.layout.edges["router->sw#1"];
  const { origin } = before.layout;
  const positions = { nas: shifted(label, origin.x - 10, origin.y - 10) };
  const after = await render(NETWORK, { positions, previousLayout: before.layout });
  assertPlaced(after, positions);
  const [a, b] = [after.layout.edges["router->sw#1"].label, after.layout.nodes.nas];
  const isApart =
    a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height;
  assert.ok(isApart, "the label makes way");
});

test("random drags of nodes and groups stay exact and clean", async () => {
  const problems = [];
  let count = 0;
  for (let seed = 0; seed < 120; seed++) {
    const d = randomDiagram(9000 + seed);
    const r = prng(seed + 5);
    let result = await render(sourceOf(d), COMPONENT);
    let previousLayout = r.chance(0.5) ? result.layout : undefined;
    const positions = {};
    for (let step = 0; step < 4; step++) {
      const { nodes, groups } = result.layout;
      const id = r.pick([...Object.keys(nodes), ...Object.keys(groups)]);
      positions[id] = shifted(placeOf(result, id), r.int(-300, 300), r.int(-300, 300));
      if (step === 2) edit(d, `X${step}`, r.pick(["add a node", "add a group", "label an edge"]));
      result = await render(sourceOf(d), { ...COMPONENT, positions, previousLayout });
      if (previousLayout) previousLayout = stored(result.layout);
      assert.deepEqual(result.diagnostics, []);
      assertPlaced(result, positions, `seed ${seed}, step ${step}`);
      const wrong = problemsOf(result.layout, new Set(Object.keys(positions)));
      if (wrong.length) problems.push(`${seed}/${step}: ${wrong}`);
      count++;
    }
  }
  // An end that lies inside of a foreign group leaves no way around its content.
  assert.ok(problems.length <= 3, `${problems.length} of ${count}: ${problems.join("\n")}`);
});

test("a thousand elements with a position each stay within the work limit", async () => {
  const nodes = Array.from({ length: 1000 }, (_, i) => ({ id: `n${i}` }));
  const edges = nodes.slice(40).map(({ id }, i) => ({ from: `n${i}`, to: id }));
  const data = { version: 1, nodes, edges };
  const rows = Object.fromEntries(
    nodes.map(({ id }, i) => [id, { x: (i % 40) * 180, y: Math.floor(i / 40) * 130 }]),
  );
  // The second one is a heap without any order.
  const heap = Object.fromEntries(
    nodes.map(({ id }, i) => [id, { x: (i * 7) % 900, y: (i * 13) % 700 }]),
  );
  for (const positions of [rows, heap]) {
    const result = await renderGraph(data, { positions });
    assert.deepEqual(result.diagnostics, []);
    assertPlaced(result, positions);
    assert.equal(Object.keys(result.layout.edges).length, edges.length);
  }
});

// Positions in graph data --------------------------------------------------

test("graph data holds positions, and the option wins", async () => {
  const data = {
    version: 1,
    nodes: [
      { id: "a", position: { x: 10, y: 20 } },
      { id: "b", position: { x: 300, y: -40.5 } },
      { id: "c", position: null },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
  };
  const result = await renderGraph(data);
  assertPlaced(result, { a: { x: 10, y: 20 }, b: { x: 300, y: -40.5 } });
  assert.equal(sceneOf(result, "c").fixed, undefined);
  const positions = { b: { x: 500, y: 0 }, c: null };
  assertPlaced(await renderGraph(data, { positions }), {
    a: { x: 10, y: 20 },
    b: { x: 500, y: 0 },
  });
});

test("a group without a position goes where its positioned content is", async () => {
  const nodes = [
    { id: "g", shape: "package" },
    { id: "a", parent: "g", position: { x: 1000, y: 1000 } },
    { id: "b", parent: "g", position: { x: 1200, y: 1100 } },
    { id: "other" },
  ];
  const full = await renderGraph({ version: 1, nodes });
  assert.deepEqual(problemsOf(full.layout), [], "the frame is around both");
  const part = await renderGraph({
    version: 1,
    nodes: [...nodes.slice(0, 2), { id: "b", parent: "g" }, nodes[3]],
  });
  assertPlaced(part, { a: { x: 1000, y: 1000 } });
  assert.deepEqual(problemsOf(part.layout), [], "the rest of the group comes along");
});

test("graph data with a wrong position names the path", async () => {
  for (const [position, path] of [
    [5, "nodes[0].position"],
    [[1, 2], "nodes[0].position"],
    [{ x: 1 }, "nodes[0].position.y"],
    [{ x: "1", y: 2 }, "nodes[0].position.x"],
    [{ x: NaN, y: 2 }, "nodes[0].position.x"],
    [{ x: 1, y: 100_001 }, "nodes[0].position.y"],
  ]) {
    await assert.rejects(renderGraph({ version: 1, nodes: [{ id: "a", position }] }), (error) => {
      assert.equal(error.code, "INVALID_GRAPH_DATA");
      assert.equal(error.path, path);
      return true;
    });
  }
});

// Diagnostics ----------------------------------------------------------------

test("unknown and unusable entries are reported and the others are used", async () => {
  const positions = {
    pc: { x: 900, y: 10 },
    gone: { x: 1, y: 1 },
    nas: { x: Infinity, y: 1 },
    sw: null,
  };
  const result = await render(NETWORK, { positions });
  assertPlaced(result, { pc: positions.pc });
  assert.deepEqual(
    result.diagnostics.map((d) => d.message),
    [
      'positions: the diagram has no node or group "gone"',
      'positions: x and y must be numbers up to 100000 for "nas"',
    ],
  );
});

test("diagrams without a node graph ignore positions with a diagnostic", async () => {
  const source = wrap("A -> B : hello");
  const plain = await render(source);
  const result = await render(source, { positions: { A: { x: 1, y: 1 } } });
  assert.deepEqual(result.excalidraw, plain.excalidraw);
  assert.deepEqual(
    result.diagnostics.map((d) => d.message),
    ["positions has no effect on sequence diagrams"],
  );
});

test("a previous layout that cannot be used leaves the positions exact", async () => {
  const positions = { pc: { x: 900, y: 10 } };
  const result = await render(NETWORK, { positions, previousLayout: { version: 7 } });
  assertPlaced(result, positions);
  assert.equal(result.diagnostics.length, 1);
  assert.match(result.diagnostics[0].message, /^previousLayout was not used/);
});

test("the interactive SVG says where elements are and what holds them", async () => {
  const result = await render(NETWORK, { positions: { pc: { x: 900.5, y: 10 } } });
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  const tags = svg.match(/<g [^>]*data-excaliplant-position="[^>]*>/g);
  assert.equal(tags.length, NETWORK_IDS.length, "one primitive of each");
  const pc = tags.find((tag) => tag.includes('data-excaliplant-key="pc"'));
  assert.match(pc, / data-excaliplant-position="900.5 10" data-excaliplant-parent="lan"/);
  assert.match(pc, / data-excaliplant-fixed=""/);
  assert.equal(tags.filter((tag) => tag.includes("fixed")).length, 1);
  assert.doesNotMatch(await result.toSvg({ embedFont: false }), /data-excaliplant/);
  assert.ok(parse(NETWORK).model, "parsing does not need positions");
});

const rounded = (layout) =>
  JSON.parse(JSON.stringify(layout), (_, v) =>
    typeof v === "number" ? Math.round(v * 100) / 100 : v,
  );

/** Nested groups and nodes, some of them put on top of each other. */
async function overlapping(seed) {
  const r = prng(seed);
  const groups = Array.from({ length: r.int(2, 4) }, (_, i) => ({ id: `g${i}`, group: true }));
  groups.forEach((g, i) => {
    if (i && r.int(0, 9) < 4) g.parent = groups[r.int(0, i - 1)].id;
  });
  const nodes = Array.from({ length: r.int(3, 8) }, (_, i) => ({
    id: `n${i}`,
    label: `Node ${"x".repeat(r.int(0, 11))}`,
    parent: r.int(0, 3) ? r.pick(groups).id : null,
  }));
  const edges = nodes.map(() => ({ from: r.pick(nodes).id, to: r.pick(nodes).id }));
  const data = {
    version: 1,
    direction: seed % 2 ? "LR" : "TB",
    nodes: [...groups, ...nodes],
    edges,
  };
  const first = await renderGraph(data);
  const at = placeOf(first, r.pick(groups).id);
  const positions = {};
  for (let i = r.int(2, 4); i > 0; i--)
    positions[r.pick(r.int(0, 2) ? groups : nodes).id] = shifted(
      at,
      r.int(-130, 130),
      r.int(-130, 130),
    );
  return { data, first, positions, r };
}

test("the same input with its own layout gives the same layout", async () => {
  // Two groups that lie on each other must not grow around the content of the other.
  const data = {
    version: 1,
    nodes: [
      { id: "A" },
      { id: "in", parent: "A" },
      { id: "x", parent: "in" },
      { id: "B" },
      { id: "y", parent: "B" },
      { id: "z", parent: "B" },
    ],
    edges: [{ from: "x", to: "y" }],
  };
  const positions = { A: { x: 300, y: 300 }, B: { x: 220, y: 220 } };
  let previousLayout;
  const heights = [];
  for (let i = 0; i < 8; i++) {
    ({ layout: previousLayout } = await renderGraph(data, { positions, previousLayout }));
    heights.push(previousLayout.groups.A.height);
  }
  assert.equal(new Set(heights).size, 1, heights.join());

  for (let seed = 0; seed < 150; seed++) {
    const { data, first, positions, r } = await overlapping(seed);
    // Without an earlier layout, with the one of the plain diagram, and after a drag.
    let layout = r.pick([undefined, stored(first.layout)]);
    // Half of them with groups that are collapsed and expanded in between.
    const collapsed = new Set();
    for (let round = 0; round < 3; round++) {
      if (seed % 4 > 1) {
        const id = r.pick(data.nodes.filter((n) => n.group)).id;
        if (!collapsed.delete(id)) collapsed.add(id);
      }
      const results = [];
      for (let i = 0; i < 4; i++) {
        const result = await renderGraph(data, {
          positions,
          previousLayout: layout,
          collapsed: [...collapsed],
          collapsible: seed % 4 > 1,
        });
        assertPlaced(result, positions, `seed ${seed}`);
        layout = stored(result.layout);
        results.push(rounded(layout));
      }
      assert.deepEqual(results[2], results[1], `seed ${seed}, round ${round}`);
      assert.deepEqual(results[3], results[1], `seed ${seed}, round ${round}`);
      const id = r.pick(Object.keys(positions));
      positions[id] = shifted(positions[id], r.int(-90, 90), r.int(-90, 90));
    }
  }
});

test("a line keeps clear of a group that was put outside of its own group", async () => {
  const data = {
    version: 1,
    nodes: [
      { id: "g0", group: true, label: "Group g0" },
      { id: "g1", group: true, label: "Group g1" },
      { id: "g2", group: true, label: "Group g2", parent: "g0" },
      { id: "n0", label: "Node xxxxx", parent: "g2" },
      { id: "n1" },
      { id: "n2", label: "Node xx", badges: ["b"] },
      { id: "n3", label: "Node xxxxxxxxxx" },
      { id: "n4", parent: "g1" },
    ],
    edges: ["n1 n1", "n0 n1", "n1 n2", "n2 n3", "n2 n3", "n1 n4", "n3 n4"].map((pair) => {
      const [from, to] = pair.split(" ");
      return { from, to };
    }),
  };
  const { layout: previousLayout } = await renderGraph(data);
  const { layout } = await renderGraph(data, {
    positions: { g2: { x: 213.29, y: 213.75 } },
    previousLayout,
  });
  const { n0 } = layout.nodes;
  const { points } = layout.edges["n1->n4#1"];
  for (let i = 1; i < points.length; i++) {
    const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
    const beside =
      Math.max(ax, bx) <= n0.x ||
      Math.min(ax, bx) >= n0.x + n0.width ||
      Math.max(ay, by) <= n0.y ||
      Math.min(ay, by) >= n0.y + n0.height;
    assert.ok(beside, JSON.stringify(points));
  }
});

test("a new loop avoids its neighbours, or covers as little as possible", async () => {
  // New edges get a route, the others keep theirs.
  const nodes = ["a", "right", "left", "above", "below"].map((id) => ({ id, label: "N" }));
  const box = (x, y) => ({ x, y, width: 80, height: 44, parent: null });
  const loopWith = async (direction, places, positions) => {
    const used = nodes.filter(({ id }) => id === "a" || places[id]);
    const layout = {
      version: 1,
      direction,
      origin: { x: 0, y: 0 },
      nodes: Object.fromEntries([["a", box(0, 0)], ...Object.entries(places)]),
      groups: {},
      edges: {},
    };
    const result = await renderGraph(
      { version: 1, direction, nodes: used, edges: [{ from: "a", to: "a" }] },
      { previousLayout: layout, positions },
    );
    const around = Object.keys(places).map((id) => result.layout.nodes[id]);
    const { points } = result.layout.edges["a->a#1"];
    return points.slice(1).reduce((sum, [bx, by], i) => {
      const [ax, ay] = points[i];
      return around.reduce((all, n) => {
        const w = Math.min(Math.max(ax, bx), n.x + n.width) - Math.max(Math.min(ax, bx), n.x);
        const h = Math.min(Math.max(ay, by), n.y + n.height) - Math.max(Math.min(ay, by), n.y);
        return w >= 0 && h >= 0 ? all + w + h : all;
      }, sum);
    }, 0);
  };
  const close = { right: box(90, 0), left: box(-90, 0), above: box(0, -54), below: box(0, 54) };
  for (const direction of ["TB", "LR"]) {
    for (const free of Object.keys(close)) {
      const places = Object.fromEntries(Object.entries(close).filter(([id]) => id !== free));
      assert.equal(await loopWith(direction, places), 0, `${direction}, room ${free}`);
    }
    // One corner is covered above, and everywhere else the whole loop is.
    const most = { ...close, above: box(-55, -54) };
    assert.equal(await loopWith(direction, most), 0, `${direction}, neighbours make way`);
    // With positions they cannot.
    const covered = await loopWith(direction, most, { a: { x: 0, y: 0 }, ...most });
    assert.ok(covered > 0 && covered < 40, `${direction}, little room: ${covered}`);
  }
});

test("an element that has to stay below one with a position is reported", async () => {
  const data = {
    version: 1,
    nodes: [{ id: "a" }, { id: "b" }],
  };
  const positions = { a: { x: 100, y: 0 } };
  const box = (x) => ({ x, y: 0, width: 80, height: 44, parent: null });
  // What an earlier render leaves when it found no room.
  const previousLayout = {
    version: 1,
    direction: "TB",
    origin: { x: 0, y: 0 },
    nodes: { a: box(100), b: box(120) },
    groups: {},
    edges: {},
  };
  const covered = await renderGraph(data, { positions, previousLayout });
  assert.deepEqual(
    covered.diagnostics.map((d) => d.message),
    ['positions: an element with a position covers "b"'],
  );
  const apart = await renderGraph(data, {
    positions,
    previousLayout: { ...previousLayout, nodes: { a: box(100), b: box(200) } },
  });
  assert.deepEqual(apart.diagnostics, []);
});

const OFFICE = {
  version: 1,
  nodes: [
    { id: "net" },
    { id: "office", label: "Office", shape: "rectangle", group: true },
    { id: "rack", label: "Rack", group: true, parent: "office" },
    { id: "sw", parent: "rack" },
    { id: "nas", parent: "rack" },
    { id: "pc", parent: "office" },
    { id: "tv" },
  ],
  edges: [
    { from: "net", to: "sw" },
    { from: "sw", to: "nas" },
    { from: "sw", to: "pc" },
    { from: "net", to: "tv" },
  ],
};

/** The `positions` that `enableDrag()` reports when a collapsed group is dropped at `to`. */
function dropped(result, id, to) {
  const { corner, positions } = sceneOf(result, id).hidden ?? { positions: {} };
  return {
    [id]: to,
    ...Object.fromEntries(
      Object.entries(positions).map(([name, p]) => [
        name,
        shifted(p, to.x - corner.x, to.y - corner.y),
      ]),
    ),
  };
}

/** Where elements are, from the corner of a group. */
const insideOf = (result, group, ids) => {
  const corner = placeOf(result, group);
  return ids.map((id) => {
    const at = placeOf(result, id);
    return [id, Math.round(at.x - corner.x), Math.round(at.y - corner.y)];
  });
};

test("positions of hidden elements are kept without a diagnostic and count again", async () => {
  const first = await renderGraph(OFFICE);
  const positions = {
    nas: shifted(placeOf(first, "nas"), 40, 90),
    pc: shifted(placeOf(first, "pc"), 120, 60),
  };
  const open = await renderGraph(OFFICE, { positions, previousLayout: first.layout });
  // In the option and in the data.
  const inData = {
    ...OFFICE,
    nodes: OFFICE.nodes.map((n) => ({
      ...n,
      ...(positions[n.id] && { position: positions[n.id] }),
    })),
  };
  for (const [data, given] of [
    [OFFICE, positions],
    [inData, undefined],
  ]) {
    for (const collapsed of [["office"], ["rack"], ["office", "rack"]]) {
      const options = { positions: given, collapsed, strict: true };
      const closed = await renderGraph(data, { ...options, previousLayout: open.layout });
      assert.deepEqual(closed.diagnostics, []);
      assert.deepEqual((await renderGraph(data, options)).diagnostics, []);
      const again = await renderGraph(data, {
        positions: given,
        previousLayout: stored(closed.layout),
      });
      assertPlaced(again, positions, collapsed.join());
      assert.deepEqual(placeOf(again, "office"), placeOf(open, "office"));
    }
  }
  const odd = { nas: { x: "1", y: 2 }, nowhere: { x: 1, y: 2 } };
  const { diagnostics } = await renderGraph(OFFICE, { positions: odd, collapsed: ["office"] });
  assert.deepEqual(
    diagnostics.map((d) => d.message.replace(/^.*(?=")(".*")$/, "$1")),
    ['"nowhere"', '"nas"'],
  );
});

test("a collapsed group is where it was put, and its corner stays when it is expanded", async () => {
  const first = await renderGraph(OFFICE);
  for (const [group, previousLayout] of [
    ["office", first.layout],
    ["rack", first.layout],
    ["office", undefined],
  ]) {
    const positions = { [group]: { x: 700, y: -150 } };
    let layout = previousLayout;
    for (const collapsed of [[group], [], [group], []]) {
      const result = await renderGraph(OFFICE, { positions, collapsed, previousLayout: layout });
      assert.deepEqual(result.diagnostics, []);
      assertPlaced(result, positions, group);
      layout = previousLayout && stored(result.layout);
    }
  }
});

test("what was dragged with a collapsed group is in it when it is expanded", async () => {
  const first = await renderGraph(OFFICE);
  const positions = {
    nas: shifted(placeOf(first, "nas"), 40, 90),
    pc: shifted(placeOf(first, "pc"), 120, 60),
  };
  const open = await renderGraph(OFFICE, { positions, previousLayout: first.layout });
  const ids = ["rack", "sw", "nas", "pc"];
  // With and without an own position of the group, and also collapsed inside.
  for (const own of [{}, { office: { x: 900, y: 500 } }, { rack: placeOf(open, "rack") }]) {
    const all = { ...positions, ...own };
    const before = await renderGraph(OFFICE, { positions: all, previousLayout: open.layout });
    for (const collapsed of [["office"], ["office", "rack"]]) {
      const closed = await renderGraph(OFFICE, {
        positions: all,
        collapsed,
        previousLayout: before.layout,
      });
      const to = shifted(placeOf(closed, "office"), 1200, -800);
      const moved = { ...all, ...dropped(closed, "office", to) };
      const there = await renderGraph(OFFICE, {
        positions: moved,
        collapsed,
        previousLayout: stored(closed.layout),
      });
      assertPlaced(there, moved);
      // One after the other, from the outside in.
      let last = there;
      for (const still of collapsed.map((_, i) => collapsed.slice(i + 1)))
        last = await renderGraph(OFFICE, {
          positions: moved,
          collapsed: still,
          previousLayout: stored(last.layout),
        });
      assert.deepEqual(last.diagnostics, []);
      assertPlaced(last, moved);
      assert.deepEqual(insideOf(last, "office", ids), insideOf(before, "office", ids));
    }
  }

  // The diagram was never shown expanded, or the host stores no layout.
  const closed = await renderGraph(OFFICE, { positions, collapsed: ["office"] });
  const to = { x: 3000, y: 2000 };
  const moved = { ...positions, ...dropped(closed, "office", to) };
  for (const previousLayout of [undefined, stored(closed.layout)]) {
    const last = await renderGraph(OFFICE, { positions: moved, previousLayout });
    assertPlaced(last, moved);
    for (const [id, x, y] of insideOf(last, "office", ids))
      assert.ok(x > 0 && y > 0 && x < 700 && y < 700, `${id} ${x} ${y}`);
  }
});

test("a collapsed group that made way is expanded around the content with a position", async () => {
  const first = await renderGraph(OFFICE);
  const positions = { nas: placeOf(first, "nas"), pc: placeOf(first, "pc") };
  const open = await renderGraph(OFFICE, { positions, previousLayout: first.layout });
  const closed = await renderGraph(OFFICE, {
    positions,
    collapsed: ["office"],
    previousLayout: open.layout,
  });
  // The television takes the place of the collapsed group.
  const taken = { ...positions, tv: placeOf(closed, "office") };
  const pushed = await renderGraph(OFFICE, {
    positions: taken,
    collapsed: ["office"],
    previousLayout: closed.layout,
  });
  assert.notDeepEqual(placeOf(pushed, "office"), placeOf(closed, "office"));
  const last = await renderGraph(OFFICE, { positions, previousLayout: pushed.layout });
  assertPlaced(last, positions);
  const ids = ["rack", "nas", "pc"];
  assert.deepEqual(insideOf(last, "office", ids), insideOf(open, "office", ids));
});

test("an element makes way for a group with a position that is expanded over it", async () => {
  const data = {
    version: 1,
    nodes: [
      { id: "g", group: true },
      ...["a", "b", "c"].map((id) => ({ id, parent: "g" })),
      { id: "t" },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
  };
  const first = await renderGraph(data);
  const at = placeOf(first, "g");
  // Below the collapsed group there is room for it.
  const closed = await renderGraph(data, {
    positions: { g: at, t: shifted(at, 10, 150) },
    collapsed: ["g"],
    previousLayout: first.layout,
  });
  const { layout } = await renderGraph(data, {
    positions: { g: at },
    previousLayout: closed.layout,
  });
  const { t } = layout.nodes;
  const { g } = layout.groups;
  assert.ok(t.x + t.width <= g.x || t.x >= g.x + g.width || t.y >= g.y + g.height);
});

// Large diagrams with many positions. These tests count routes instead of time.

/** Edges for which a way was searched, and the result. */
async function countRoutes(run) {
  const route = mock.method(Router.prototype, "route");
  try {
    const result = await run();
    return { result, ids: route.mock.calls.map(({ arguments: [e] }) => `${e.from}->${e.to}`) };
  } finally {
    route.mock.restore();
  }
}

/** A tree, of which every second node stands in a grid that has nothing to do with it. */
function largeTree(count) {
  const positions = {};
  for (let i = 0; i < count; i += 2)
    positions[`s${i}`] = { x: (i % 20) * 200, y: Math.floor(i / 20) * 250 };
  const nodes = Array.from({ length: count }, (_, i) => `component "Service ${i}" as s${i}`);
  const edges = Array.from({ length: count - 1 }, (_, i) => `s${i >> 1} --> s${i + 1}`);
  return { source: wrap(...nodes, ...edges), positions };
}

/** A layout of these nodes to start from that needs no ELK. */
function gridOf(count) {
  const nodes = {};
  for (let i = 0; i < count; i++) {
    const at = { x: (i % 40) * 260, y: Math.floor(i / 40) * 200 + 14000 };
    nodes[`s${i}`] = { ...at, width: 120, height: 44, parent: null };
  }
  const origin = { x: 0, y: 0 };
  return { version: 1, direction: "TB", origin, nodes, groups: {}, edges: {} };
}

const directOnes = ({ layout }) =>
  Object.keys(layout.edges).filter((id) => Object.hasOwn(layout.edges[id], "direct"));

test("300 nodes, half of them with a position, are arranged once and then stay", async () => {
  const { source, positions } = largeTree(300);
  const first = await countRoutes(() => render(source, { ...COMPONENT, positions }));
  assert.equal(new Set(first.ids).size, first.ids.length, "no edge is routed twice");
  assertPlaced(first.result, positions);
  assert.deepEqual(directOnes(first.result), [], "the work is enough for every edge");
  assert.deepEqual(first.result.diagnostics, []);

  const previousLayout = stored(first.result.layout);
  const again = await countRoutes(() =>
    render(source, { ...COMPONENT, positions, previousLayout }),
  );
  assert.deepEqual(again.ids, []);
  assert.deepEqual(again.result.layout, first.result.layout);
  assert.deepEqual(again.result.diagnostics, []);
});

test("1000 nodes that use up the work keep what was found, and then stay", async () => {
  const { source, positions } = largeTree(1000);
  const grid = gridOf(1000);
  const first = await countRoutes(() =>
    render(source, { ...COMPONENT, positions, previousLayout: grid }),
  );
  assert.deepEqual(first.result.diagnostics, []);
  assertPlaced(first.result, positions);
  assert.equal(new Set(first.ids).size, first.ids.length, "no edge is routed twice");
  const direct = directOnes(first.result).length;
  assert.ok(direct > 0 && direct < 150, `${direct} direct lines`);

  const previousLayout = stored(first.result.layout);
  const again = await countRoutes(() =>
    render(source, { ...COMPONENT, positions, previousLayout }),
  );
  assert.deepEqual(again.ids, []);
  assert.deepEqual(again.result.layout, first.result.layout);
  assert.deepEqual(again.result.diagnostics, []);
});

/** Work that is enough for some of its edges. */
const LITTLE = 4000;

/** Arrange a tree of 40 nodes that all stand in a grid, with a limit for the work. */
async function crowded() {
  const { model } = parse(largeTree(40).source, COMPONENT);
  await layoutGraph(model, createTheme("plain"));
  const arrange = async (snapshot, maxWork, moved = {}) => {
    const { nodes, routes, isReduced } = readLayout(snapshot, model);
    for (const [n, h] of nodes) {
      const from = { x: h.x, y: h.y };
      nodes.set(n, {
        ...h,
        exact: true,
        from,
        ...(moved[n.id] && { ...moved[n.id], moved: true }),
      });
    }
    const layoutPart = async () => assert.fail("there are no new parts");
    const input = {
      nodes,
      routes,
      isReduced,
      nodeSpacing: 44,
      layerSpacing: 52,
      maxWork,
      layoutPart,
    };
    const { result, ids } = await countRoutes(() => arrangeGraph(model, input));
    assert.equal(result, null);
    return { layout: stored(snapshotLayout(model, { x: 0, y: 0 })), ids };
  };
  const open = { ...stored(snapshotLayout(model, { x: 0, y: 0 })), edges: {} };
  for (const [i, n] of Object.values(open.nodes).entries())
    Object.assign(n, { x: (i % 8) * 200, y: Math.floor(i / 8) * 120 });
  return { arrange, open };
}

test("when the work is used up, the routes that were found stay", async () => {
  const { arrange, open } = await crowded();
  const all = await arrange(open);
  assert.deepEqual(directOnes(all), []);
  const some = await arrange(open, LITTLE);
  const direct = directOnes(some);
  assert.ok(direct.length > 0 && direct.length < 39, `${direct.length} direct lines`);
  assert.equal(Object.keys(some.layout.edges).length, 39);
  for (const id of direct) assert.equal(some.layout.edges[id].points.length, 2);

  // Nothing is searched for an unchanged input, and what a snapshot says about a line is checked.
  const again = await arrange(some.layout, LITTLE);
  assert.deepEqual(again, { layout: some.layout, ids: [] });
  const old = structuredClone(some.layout);
  for (const e of Object.values(old.edges)) delete e.direct;
  const found = await arrange(old);
  assert.ok(found.ids.length > 0, "a line through nodes without the mark gets a new way");
  assert.deepEqual(directOnes(found), []);
  const wrong = structuredClone(some.layout);
  const { points } = wrong.edges[direct.at(-1)];
  points[1] = [points[1][0] + 5, points[1][1]];
  assert.ok((await arrange(wrong)).ids.length > 0, "a marked line that is another one");
});

test("direct lines are tried again when something changes, with limited work", async () => {
  const { arrange, open } = await crowded();
  const { layout } = await arrange(open, LITTLE);
  const direct = directOnes({ layout });
  const { x, y } = layout.nodes.s7;
  const far = { s7: { x: x + 500, y } };
  const moved = await arrange(layout, undefined, far);
  assert.deepEqual(directOnes(moved), []);
  const edge = (id) => `${layout.edges[id].from}->${layout.edges[id].to}`;
  for (const id of direct) assert.ok(moved.ids.includes(edge(id)), id);
  // The others do not wait for them: these come last.
  const own = moved.ids.findIndex((id) => id === edge(direct[0]));
  assert.ok(own >= moved.ids.length - direct.length);

  const more = { ...layout, nodes: { ...layout.nodes, gone: layout.nodes.s39 } };
  assert.deepEqual(directOnes(await arrange(more)), [], "a node is gone");
});

test("a small change leaves most of the work alone when there are many direct lines", async () => {
  const { source, positions } = largeTree(1000);
  const first = await render(source, { ...COMPONENT, positions, previousLayout: gridOf(1000) });
  const moved = { ...positions, s998: { x: 9000, y: 300 } };
  const left = [];
  const { begin } = Router.prototype;
  const spy = mock.method(Router.prototype, "begin", function (length) {
    left.push(this.work.left);
    begin.call(this, length);
  });
  try {
    await render(source, { ...COMPONENT, positions: moved, previousLayout: first.layout });
  } finally {
    spy.mock.restore();
  }
  assert.equal(left.length, 2);
  assert.ok(left[1] <= 1_000_000, `${left[1]} for the direct lines`);
});

/** `X` covers `b`, so there is no way from `a` to `b`. */
const COVERED = {
  version: 1,
  nodes: [
    { id: "a" },
    { id: "b" },
    { id: "X", label: Array(8).fill("blocker blocker blocker").join("\n") },
  ],
  edges: [{ id: "ab", from: "a", to: "b" }],
};
const OVER_B = { a: { x: 0, y: 0 }, b: { x: 640, y: 460 }, X: { x: 560, y: 380 } };

test("a direct line ends when its node is free again", async () => {
  const covered = await renderGraph(COVERED, { positions: OVER_B });
  const previousLayout = stored(covered.layout);
  assert.equal(previousLayout.edges.ab.direct, true);
  const isOrthogonal = ({ layout }) => {
    const { points, direct } = layout.edges.ab;
    return !direct && points.every((p, i) => !i || p.some((v, axis) => v === points[i - 1][axis]));
  };
  const { X, ...free } = OVER_B;
  const away = { ...free, X: { x: 3000, y: 3000 } };
  const moved = await renderGraph(COVERED, { positions: away, previousLayout });
  assert.ok(isOrthogonal(moved), "the node moved away");
  const without = { ...COVERED, nodes: COVERED.nodes.slice(0, 2) };
  const removed = await renderGraph(without, { positions: free, previousLayout });
  assert.ok(isOrthogonal(removed), "the node was removed");
  const back = { positions: OVER_B, previousLayout: stored(moved.layout) };
  assert.equal((await renderGraph(COVERED, back)).layout.edges.ab.direct, true);
});

test("a new loop at another node counts as a change for direct lines", async () => {
  const data = { ...COVERED, nodes: [...COVERED.nodes, { id: "c" }] };
  const { layout } = await renderGraph(data, { positions: OVER_B });
  const loop = { ...data, edges: [...data.edges, { from: "c", to: "c" }] };
  for (const [graph, expected] of [
    [data, []],
    [loop, ["a->b"]],
  ]) {
    const { ids } = await countRoutes(() =>
      renderGraph(graph, { positions: OVER_B, previousLayout: stored(layout) }),
    );
    assert.deepEqual(ids, expected);
  }
});

test("a direct line whose ends move together is searched again or keeps its mark", async () => {
  const { layout } = await renderGraph(COVERED, { positions: OVER_B });
  const by = (dx, dy, ids) =>
    Object.fromEntries(
      Object.entries(OVER_B).map(([id, p]) => [id, ids.includes(id) ? shifted(p, dx, dy) : p]),
    );
  for (const [positions, isDirect] of [
    [by(40, 30, ["a", "b", "X"]), true],
    [by(3000, 50, ["a", "b"]), false],
  ]) {
    const { result, ids } = await countRoutes(() =>
      renderGraph(COVERED, { positions, previousLayout: stored(layout) }),
    );
    assert.deepEqual(ids, ["a->b"]);
    assert.equal(!!result.layout.edges.ab.direct, isDirect);
  }
});

test("a diagram that fits into the work is routed as well as possible", async () => {
  const { source } = largeTree(600);
  const { layout } = await render(source, COMPONENT);
  const positions = {};
  for (let i = 0; i < 20; i++)
    positions[`s${(i * 53 + 7) % 600}`] = { x: (i % 10) * 300, y: 900 + Math.floor(i / 10) * 200 };
  const edges = Array.from(
    { length: 60 },
    (_, i) => `s${(i * 37) % 600} --> s${(i * 91 + 300) % 600}`,
  );
  const more = source.replace("@enduml", [...edges, "@enduml"].join("\n"));
  for (const [name, text, options] of [
    ["positions", source, { positions }],
    ["new edges", more, {}],
    ["both", more, { positions: { s7: positions.s7 } }],
  ]) {
    const run = () => render(text, { ...COMPONENT, ...options, previousLayout: stored(layout) });
    const usual = await run();
    const plan = mock.method(Router.prototype, "plan", () => {});
    const best = await run().finally(() => plan.mock.restore());
    assert.deepEqual(directOnes(best), []);
    assert.deepEqual(usual.layout, best.layout, name);
  }
});

test("labels and heads near a line count as work", async () => {
  const { model } = parse(largeTree(2).source, COMPONENT);
  await layoutGraph(model, createTheme("plain"));
  const spentWith = (count) => {
    let spent = 0;
    const router = new Router(model, { left: 0, spend: (steps) => (spent += steps) });
    const patches = Array.from({ length: count }, () => ({ lo: [0, 0], hi: [1, 1] }));
    router.costs({ walls: [], tracks: [[], []], patches }, 0, 50, [0, 10], false);
    return spent;
  };
  assert.ok(spentWith(1600) >= spentWith(0) + 100);
});
