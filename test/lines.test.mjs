// Lines that need more than a route from one box to another: edges from a node
// to itself, ends at outlines that do not fill their box, and lines at titles.

import { test } from "node:test";
import assert from "node:assert/strict";
import { render, renderGraph } from "../src/index.mjs";
import { qualityOf } from "./graph_geometry.mjs";

const SHAPES =
  "actor agent artifact boundary card circle cloud collections component control database entity " +
  "file folder frame hexagon interface node package person process queue rectangle stack storage usecase";
const shapes = SHAPES.split(" ");
const stored = (layout) => JSON.parse(JSON.stringify(layout));
const graph = (direction, nodes, edges) => ({
  version: 1,
  direction,
  nodes: nodes.map((n) => (typeof n === "string" ? { id: n } : n)),
  edges: edges.map((e) => {
    const [from, to, label] = e.split(" ");
    return { from, to, endHead: "arrow", ...(label && { label }) };
  }),
});
const edgesOf = (result) => Object.values(result.layout.edges);
const loopsOf = (result) => edgesOf(result).filter((e) => e.from === e.to);
const rangeOf = (points, axis) => {
  const all = points.map((p) => p[axis]);
  return [Math.min(...all), Math.max(...all)];
};
const isApart = (a, b) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

/** Length for which two orthogonal routes lie on top of each other. */
function sharedLength(p, q) {
  let sum = 0;
  for (let i = 1; i < p.length; i++)
    for (let j = 1; j < q.length; j++)
      for (const axis of [0, 1]) {
        const [a, b, c, d] = [p[i - 1], p[i], q[j - 1], q[j]];
        if (a[axis] !== b[axis] || c[axis] !== d[axis] || Math.abs(a[axis] - c[axis]) >= 2)
          continue;
        const [m1, m2] = [rangeOf([a, b], 1 - axis), rangeOf([c, d], 1 - axis)];
        sum += Math.max(0, Math.min(m1[1], m2[1]) - Math.max(m1[0], m2[0]));
      }
  return sum;
}

/** Checks one loop: room for its heads and its label, and nothing on the node. */
function checkLoop(loop, node, text) {
  assert.equal(loop.points.length, 4, text);
  const [start, a, b, end] = loop.points;
  const axis = a[0] === b[0] ? 1 : 0;
  assert.ok(Math.abs(a[axis] - b[axis]) >= 10, `${text}: narrow`);
  for (const [p, q] of [
    [start, a],
    [end, b],
  ])
    assert.ok(Math.abs(p[1 - axis] - q[1 - axis]) >= 30, `${text}: no room for a head`);
  const [from, size] = axis === 1 ? [node.x, node.width] : [node.y, node.height];
  const far = a[1 - axis];
  assert.ok(far <= from - 30 || far >= from + size + 30, `${text}: not beside the node`);
  if (loop.label) assert.ok(isApart(loop.label, node), `${text}: label on the node`);
}

test("an edge from a node to itself is a loop beside the node, for every shape", async () => {
  for (const direction of ["TB", "LR"]) {
    const nodes = shapes.map((shape) => ({ id: shape, label: shape, shape }));
    const edges = shapes.flatMap((s, i) => [
      `${s} ${s} again`,
      ...(i ? [`${shapes[i - 1]} ${s}`] : []),
    ]);
    const result = await renderGraph(graph(direction, nodes, edges));
    const loops = loopsOf(result);
    assert.equal(loops.length, shapes.length);
    for (const loop of loops) {
      const text = `${direction} ${loop.from}`;
      const node = result.layout.nodes[loop.from] ?? result.layout.groups[loop.from];
      checkLoop(loop, node, text);
      // Beside the flow: on the left, or at the top.
      const [first] = rangeOf(loop.points, direction === "TB" ? 0 : 1);
      assert.ok(first < (direction === "TB" ? node.x : node.y), text);
      for (const e of edgesOf(result))
        if (e !== loop) assert.ok(sharedLength(e.points, loop.points) < 1, text);
    }
  }
});

test("loops at classes, states, choices and groups", async () => {
  const sources = {
    'class A {\n +id\n}\nclass B\nA "1" --> "0..*" A : parent\nA *-- B\nB --> B': 2,
    "[*] --> Run\nstate Run\nRun --> Run : tick\nstate c <<choice>>\nRun --> c\nc --> Run : no\nc --> c : wait": 2,
    'package "Shop" as s {\n component Web as w\n}\ncomponent X\nX --> w\nw --> w : poll\ns --> s : all': 2,
    "component A\ncomponent B\nA --> B\nA <--> A : both\nA <-- A : in\nA --> A": 3,
  };
  for (const [source, count] of Object.entries(sources))
    for (const flow of ["", "left to right direction\n"]) {
      const result = await render(`@startuml\n${flow}${source}\n@enduml`);
      assert.deepEqual(result.diagnostics, []);
      const loops = loopsOf(result);
      assert.equal(loops.length, count, source);
      const { nodes, groups } = result.layout;
      for (const loop of loops) checkLoop(loop, nodes[loop.from] ?? groups[loop.from], source);
    }
});

/** Several loops of one node lie around each other. */
function checkNested(loops, text) {
  for (const [i, a] of loops.entries())
    for (const b of loops.slice(i + 1)) {
      const axis = a.points[0][0] === a.points[1][0] ? 0 : 1;
      const [p, q] = [a, b].map((e) => rangeOf(e.points, axis));
      assert.ok(q[0] <= p[0] - 8 && q[1] >= p[1] + 8, `${text}: ends too close`);
      const reach = Math.abs(a.points[1][1 - axis] - b.points[1][1 - axis]);
      assert.ok(reach >= 10, `${text}: loops too close`);
      if (a.label && b.label) assert.ok(isApart(a.label, b.label), `${text}: labels`);
    }
}

test("several loops of a node lie around each other", async () => {
  for (const direction of ["TB", "LR"])
    for (const shape of ["rectangle", "cloud", "usecase"]) {
      const nodes = [{ id: "a", shape }, "b"];
      const data = graph(direction, nodes, ["a a one", "a a two", "a a three", "a a", "a b"]);
      const result = await renderGraph(data);
      const loops = loopsOf(result);
      for (const loop of loops) checkLoop(loop, result.layout.nodes.a, `${direction} ${shape}`);
      checkNested(loops, `${direction} ${shape}`);
    }
});

test("states with several loops become large enough for them", async () => {
  for (const flow of ["", "left to right direction\n"])
    for (const count of [2, 3])
      for (const text of ["", "Run : with a description\n"]) {
        const lines = ["tick", "retry", "reload"]
          .slice(0, count)
          .map((l) => `Run --> Run : ${l}\n`);
        const source = `@startuml\n${flow}state Run\n${text}${lines.join("")}@enduml`;
        const result = await render(source, { kind: "state" });
        const loops = loopsOf(result);
        assert.equal(loops.length, count);
        for (const loop of loops) checkLoop(loop, result.layout.nodes.Run, source);
        checkNested(loops, source);
      }
});

test("a loop in a kept layout looks like the one of a new layout", async () => {
  const shapeOf = (result) => {
    const { x, y } = result.layout.nodes.a;
    return loopsOf(result).map(({ points, label }) => ({
      points: points.map((p) => [Math.round(p[0] - x), Math.round(p[1] - y)]),
      label: label && [Math.round(label.x - x), Math.round(label.y - y)],
    }));
  };
  for (const direction of ["TB", "LR"]) {
    const nodes = [{ id: "a", label: "A node" }, "b"];
    const edges = ["a b"];
    let { layout } = await renderGraph(graph(direction, nodes, edges));
    for (const loop of ["a a", "a a second", "a a third"]) {
      edges.push(loop);
      const data = graph(direction, nodes, edges);
      const kept = await renderGraph(data, { previousLayout: stored(layout) });
      assert.deepEqual(kept.diagnostics, []);
      const [mine, fresh] = [kept, await renderGraph(data)].map(shapeOf);
      for (const [i, { points, label }] of mine.entries()) {
        assert.deepEqual(points, fresh[i].points, `${direction} ${loop}`);
        if (!label) continue;
        const off = label.map((v, k) => Math.abs(v - fresh[i].label[k]));
        assert.ok(Math.max(...off) <= 1, `${direction} ${loop}: label ${off}`);
      }
      const again = await renderGraph(data, { previousLayout: stored(kept.layout) });
      assert.deepEqual(again.layout, kept.layout);
      layout = kept.layout;
    }
  }
});

test("neighbours and groups make room for a new loop", async () => {
  for (const direction of ["TB", "LR"]) {
    const nodes = [
      { id: "g", group: true },
      ..."abcd".split("").map((id) => ({ id, parent: "g" })),
    ];
    const { layout } = await renderGraph(graph(direction, nodes, ["a b", "a c", "a d"]));
    const data = graph(direction, nodes, ["a b", "a c", "a d", "c c again"]);
    const result = await renderGraph(data, { previousLayout: stored(layout) });
    const [loop] = loopsOf(result);
    checkLoop(loop, result.layout.nodes.c, direction);
    const [x, x2, y, y2] = [0, 1].flatMap((axis) => rangeOf(loop.points, axis));
    const g = result.layout.groups.g;
    assert.ok(x > g.x && y > g.y && x2 < g.x + g.width && y2 < g.y + g.height, "in its group");
    for (const id of ["a", "b", "d"]) {
      const node = result.layout.nodes[id];
      assert.ok(isApart({ x, y, width: x2 - x, height: y2 - y }, node), `${direction} ${id}`);
      assert.ok(isApart(loop.label, node), `${direction} label, ${id}`);
    }
  }
});

test("the loops of other nodes keep their room when something moves", async () => {
  for (const direction of ["TB", "LR"]) {
    const nodes = ["o", "a", "b", "c"];
    const edges = ["o a", "o b", "o c"];
    const data = graph(direction, nodes, edges);
    const loop = (id, label) => ({ from: id, to: id, endHead: "arrow", label });
    data.edges.push(loop("b", "checks its own state"));
    let result = await renderGraph(data);
    for (const label of ["refresh every minute", "retry\nafter\na\nfailure"]) {
      data.edges.push(loop("c", label));
      result = await renderGraph(data, { previousLayout: stored(result.layout) });
      assert.deepEqual(result.diagnostics, []);
      for (const { from, label: box } of loopsOf(result))
        for (const [id, node] of Object.entries(result.layout.nodes))
          assert.ok(isApart(box, node), `${direction}: label of ${from} on ${id}`);
    }
  }
});

test("a new loop stays in its group, and the next render changes nothing", async () => {
  // The line to o ends where the loop would go first.
  const first = ["p n0", "n0 o", "n0 n0 poll"];
  for (let seed = 0; seed <= 150; seed++) {
    let s = seed * 7919;
    const random = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const below = (n) => Math.floor(random() * n);
    const count = seed ? 1 + below(5) : 1;
    const ids = ["o", "p", ...Array.from({ length: count }, (_, i) => `n${i}`)];
    const nodes = [
      { id: "g", group: true, label: "Group" },
      ...ids.map((id, i) => ({ id, ...(i > 1 && { parent: "g" }) })),
    ];
    const inner = `n${below(count)}`;
    const lines = Array.from({ length: 1 + below(6) }, () => {
      const from = below(ids.length);
      return `${ids[from]} ${ids[(from + 1 + below(ids.length - 1)) % ids.length]}`;
    });
    const steps = seed ? [...lines, `${inner} ${inner} ${random() < 0.5 ? "poll" : ""}`] : first;
    const direction = seed % 2 ? "LR" : "TB";
    const text = `${direction}: ${steps}`;
    let result = await renderGraph(graph(direction, nodes, steps.slice(0, seed ? -2 : 1)));
    for (const end of seed ? [-1, undefined] : [2, undefined]) {
      const data = graph(direction, nodes, steps.slice(0, end));
      result = await renderGraph(data, { previousLayout: stored(result.layout) });
      assert.deepEqual(result.diagnostics, []);
    }
    const { g } = result.layout.groups;
    const [{ points, label }] = loopsOf(result);
    const corners = label ? [[label.x, label.y]] : [];
    if (label) corners.push([label.x + label.width, label.y + label.height]);
    for (const [x, y] of [...points, ...corners])
      assert.ok(x > g.x && y > g.y && x < g.x + g.width && y < g.y + g.height, `out, ${text}`);
    const again = await renderGraph(graph(direction, nodes, steps), {
      previousLayout: stored(result.layout),
    });
    assert.deepEqual(again.layout, result.layout, text);
  }
});

test("a loop that would run through its group when that grows gets a new route", async () => {
  const nodes = [
    { id: "g", group: true, label: "Group" },
    { id: "a", parent: "g" },
  ];
  const data = graph("TB", nodes, ["a a", "g g", "g a"]);
  const previousLayout = stored((await renderGraph(data)).layout);
  // Earlier versions led such a loop around three sides, and drew no loop at the node.
  const { groups, nodes: boxes, edges } = previousLayout;
  Object.assign(groups.g, { x: 0, y: 10, width: 130, height: 110 });
  Object.assign(boxes.a, { x: 30, y: 56 });
  const routes = {
    "a->a#1": "30,78 30,78",
    "g->g#1": "20,120 20,130 140,130 140,-20 80,-20 80,10",
    "g->a#1": "70,10 70,56",
  };
  for (const [id, text] of Object.entries(routes))
    edges[id].points = text.split(" ").map((p) => p.split(",").map(Number));
  const result = await renderGraph(data, { previousLayout });
  assert.deepEqual(result.diagnostics, []);
  const { g } = result.layout.groups;
  assert.ok(g.width > 130, "the group grew");
  checkLoop(
    loopsOf(result).find((e) => e.from === "g"),
    g,
    "group",
  );
});

test("a further loop in a kept layout goes to the side of the first one", async () => {
  for (const direction of ["TB", "LR"]) {
    const nodes = [{ id: "g", group: true, label: "Group" }, { id: "a", parent: "g" }, "b"];
    const edges = ["b a", "g g first"];
    const data = graph(direction, nodes, edges);
    const { layout } = await renderGraph(data);
    const axis = direction === "TB" ? 0 : 1;
    const isAfter = ({ groups: { g }, edges: all }) =>
      Object.values(all)
        .filter((e) => e.from === e.to)
        .map((e) => e.points[1][axis] > (axis ? g.y : g.x));
    const [side] = isAfter(layout);
    data.edges.push(...graph(direction, [], ["g g second"]).edges);
    const kept = await renderGraph(data, { previousLayout: stored(layout) });
    assert.deepEqual(kept.diagnostics, []);
    assert.deepEqual(isAfter(kept.layout), [side, side], direction);
  }
});

test("a stored layout that cannot be used leaves nothing behind", async () => {
  // To move so many nodes apart, which are all in one place, needs too much work.
  const nodes = Array.from({ length: 300 }, (_, i) => `n${i}`);
  const edges = Array.from({ length: 60 }, (_, i) => `n${i} n${i + 1}`);
  const { layout } = await renderGraph(graph("TB", nodes, edges));
  for (const node of Object.values(layout.nodes)) node.x = node.y = 0;
  for (let i = 0; i < 300; i += 3) edges.push(`n${i} n${i} label`);
  const data = graph("TB", nodes, edges);
  const result = await renderGraph(data, { previousLayout: stored(layout) });
  assert.match(result.diagnostics[0]?.message ?? "", /^previousLayout was not used/);
  assert.deepEqual(result.layout, (await renderGraph(data)).layout);
});

test("a loop without a length in a stored layout gets a new route", async () => {
  const data = graph("TB", ["a", "b"], ["a a again", "a b"]);
  const fresh = await renderGraph(data);
  for (const points of [
    [
      [0, 0],
      [0, 0],
    ],
    [
      [0, 5],
      [0, 40],
    ],
    [
      [10, 0],
      [40, 0],
      [10, 0],
    ],
  ]) {
    const previousLayout = stored(fresh.layout);
    const { x, y } = previousLayout.nodes.a;
    previousLayout.edges["a->a#1"].points = points.map((p) => [x + p[0], y + p[1]]);
    const result = await renderGraph(data, { previousLayout });
    assert.deepEqual(result.diagnostics, []);
    checkLoop(loopsOf(result)[0], result.layout.nodes.a, JSON.stringify(points));
    assert.deepEqual(result.layout.nodes, fresh.layout.nodes);
  }
});

test("loops with status marks, positions, rows and collapsed groups", async () => {
  const status = { status: { state: "warning" }, badges: ["v1"] };
  const nodes = [
    { id: "g", group: true },
    { id: "a", parent: "g", ...status },
    { id: "b", parent: "g" },
  ];
  const data = graph("TB", nodes, ["a a again", "a b", "g g all"]);
  const open = await renderGraph(data, { collapsible: true });
  checkLoop(open.layout.edges["a->a#1"], open.layout.nodes.a, "status");
  checkLoop(open.layout.edges["g->g#1"], open.layout.groups.g, "group");

  const closed = await renderGraph(data, { collapsible: true, collapsed: ["g"] });
  assert.deepEqual(Object.keys(closed.layout.edges), ["g->g#1"], "the loop inside is hidden");
  checkLoop(closed.layout.edges["g->g#1"], closed.layout.nodes.g, "collapsed");
  const back = await renderGraph(data, {
    collapsible: true,
    previousLayout: stored(closed.layout),
  });
  checkLoop(back.layout.edges["a->a#1"], back.layout.nodes.a, "expanded again");

  const placed = await renderGraph(data, { positions: { a: { x: 400, y: 300 } } });
  assert.equal(placed.layout.nodes.a.x + placed.layout.origin.x, 400);
  checkLoop(placed.layout.edges["a->a#1"], placed.layout.nodes.a, "position");

  const many = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, parent: "g" }));
  for (const direction of ["TB", "LR"]) {
    const rows = await renderGraph(
      graph(direction, [{ id: "g", group: true }, ...many], ["n4 n4 again", "n7 n7"]),
      { aspectRatio: 1.5 },
    );
    const cells = Object.entries(rows.layout.nodes);
    assert.ok(new Set(cells.map(([, n]) => n.x)).size > 1);
    assert.ok(new Set(cells.map(([, n]) => n.y)).size > 1);
    for (const loop of loopsOf(rows)) {
      checkLoop(loop, rows.layout.nodes[loop.from], "row");
      const [x, x2, y, y2] = [0, 1].flatMap((axis) => rangeOf(loop.points, axis));
      for (const [id, n] of cells)
        if (id !== loop.from)
          assert.ok(isApart({ x, y, width: x2 - x, height: y2 - y }, n), `${direction} ${id}`);
    }
  }
});

/** Distance of a point to what is drawn: lines, rectangles with round corners and ellipses. */
function distanceTo([px, py], element) {
  const { x, y, width: w, height: h } = element;
  if (element.type === "ellipse") {
    let best = Infinity;
    for (let i = 0; i < 720; i++) {
      const t = (i * Math.PI) / 360;
      const at = [x + (w / 2) * (1 + Math.cos(t)), y + (h / 2) * (1 + Math.sin(t))];
      best = Math.min(best, Math.hypot(at[0] - px, at[1] - py));
    }
    return best;
  }
  let points = element.points?.map((p) => [x + p[0], y + p[1]]);
  if (element.type === "rectangle") {
    const r = element.roundness ? Math.min(32, w / 4, h / 4) : 0;
    points = [];
    for (const [cx, cy, from] of [
      [x + w - r, y + r, -90],
      [x + w - r, y + h - r, 0],
      [x + r, y + h - r, 90],
      [x + r, y + r, 180],
    ])
      for (let i = 0; i <= 12; i++) {
        const t = ((from + i * 7.5) * Math.PI) / 180;
        points.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
      }
    points.push(points[0]);
  }
  if (!points) return Infinity;
  return points.slice(1).reduce((best, b, i) => {
    const a = points[i];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const part = ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1);
    const t = Math.min(1, Math.max(0, part));
    return Math.min(best, Math.hypot(a[0] + dx * t - px, a[1] + dy * t - py));
  }, Infinity);
}

/** Every end of an arrow at `id` with its distance to the drawn outline. */
function gapsAt(result, id) {
  const { elements } = result.excalidraw;
  const isPart = (e) => e.customData?.excaliplantElement?.id === id && e.type !== "arrow";
  const outline = elements.filter((e) => isPart(e) && e.strokeColor !== "transparent");
  const gaps = [];
  for (const e of elements) {
    const own = e.customData?.excaliplantElement;
    if (e.type !== "arrow" || own?.kind !== "edge") continue;
    const at = (p) => [e.x + p[0], e.y + p[1]];
    for (const [end, p] of [
      [own.from, e.points[0]],
      [own.to, e.points[e.points.length - 1]],
    ])
      if (end === id) gaps.push(Math.min(...outline.map((o) => distanceTo(at(p), o))));
  }
  return gaps;
}

test("lines end at the visible border of every group, from all sides", async () => {
  // Lines reach the top and bottom in one direction, the left and right in the other.
  for (const direction of ["TB", "LR"])
    for (const shape of shapes)
      for (const label of ["G", "A title that is wider than the content"]) {
        const nodes = [
          { id: "g", label, shape },
          { id: "k1", parent: "g" },
          { id: "k2", parent: "g" },
          ...["a", "b", "c", "d", "e", "f"],
        ];
        const edges = ["a g", "b g", "c g", "g d", "g e", "g f", "g g"];
        const result = await renderGraph(graph(direction, nodes, edges));
        const gaps = gapsAt(result, "g");
        assert.equal(gaps.length, 8);
        // The cloud is a curve through its points, which is measured as straight lines here.
        const most = shape === "cloud" ? 6 : 0.6;
        const text = `${direction} ${shape} "${label}": ${gaps.map((n) => n.toFixed(1))}`;
        assert.ok(Math.max(...gaps) <= most, text);
        // Beside a tab there is nothing to end at.
        if (direction === "LR" && ["package", "folder"].includes(shape)) {
          const { x, y, width, titleHeight } = result.layout.groups.g;
          for (const e of edgesOf(result))
            for (const p of e.from === "g" ? [e.points[0]] : [])
              if (Math.abs(p[0] - x - width) < 1) assert.ok(p[1] > y + titleHeight, text);
        }
      }
});

test("lines end at the visible border of collapsed groups", async () => {
  for (const direction of ["TB", "LR"])
    for (const shape of shapes) {
      const nodes = [{ id: "g", shape }, { id: "k", parent: "g" }, "a", "b", "c", "d"];
      const data = graph(direction, nodes, ["a g", "b g", "g c", "g d", "g g"]);
      const result = await renderGraph(data, { collapsed: ["g"], collapsible: true });
      const { icon } = result.model.nodes.get("g").data.geo;
      if (icon) continue; // Lines at a small picture end at its box.
      const gaps = gapsAt(result, "g");
      const most = shape === "cloud" ? 6 : 0.6;
      assert.ok(Math.max(...gaps) <= most, `${direction} ${shape}: ${gaps}`);
    }
});

test("no line is moved onto another one because of a title", async () => {
  for (let seed = 1; seed <= 150; seed++) {
    let s = seed * 7919;
    const random = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const below = (n) => Math.floor(random() * n);
    const groups = Array.from({ length: 2 + below(4) }, (_, i) => ({
      id: `g${i}`,
      group: true,
      label: `Group ${i} ${"with a long title ".repeat(1 + below(3))}`,
      shape: ["package", "rectangle", "node", "frame", "cloud", "database"][below(6)],
      ...(i && random() < 0.4 && { parent: `g${below(i)}` }),
    }));
    const count = 6 + below(8);
    const nodes = Array.from({ length: count }, (_, i) => ({
      id: `n${i}`,
      ...(random() < 0.75 && { parent: `g${below(groups.length)}` }),
    }));
    const edges = Array.from({ length: Math.round(count * 1.5) }, () => {
      const to = random() < 0.15 ? `g${below(groups.length)}` : `n${below(count)}`;
      return `n${below(count)} ${to}${random() < 0.4 ? " label" : ""}`;
    });
    const data = graph(seed % 2 ? "TB" : "LR", [...groups, ...nodes], edges);
    const routes = edgesOf(await renderGraph(data, { collapsible: true })).map((e) => e.points);
    for (const [i, a] of routes.entries())
      for (const b of routes.slice(i + 1))
        assert.ok(sharedLength(a, b) <= 8, `seed ${seed}: ${JSON.stringify([a, b])}`);
  }
});

test("several lines find a way around the tab of a package", async () => {
  const source = `@startuml
component n0
package "Payments" as p {
  component n1
  component n2
  component n3
}
n1 --> n2
n0 --> n2
n1 --> n3
n0 --> n2
n0 --> n2
@enduml`;
  const result = await render(source);
  assert.equal(qualityOf(result).titles, 0, "lines through the title");
  const routes = edgesOf(result).map((e) => e.points);
  for (const [i, a] of routes.entries())
    for (const b of routes.slice(i + 1)) assert.ok(sharedLength(a, b) <= 1, "lines on each other");
});

test("the way around a tab crosses no other title and as few lines as possible", async () => {
  const label = "A longer package title";
  const group = (id, parent) => ({ id, group: true, shape: "package", label, parent });
  const nodes = [group("g0"), group("g1", "g0"), group("g2", "g1")];
  nodes.push({ id: "n0", parent: "g0" }, { id: "n1", parent: "g1" }, "n2", "n3");
  nodes.push({ id: "n4", parent: "g0" });
  const edges = ["n1 n4", "n1 n3 calls", "n3 n4", "n3 n4"];
  const { titles, foreign, crossings } = qualityOf(await renderGraph(graph("TB", nodes, edges)));
  assert.deepEqual({ titles, foreign, crossings }, { titles: 0, foreign: 0, crossings: 0 });
});

test("no line stays beside the tab of a package that was expanded", async () => {
  const kids = ["k1", "k2", "k3", "k4"].map((id) => ({ id, parent: "s" }));
  const shop = { id: "s", group: true, shape: "package", label: "Shop" };
  const data = graph("LR", [shop, ...kids, "b", "c"], ["s b", "s c", "k1 k2", "k2 k3"]);
  const options = { collapsible: true };
  const closed = await renderGraph(data, { ...options, collapsed: ["s"] });
  const { layout, diagnostics } = await renderGraph(data, {
    ...options,
    previousLayout: stored(closed.layout),
  });
  assert.deepEqual(diagnostics, []);
  const s = layout.groups.s;
  const ends = Object.values(layout.edges).filter((e) => e.from === "s" && e.points[0][0] > s.x);
  const right = ends.filter((e) => Math.abs(e.points[0][0] - s.x - s.width) < 1);
  assert.ok(right.length, "one line leaves the package at the right");
  for (const e of right) assert.ok(e.points[0][1] > s.y + s.titleHeight, `${e.points}`);
});

test("groups of every shape can have an empty label", async () => {
  for (const shape of shapes)
    for (const label of ["", " ", "\n"])
      for (const options of [{}, { collapsible: true }, { collapsible: true, collapsed: ["g"] }]) {
        const nodes = [{ id: "g", label, shape }, { id: "k", parent: "g" }, "a"];
        const result = await renderGraph(graph("TB", nodes, ["a g", "k k", "g g"]), options);
        assert.doesNotMatch(await result.toSvg(), /NaN|Infinity/, shape);
      }
  const { layout } = await render('@startuml\nframe "" as f {\n component A\n}\n@enduml');
  assert.ok(Number.isFinite(layout.groups.f.width));
});

test("a long title makes a group wide, not tall", async () => {
  const title = "A title that is much longer than the content of this group";
  for (const direction of ["TB", "LR"])
    for (const shape of ["rectangle", "package", "frame", "node", "cloud"]) {
      const groupOf = async (label) => {
        const nodes = [
          { id: "o", shape },
          { id: "g", label, shape, parent: "o" },
          { id: "k", parent: "g" },
        ];
        const { layout } = await renderGraph(graph(direction, nodes, []));
        return { g: layout.groups.g, k: layout.nodes.k };
      };
      const [short, long] = [await groupOf("G"), await groupOf(title)];
      const text = `${direction} ${shape}`;
      assert.ok(long.g.width >= long.g.titleWidth && long.g.width > 300, text);
      assert.ok(Math.abs(long.g.height - short.g.height) < 1, `${text}: ${long.g.height}`);
      if (direction === "TB") {
        const off = long.k.x + long.k.width / 2 - long.g.x - long.g.width / 2;
        assert.ok(Math.abs(off) < 1, `${text}: the content is in the middle`);
      }
    }
});
