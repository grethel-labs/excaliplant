// Contracts of `positions` and `position`: an element is exactly where somebody
// put it, and the rest is arranged around it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { prng } from "../scripts/elk-corpus.mjs";
import { parse, render, renderGraph } from "../src/index.mjs";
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
    for (let round = 0; round < 3; round++) {
      const results = [];
      for (let i = 0; i < 4; i++) {
        const result = await renderGraph(data, { positions, previousLayout: layout });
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
  const loopWith = async (direction, places) => {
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
      { previousLayout: layout },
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
    const covered = await loopWith(direction, most);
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
