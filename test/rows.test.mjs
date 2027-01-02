// Contracts of `rows`: a line of many elements becomes rows and columns, their
// lines share lanes, and everything below the threshold stays as it was.

import { test } from "node:test";
import assert from "node:assert/strict";
import { render, renderGraph, renderPlantUml } from "../src/index.mjs";
import { clearLayoutCache, layoutCacheStats } from "../src/diagrams/graph/elk_runner.mjs";
import { nextPlace } from "../src/diagrams/graph/row_places.mjs";
import { exampleSources, prng } from "../scripts/elk-corpus.mjs";
import {
  mergedLooks,
  problemsOf,
  qualityOf,
  randomDiagram,
  sourceOf,
  unclearCrossings,
} from "./graph_geometry.mjs";
import { fileURLToPath } from "node:url";

/** What a host does between two renders. */
const stored = (value) => JSON.parse(JSON.stringify(value));

const wrap = (lines, lr = false) =>
  ["@startuml", ...(lr ? ["left to right direction"] : []), ...lines, "@enduml"].join("\n");
const names = (count, prefix = "s") => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
const parts = (ids) => ids.map((id) => `component "Service ${id.replace(/.*\D/, "")}" as ${id}`);
const inGroup = (lines, id = "G", title = "Group") => [
  `package "${title}" as ${id} {`,
  ...lines,
  "}",
];
const steps = (ids) => ids.slice(1).map((id, i) => `${ids[i]} --> ${id}`);

/** Contents of a group with `n` elements, as in the table of the ticket and beyond. */
const CASES = {
  "no connections": (ids) => inGroup(parts(ids)),
  "one switch in the group": (ids) => [
    ...inGroup(['node "Switch" as sw', ...parts(ids)]),
    ...ids.map((id) => `sw --> ${id}`),
  ],
  "one switch outside": (ids) => [
    'node "Switch" as sw',
    ...inGroup(parts(ids)),
    ...ids.map((id) => `sw --> ${id}`),
  ],
  "between two elements": (ids) => [
    'node "Balancer" as lb',
    'database "Store" as db',
    ...inGroup(parts(ids)),
    ...ids.flatMap((id) => [`lb --> ${id}`, `${id} --> db`]),
  ],
  "a chain": (ids) => [...inGroup(parts(ids)), ...steps(ids)],
  "a nested group": (ids) => inGroup(inGroup([...parts(ids), 'node "Other" as other'], "Inner")),
};

const middle = (n) => [n.x + n.width / 2, n.y + n.height / 2];
/** New places are rounded to whole pixels. */
const assertNear = (a, b, about) =>
  assert.ok(Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1, `${about}: ${a}, not ${b}`);
const unique = (values, near) =>
  values.sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > near);

/** Rows and columns of the centres of some elements. */
function gridOf({ layout }, ids, near = 0.6) {
  const at = ids.map((id) => middle(layout.nodes[id]));
  const [columns, rows] = [0, 1].map((axis) =>
    unique(
      at.map((p) => p[axis]),
      near,
    ),
  );
  const places = at.map(([x, y]) => [
    rows.findIndex((r) => Math.abs(r - y) <= near),
    columns.findIndex((c) => Math.abs(c - x) <= near),
  ]);
  return { columns, rows, places };
}

/** Aligned, in source order, with equal spacing. */
function assertGrid(result, ids, about, slack = 1) {
  const { columns, rows, places } = gridOf(result, ids);
  assert.ok(rows.length > 1 && columns.length > 1, `${about}: ${rows.length}×${columns.length}`);
  const isByRow = places[1][0] === places[0][0];
  const length = isByRow ? columns.length : rows.length;
  places.forEach(([row, column], i) => {
    const wanted = [Math.floor(i / length), i % length];
    assert.deepEqual(isByRow ? [row, column] : [column, row], wanted, `${about}: ${ids[i]}`);
  });
  const boxes = ids.map((id) => result.layout.nodes[id]);
  for (const [axis, size, lines] of [
    ["x", "width", columns],
    ["y", "height", rows],
  ]) {
    // Between the columns stands the same free space, beside the widest of their elements.
    const gaps = lines.slice(1).map((line, i) => {
      const near = (at) => boxes.filter((b) => Math.abs(b[axis] + b[size] / 2 - at) <= 0.6);
      const end = Math.max(...near(lines[i]).map((b) => b[axis] + b[size]));
      return Math.min(...near(line).map((b) => b[axis])) - end;
    });
    const usual = Math.min(...gaps);
    // One of them can also hold the line that all lanes come from.
    const wider = gaps.filter((gap) => gap > usual + slack);
    assert.ok(wider.length <= 1 && wider.every((gap) => gap < 2 * usual), `${about}: ${gaps}`);
  }
}

/** No line on a label, a title, or beside a node, and none that leaves its group. */
function assertClean(result, about) {
  assert.deepEqual(problemsOf(result.layout), [], about);
  const { labels, titles, foreign, leaving, close, jogs } = qualityOf(result);
  assert.deepEqual(
    { labels, titles, foreign, leaving, close, jogs },
    { labels: 0, titles: 0, foreign: 0, leaving: 0, close: 0, jogs: 0 },
    about,
  );
}

const ratioOf = ({ width, height }) => width / height;

/** Size of everything in a layout. */
function sizeOf({ layout }) {
  const all = [...Object.values(layout.nodes), ...Object.values(layout.groups)];
  const [width, height] = [
    ["x", "width"],
    ["y", "height"],
  ].map(
    ([at, size]) =>
      Math.max(...all.map((n) => n[at] + n[size])) - Math.min(...all.map((n) => n[at])),
  );
  return { width, height };
}

const startOf = ({ layout }, id) => String(layout.edges[id].points[0]);

for (const [name, contentOf] of Object.entries(CASES))
  for (const lr of [false, true])
    test(`many elements stand in rows: ${name}, ${lr ? "left to right" : "top to bottom"}`, async () => {
      for (const count of [12, 30, 77]) {
        const ids = names(count);
        const about = `${name} ${count}`;
        const result = await render(wrap(contentOf(ids), lr), { strict: true });
        assertClean(result, about);
        assertGrid(result, ids, about);
        for (const [id, group] of Object.entries(result.layout.groups)) {
          const ratio = ratioOf(group);
          assert.ok(ratio > 1 / 3 && ratio < 3, `${about}: ${id} ${ratio}`);
        }
      }
    });

test("the checks see a line that does not reach its element", () => {
  const box = (x, y) => ({ x, y, width: 80, height: 40, parent: null });
  const layoutWith = (...points) => ({
    nodes: { a: box(0, 0), b: box(0, 100) },
    groups: {},
    edges: { ab: { from: "a", to: "b", points } },
  });
  assert.deepEqual(problemsOf(layoutWith([40, 40], [40, 100])), []);
  for (const end of [92, 108])
    assert.deepEqual(problemsOf(layoutWith([40, 40], [40, end])), ["ab does not touch b"]);
});

test("groups in groups keep a balanced shape at every level", async () => {
  const nested = (depth, count) => {
    if (!depth) return [];
    const own = names(count, `d${depth}s`);
    return inGroup([...nested(depth - 1, count), ...parts(own)], `g${depth}`);
  };
  for (const lr of [false, true])
    for (const count of [12, 30]) {
      const result = await render(wrap(nested(5, count), lr));
      const about = `${lr ? "LR" : "TB"} ${count}`;
      assertClean(result, about);
      for (let depth = 1; depth <= 5; depth++) {
        assertGrid(result, names(count, `d${depth}s`), `${about} ${depth}`);
        const ratio = ratioOf(result.layout.groups[`g${depth}`]);
        assert.ok(ratio > 1 / 3 && ratio < 3, `${about} ${depth}: ${ratio}`);
      }
    }
});

test("a line that is not too long stays as it is", async () => {
  for (const contentOf of Object.values(CASES))
    for (const lr of [false, true])
      for (const count of [2, 6, 7]) {
        const source = wrap(contentOf(names(count)), lr);
        const [normal, without] = [await render(source), await render(source, { rows: false })];
        assert.deepEqual(normal.excalidraw, without.excalidraw);
      }
  // With ratio targets as well, as long as there is nothing to arrange.
  for (let seed = 0; seed < 60; seed++) {
    const d = randomDiagram(seed);
    if (d.nodes.length > 8) continue;
    for (const aspectRatio of [undefined, 1]) {
      const normal = await render(sourceOf(d), { kind: "component", aspectRatio });
      const without = await render(sourceOf(d), { kind: "component", aspectRatio, rows: false });
      assert.deepEqual(normal.excalidraw, without.excalidraw, `seed ${seed}`);
    }
  }
});

test("no example changes", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  for (const { name, src } of exampleSources(root)) {
    const normal = await render(src);
    if (!normal.layout) continue;
    assert.deepEqual(normal.layout, (await render(src, { rows: false })).layout, name);
  }
});

test("rows: false leaves every line as long as it is", async () => {
  const ids = names(30);
  const line = await render(wrap(CASES["no connections"](ids)), { rows: false });
  assert.equal(gridOf(line, ids).rows.length, 1);
  const { G } = line.layout.groups;
  assert.ok(G.width > 4000 && G.height < 150);
  assert.deepEqual(
    await renderPlantUml(wrap(CASES["no connections"](ids)), { rows: false }),
    line.excalidraw,
  );
  const data = {
    version: 1,
    nodes: [{ id: "G" }, ...ids.map((id) => ({ id, parent: "G" }))],
  };
  assertGrid(await renderGraph(data), ids, "graph data");
  assert.equal(gridOf(await renderGraph(data, { rows: false }), ids).rows.length, 1);
});

test("rows must be true or false", async () => {
  for (const rows of [null, 0, 1, "false", {}, []]) {
    await assert.rejects(render("@startuml\nA -> B\n@enduml", { rows }), TypeError);
    await assert.rejects(renderGraph({ version: 1, nodes: [{ id: "a" }] }, { rows }), TypeError);
  }
  await render("@startuml\nA -> B\n@enduml", { rows: true });
});

test("the top level of a left-to-right diagram gets rows", async () => {
  const ids = names(30);
  assertGrid(await render(wrap(parts(ids), true)), ids, "no connections");
  const hub = [...parts(ids), 'node "Switch" as sw', ...ids.map((id) => `sw --> ${id}`)];
  for (const lr of [false, true]) {
    const result = await render(wrap(hub, lr));
    assertGrid(result, ids, "switch");
    assertClean(result, "switch");
  }
});

/** A site with everything at once: sensors, devices at a switch, steps, racks, links to the outside. */
const SITE = [
  'cloud "Internet" as net',
  'node "Firewall" as fw',
  'component "Monitoring" as mon',
  'package "Site" as A {',
  ...names(14, "sen").map((id, i) => `component "Sensor ${i + 1}" as ${id}`),
  'node "Switch" as sw',
  ...names(12, "dev").map((id, i) => {
    const label = ["Server", "Db", "A server with a long name", "Backup host", "X"][i % 5];
    return `component "${label} ${i + 1}" as ${id}`;
  }),
  ...names(10, "job").map((id, i) => `component "Step ${i + 1}" as ${id}`),
  ...[1, 2, 3].flatMap((k) => [`node "Rack ${k}" as K${k} {`, ...parts(names(9, `k${k}x`)), "}"]),
  "}",
  "net --> fw",
  "fw --> sw",
  ...names(12, "dev").map((id) => `sw --> ${id}`),
  ...steps(names(10, "job")),
  "dev3 --> mon",
  "dev7 --> mon",
  "mon --> job1",
  "note right of dev5 : Replaced\\nlast week",
  "sw --> K1",
];

test("a group with mixed content: each part gets its own rows", async () => {
  for (const lr of [false, true]) {
    const result = await render(wrap(SITE, lr), { strict: true });
    assert.deepEqual(problemsOf(result.layout), []);
    assertGrid(result, names(14, "sen"), "sensors");
    for (const k of [1, 2, 3]) assertGrid(result, names(9, `k${k}x`), `rack ${k}`);
    const { rows, columns } = gridOf(result, names(12, "dev"));
    assert.ok(rows.length > 1 && columns.length > 1, "devices");
    const ratio = ratioOf(result.layout.groups.A);
    assert.ok(ratio > 1 / 3 && ratio < 3, `${ratio}`);
    const { labels, titles, foreign, leaving } = qualityOf(result);
    assert.deepEqual(
      { labels, titles, foreign, leaving },
      { labels: 0, titles: 0, foreign: 0, leaving: 0 },
    );
    const line = await render(wrap(SITE, lr), { rows: false });
    const edgesOf = ({ layout }) => Object.keys(layout.edges).sort();
    assert.deepEqual(edgesOf(result), edgesOf(line), "every connection is drawn");
  }
});

test("lines share lanes only at the element they have in common", async () => {
  const ids = names(24);
  const source = (lr) =>
    wrap(
      [
        'node "Switch A" as a',
        'node "Switch B" as b',
        ...inGroup(parts(ids)),
        ...ids.flatMap((id, i) => [`a --> ${id}`, ...(i % 3 ? [`b ..> ${id}`] : [])]),
      ],
      lr,
    );
  for (const lr of [false, true]) {
    const result = await render(source(lr));
    assertGrid(result, ids, "two switches");
    assertClean(result, "two switches");
    assert.equal(qualityOf(result).mergedUnrelated, 0);
  }
  // Lines that look different can be told apart all the way.
  const colored = ids.map((id, i) => `sw ${i % 2 ? "-[#red]->" : "-->"} ${id}`);
  const result = await render(wrap(['node "Switch" as sw', ...inGroup(parts(ids)), ...colored]));
  assert.notEqual(startOf(result, "sw->s1#1"), startOf(result, "sw->s2#1"));
  assert.equal(startOf(result, "sw->s1#1"), startOf(result, "sw->s3#1"));
  assert.equal(mergedLooks(result), 0);
});

test("lines that look different stay apart at every level", async () => {
  const racks = names(10, "r");
  const inRack = (rack) => names(10, `${rack}s`);
  const arrows = ["-->", "-[#red]->"];
  for (const lr of [false, true]) {
    const lines = [
      'node "Core" as core',
      ...racks.flatMap((rack) => inGroup(parts(inRack(rack)), rack)),
      ...racks.flatMap((rack, k) => inRack(rack).map((id) => `core ${arrows[k % 2]} ${id}`)),
    ];
    const result = await render(wrap(lines, lr));
    for (const rack of racks) assertGrid(result, inRack(rack), rack);
    // The lines enter each group where its lanes start, not through its title.
    assertClean(result, "racks");
    assert.equal(mergedLooks(result), 0, `${lr}`);
    const starts = racks.map((rack) => startOf(result, `core->${rack}s1#1`));
    assert.equal(new Set(starts).size, 2);
  }
});

test("lines of one hub that look different enter the rows apart from each other", async () => {
  for (const [count, lr, red] of [12, 16, 20, 24].flatMap((n) =>
    [false, true].flatMap((lr) => [[0, 3], [1], [0], [0, 1]].map((red) => [n, lr, red])),
  )) {
    const ids = names(count);
    const lines = [
      'node "Balancer" as H',
      'database "Store" as J',
      ...inGroup(parts(ids)),
      ...ids.flatMap((id, i) => [
        `H ${red.includes(i % 4) ? "-[#red]->" : "-->"} ${id}`,
        `${id} --> J`,
      ]),
    ];
    const result = await render(wrap(lines, lr), { kind: "component" });
    const about = `${count} elements, lr ${lr}, red ${red}`;
    assert.ok(gridOf(result, ids).rows.length > 1, about);
    assert.equal(mergedLooks(result, 10), 0, about);
    assert.deepEqual(problemsOf(result.layout), [], about);
  }
});

test("with more looks than lanes only the surplus stays out of the rows", async () => {
  const arrows = ["-->", "-[#red]->", "-[#blue]->", "..>", "-[bold]->", "-[#green]->"];
  const ids = names(40);
  // The later a look comes in the list, the fewer lines have it.
  const lookOf = (i) => Math.floor(Math.sqrt(i / 1.2)) % arrows.length;
  const content = (list) => [
    'node "Switch" as sw',
    ...inGroup(parts(ids)),
    ...ids.map((id, i) => `sw ${list[lookOf(i)]} ${id}`),
  ];
  for (const lr of [false, true]) {
    const result = await render(wrap(content(arrows), lr));
    assert.deepEqual(problemsOf(result.layout), []);
    assert.equal(mergedLooks(result), 0);
    const starts = new Map();
    ids.forEach((id, i) => {
      const at = startOf(result, `sw->${id}#1`);
      starts.set(at, [...(starts.get(at) ?? []), lookOf(i)]);
    });
    const shared = [...starts.values()].filter((looks) => looks.length > 1);
    assert.equal(shared.length, 4, "four lanes");
    for (const looks of shared) assert.equal(new Set(looks).size, 1, "one look in a lane");
    const { rows, columns } = gridOf(
      result,
      ids.filter((_, i) => shared.some(([look]) => look === lookOf(i))),
    );
    assert.ok(rows.length > 1 && columns.length > 1);
  }
});

/** Elements between two hubs, by the direction of the lines at the first and at the second one. */
const TWO_HUBS = {
  "both in front": (id) => [`a --> ${id}`, `b --> ${id}`],
  "both behind": (id) => [`${id} --> a`, `${id} --> b`],
  "on both sides": (id) => [`a --> ${id}`, `${id} --> b`],
};

for (const [name, linksOf] of Object.entries(TWO_HUBS))
  test(`lines of two hubs never cross like a branch: ${name}`, async () => {
    for (const lr of [false, true])
      for (const [count, share] of [
        [12, 1],
        [16, 3],
        [30, 1],
        [30, 4],
      ]) {
        const ids = names(count);
        const lines = [
          'node "Switch A" as a',
          'node "Switch B" as b',
          ...inGroup(parts(ids), "G", "A group with a title"),
          // Not every element has a line to the second hub.
          ...ids.flatMap((id, i) => linksOf(id).slice(0, share > 1 && i % share === 0 ? 1 : 2)),
        ];
        const about = `${lr ? "LR" : "TB"} ${count} ${share}`;
        const result = await render(wrap(lines, lr));
        assertClean(result, about);
        // Lines need more room than elements without one.
        assertGrid(result, ids, about, 6);
        assert.deepEqual(unclearCrossings(result, "a", "b"), [], about);
      }
  });

test("lines of two hubs outside do not cross on their way to the rows", async () => {
  const ids = names(24);
  // Which hubs an element belongs to, in the order in which the source names them.
  const hubsOf = {
    "every second one": (i) => (i % 2 ? "a" : "b"),
    "each one half": (i) => (i < 12 ? "b" : "a"),
    "all of them": () => "ba",
    "most at the one named last": (i) => (i % 4 ? "b" : "ab"),
  };
  for (const [name, of] of Object.entries(hubsOf))
    for (const lr of [false, true])
      for (const isBehind of [false, true]) {
        const lines = ids.flatMap((id, i) =>
          [...of(i)].map((hub) => (isBehind ? `${id} --> ${hub}` : `${hub} --> ${id}`)),
        );
        const source = ['node "Switch A" as a', 'node "Switch B" as b', ...inGroup(parts(ids))];
        const result = await render(wrap([...source, ...lines], lr));
        const about = `${name}, lr ${lr}, behind ${isBehind}`;
        assert.ok(Math.min(...Object.values(sizeOf(result))) > 400, about);
        assert.deepEqual(unclearCrossings(result, "a", "b"), [], about);
        assert.deepEqual(problemsOf(result.layout), [], about);
      }
});

test("between fork and join no line crosses like a branch", async () => {
  const ids = names(12, "S");
  const states = [
    "state f <<fork>>",
    "state j <<join>>",
    ...ids.map((id) => `state "State ${id}" as ${id}`),
    "[*] --> f",
    ...ids.flatMap((id) => [`f --> ${id}`, `${id} --> j`]),
    "j --> [*]",
  ];
  for (const lr of [false, true]) {
    const result = await render(wrap(states, lr));
    assertClean(result, "fork");
    assertGrid(result, ids, "fork");
    assert.deepEqual(unclearCrossings(result, "f", "j"), []);
  }
});

test("an element at a third hub stays out of the rows", async () => {
  const ids = names(24);
  const isThird = (i) => i % 4 === 0;
  const lines = [
    ...["a", "b", "c"].map((id) => `node "Switch ${id}" as ${id}`),
    ...inGroup(parts(ids)),
    ...ids.flatMap((id, i) => [
      `a --> ${id}`,
      `b --> ${id}`,
      ...(isThird(i) ? [`${id} --> c`] : []),
    ]),
  ];
  for (const lr of [false, true]) {
    const result = await render(wrap(lines, lr));
    assert.deepEqual(problemsOf(result.layout), []);
    const [others, own] = [true, false].map((third) => ids.filter((_, i) => isThird(i) === third));
    assertGrid(result, own, "two hubs");
    const { rows, columns } = gridOf(result, own);
    for (const id of others) {
      const [x, y] = middle(result.layout.nodes[id]);
      assert.ok(!rows.includes(y) || !columns.includes(x), id);
    }
  }
});

test("rows make the diagram at least a tenth smaller, or stay away", async () => {
  let [changed, rejected] = [0, 0];
  const check = async (source, aspectRatio, about) => {
    const options = { kind: "component", aspectRatio };
    const line = await render(source, { ...options, rows: false });
    const result = await render(source, options);
    if (JSON.stringify(line.layout) === JSON.stringify(result.layout)) return false;
    changed++;
    const stretch = Math.sqrt(aspectRatio ?? 1);
    const lengthOf = ({ width, height }) => width / stretch + height * stretch;
    const [before, after] = [line, result].map((one) => lengthOf(sizeOf(one)));
    // In large diagrams this is not always known.
    const { nodes, groups, edges } = result.layout;
    const isLarge = [nodes, groups, edges].flatMap((list) => Object.keys(list)).length > 400;
    const most = isLarge ? before : 0.9 * before;
    assert.ok(after <= most + 0.01, `${about}: ${after} instead of ${before}`);
    return true;
  };
  for (let seed = 200; seed < 230; seed++) {
    const { source } = crowded(seed);
    await check(source, seed % 3 ? undefined : 1 + (seed % 2), `seed ${seed}`);
  }
  // Nine wide steps beside each other are not much longer than three rows of them.
  for (const lr of [false, true])
    for (const count of [9, 10, 12]) {
      const ids = names(count);
      const wide = ids.map((id) => `component "A longer name for ${id}" as ${id}`);
      const links = ids.flatMap((id) => [`a --> ${id}`, `${id} --> b`, `${id} --> own${id}`]);
      const own = ids.map((id) => `component "${id}" as own${id}`);
      const lines = ["component a", "component b", ...inGroup([...wide, ...own]), ...links];
      if (!(await check(wrap(lines, lr), undefined, `${lr} ${count}`))) rejected++;
    }
  assert.ok(changed > 15, `${changed}`);
  assert.ok(rejected > 0, `${rejected}`);
});

test("nothing large is laid out only to compare it with rows", async () => {
  const [few, many] = [names(30), names(150)];
  const hubs = ["node A", "node B"];
  const runsOf = async (ids, links, lr) => {
    clearLayoutCache();
    const lines = [...hubs, ...inGroup(parts(ids)), ...ids.flatMap(links)];
    const result = await render(wrap(lines, lr), { kind: "component" });
    assert.ok(gridOf(result, ids, 10).rows.length > 1, lines.at(-1));
    return layoutCacheStats().elkRuns;
  };
  for (const lr of [false, true]) {
    // These surely stand in one line, which is longer than all the rows.
    for (const ids of [few, many])
      for (const linksOf of [
        (id) => [`A --> ${id}`, `${id} --> B`],
        (id) => [`A --> ${id}`, `B --> ${id}`],
        (id) => [`A --> ${id} : port`],
        (id, i) => [`A --> ${id}${i % 10 ? "" : " : port"}`],
      ])
        assert.equal(await runsOf(ids, linksOf, lr), 1, `${ids.length}: ${linksOf("x", 0)}`);
    // Here another way between the hubs leaves room for more lines.
    const open = (id, i) => [
      `A --> ${id}`,
      `${id} --> B`,
      ...(i ? [] : ["A --> c1", "c1 --> c2", "c2 --> c3", "c3 --> B"]),
    ];
    assert.equal(await runsOf(few, open, lr), 2);
    assert.equal(await runsOf(many, open, lr), 1);
  }
});

test("rank=same in DOT asks for one line", async () => {
  const ids = names(14, "n");
  const graph = (more) =>
    ["@startdot", "digraph {", ...ids.map((id) => `hub -> ${id}`), more, "}", "@enddot"].join("\n");
  const rowsOf = async (more) => gridOf(await render(graph(more)), ids).rows.length;
  assert.ok((await rowsOf("")) > 1);
  for (const more of [
    `{ rank=same; ${ids.join("; ")} }`,
    `subgraph line { rank = "same"; ${ids.join(" ")} }`,
    `{ graph [rank=min]; ${ids.join(" -> ")} [style=invis] }`.replace(/ -> /g, "; "),
  ])
    assert.equal(await rowsOf(more), 1, more);
  // A cluster has no rank, and one of a few elements concerns only those.
  assert.ok((await rowsOf(`subgraph cluster_a { rank=same; ${ids.join("; ")} }`)) > 1);
  assert.ok((await rowsOf("{ rank=same; n1; n2 }")) > 1);
  const cluster = "subgraph cluster_a { graph [rank=same, label=Rack]; n1; n2 }";
  assert.match(await (await render(graph(cluster))).toSvg(), />Rack</);
});

test("status marks, badges, labels and notes keep their space", async () => {
  const ids = names(18);
  const lines = (lr) => [
    ...ids.map((id, i) => `@status alias:${id} ${["ok", "error", "busy"][i % 3]} "state"`),
    ...ids.slice(0, 9).map((id) => `@badge alias:${id} "42"`),
    ...(lr ? ["left to right direction"] : []),
    'node "Switch" as sw',
    ...inGroup(parts(ids)),
    ...ids.map((id, i) => `sw --> ${id} : ${i % 2 ? `port ${i + 1}` : "a long link label"}`),
    "note right of s4 : Look here",
    "note bottom of s9 : And here",
  ];
  for (const lr of [false, true])
    for (const options of [{}, { theme: "plain" }, { liveStatus: true }]) {
      const result = await render(wrap(lines(lr)), { strict: true, ...options });
      assert.deepEqual(problemsOf(result.layout), []);
      const { rows, columns } = gridOf(result, ids);
      assert.ok(rows.length > 1 && columns.length > 1);
      const { labels, titles, close } = qualityOf(result);
      assert.deepEqual({ labels, titles, close }, { labels: 0, titles: 0, close: 0 });
      const labelled = Object.values(result.layout.edges).filter((e) => e.label);
      assert.equal(labelled.length, ids.length);
    }
});

test("a long flow in a group is cut, whatever hangs at it", async () => {
  const ids = names(24);
  const source = (lr, back) =>
    wrap(
      [
        "actor User as u",
        'database "Result" as res',
        ...inGroup([...parts(ids), 'component "Other way" as alt']),
        ...steps(ids).map((step, i) => `${step}${i % 4 === 1 ? " : next" : ""}`),
        "s4 --> alt",
        "alt --> s6",
        ...(back ? ["s9 --> s7 : again"] : []),
        "u --> s1",
        "s24 --> res",
      ],
      lr,
    );
  for (const lr of [false, true])
    for (const back of [false, true]) {
      const line = await render(source(lr, back), { rows: false });
      const result = await render(source(lr, back));
      assert.deepEqual(problemsOf(result.layout), []);
      const [long, short] = [line, result].map((r) =>
        Math.abs(Math.log(ratioOf(r.layout.groups.G))),
      );
      assert.ok(short < Math.log(3) && short < long / 2, `${short} instead of ${long}`);
      assert.equal(Object.keys(result.layout.edges).length, Object.keys(line.layout.edges).length);
    }
});

test("lines between two groups with rows keep their own ends", async () => {
  const [flow, others] = [names(30, "c"), names(12)];
  for (const lr of [false, true]) {
    // The hub is itself part of a chain that is cut into lines.
    const nested = await render(
      wrap(
        [
          ...inGroup(parts(flow.slice(0, 14)), "F", "Steps"),
          ...inGroup(parts(others)),
          ...steps(flow.slice(0, 14)),
          ...others.map((id) => `c5 --> ${id}`),
        ],
        lr,
      ),
    );
    for (const ids of [flow.slice(0, 14), others]) assert.ok(gridOf(nested, ids).rows.length > 1);
    // Its line enters where the lanes start, so not through the title of the group.
    assertClean(nested, `lr ${lr}: one hub`);

    // Many elements with a line to the same group, but each to another element of it.
    const separate = await render(
      wrap(
        [
          ...inGroup(parts(others.slice(0, 9)), "G", "Clients"),
          ...inGroup(parts(flow), "F", "Steps"),
          ...steps(flow),
          ...others.slice(0, 9).map((id, i) => `${id} --> ${flow[i]}`),
        ],
        lr,
      ),
    );
    assert.ok(gridOf(separate, flow, 60).columns.length < 20, "the flow is cut");
    assert.equal(qualityOf(separate).mergedUnrelated, 0, `lr ${lr}: merged lines`);
    assert.deepEqual(problemsOf(separate.layout), []);
  }
});

test("labels of an earlier attempt take no space", async () => {
  const ids = names(24);
  for (const lr of [false, true]) {
    const lines = [
      'node "Start" as start',
      ...names(14, "x").map((id) => `component "${id}" as ${id}`),
      ...inGroup([
        ...inGroup(parts(names(12, "in")), "Inner"),
        ...parts(ids),
        "note right of s9 : Look here",
      ]),
      ...steps(ids).map((step) => `${step} : a label`),
      ...names(14, "x").map((id) => `start --> ${id}`),
      "x14 --> s1",
    ];
    const { layout } = await render(wrap(lines, lr));
    assert.deepEqual(problemsOf(layout), []);
    const { width, height } = layout.groups.G;
    const least = [...ids, "Inner"].reduce((sum, id) => {
      const n = layout.nodes[id] ?? layout.groups[id];
      return sum + (n.width + 64) * (n.height + 64);
    }, 0);
    assert.ok(width * height < 4 * least, `${width} × ${height}`);
  }
});

test("a few elements beside rows stand in rows as well", async () => {
  const [ids, free] = [names(20), names(7, "f")];
  const lines = [
    ...inGroup([...parts(ids), ...parts(free)]),
    'node "Switch" as sw',
    ...ids.map((id) => `sw --> ${id}`),
  ];
  const result = await render(wrap(lines));
  assertClean(result, "both");
  assertGrid(result, ids, "at the switch");
  assertGrid(result, free, "free");
  // Without other rows they are a line that is not too long.
  const alone = wrap(inGroup(parts(free)));
  assert.equal(gridOf(await render(alone), free).rows.length, 1);
});

test("invisible lines keep a chain in the direction that the author wants", async () => {
  const ids = names(14);
  const hidden = ids.slice(1).map((id, i) => `${ids[i]} -[hidden]-> ${id}`);
  const source = wrap([...inGroup(parts(ids)), ...hidden]);
  assert.deepEqual(
    (await render(source)).excalidraw,
    (await render(source, { rows: false })).excalidraw,
  );
});

test("of two attempts, the one that fills the wanted frame best is used", async () => {
  for (const count of [13, 16, 20, 25, 32])
    for (const lr of [false, true])
      for (const aspectRatio of [16 / 9, 1, 0.6]) {
        const source = wrap(CASES["one switch outside"](names(count)), lr);
        const ratio = ratioOf(sizeOf(await render(source, { aspectRatio }))) / aspectRatio;
        const about = `${count} elements, lr ${lr}, ${aspectRatio}: ${ratio}`;
        assert.ok(Math.abs(Math.log(ratio)) < Math.log(1.5), about);
      }
});

test("with groups, aspectRatio sets the shape of the whole diagram", async () => {
  const racks = names(10, "r").flatMap((rack, k) => [
    `package "Rack ${k + 1}" as ${rack} {`,
    `node "Switch ${k + 1}" as ${rack}sw`,
    ...parts(names(20, `${rack}s`)),
    "}",
    `core --> ${rack}sw`,
    ...names(20, `${rack}s`).map((id) => `${rack}sw --> ${id}`),
  ]);
  const sources = {
    sensors: wrap(CASES["no connections"](names(30))),
    racks: wrap(['node "Core" as core', ...racks]),
    site: wrap(SITE),
    steps: wrap(CASES["a chain"](names(30)), true),
  };
  for (const [name, source] of Object.entries(sources)) {
    const seen = [];
    for (const aspectRatio of [16 / 9, 1, 9 / 16]) {
      const result = await render(source, { aspectRatio });
      assert.deepEqual(problemsOf(result.layout), [], name);
      const nodes = Object.values(result.layout.groups);
      const right = Math.max(...nodes.map((n) => n.x + n.width));
      const bottom = Math.max(...nodes.map((n) => n.y + n.height));
      const ratio = right / bottom;
      assert.ok(Math.abs(Math.log(ratio / aspectRatio)) < Math.log(1.7), `${name}: ${ratio}`);
      seen.push(ratio);
    }
    assert.ok(seen[0] > seen[1] && seen[1] > seen[2], `${name}: ${seen}`);
  }
});

test("a title stays at its group when another shape is tried", async () => {
  const ids = names(20);
  for (const shape of ["cloud", "rectangle", "node", "package"])
    for (const aspectRatio of [1, 0.6, 2]) {
      const lines = [
        "component hub",
        `${shape} "Region" as R {`,
        ...parts(ids),
        "}",
        ...ids.slice(0, 12).map((id) => `hub --> ${id}`),
      ];
      const { layout, excalidraw } = await render(wrap(lines), { aspectRatio });
      const isTitle = (e) =>
        e.type === "text" && e.customData?.excaliplantElement?.kind === "group";
      const title = excalidraw.elements.find(isTitle);
      const { x, y, width, height } = layout.groups.R;
      const [left, top] = [title.x - x - layout.origin.x, title.y - y - layout.origin.y];
      const about = `${shape} ${aspectRatio}: ${left}, ${top}`;
      assert.ok(left >= 0 && left + title.width <= width, about);
      assert.ok(top >= 0 && top + title.height <= height, about);
    }
});

test("200 elements in 10 groups stay readable", async () => {
  const ids = names(10, "r");
  const source = (lr) =>
    wrap(
      [
        'node "Core" as core',
        ...ids.flatMap((rack, k) => [
          `package "Rack ${k + 1}" as ${rack} {`,
          `node "Switch ${k + 1}" as ${rack}sw`,
          ...parts(names(20, `${rack}s`)),
          "}",
          `core --> ${rack}sw`,
          ...names(20, `${rack}s`).map((id) => `${rack}sw --> ${id}`),
        ]),
      ],
      lr,
    );
  for (const lr of [false, true]) {
    const result = await render(source(lr), { layoutCache: false });
    assertClean(result, "racks");
    for (const rack of ids) assertGrid(result, names(20, `${rack}s`), rack);
    const boxes = ids.map((id) => result.layout.groups[id]);
    const [w, h] = [
      Math.max(...boxes.map((b) => b.x + b.width)),
      Math.max(...boxes.map((b) => b.y + b.height)),
    ];
    assert.ok(w < 4500 && h < 4500 && w / h < 3 && h / w < 3, `${w} × ${h}`);
  }
});

/** A large random diagram: groups with sets, hubs, chains and loose ends at every depth. */
function crowded(seed) {
  const r = prng(seed);
  const lines = [];
  const links = [];
  const all = [];
  const words = ["Db", "Server", "A server with a long name", "Backup host", "X"];
  const kinds = ["component", "node", "database", "cloud", "queue", "actor", "interface"];
  const add = () => {
    const id = `n${all.length}`;
    all.push(id);
    lines.push(`${r.chance(0.6) ? "component" : r.pick(kinds)} "${r.pick(words)}" as ${id}`);
    if (r.chance(0.03)) lines.push(`note right of ${id} : Look here`);
    return id;
  };
  const text = () => (r.chance(0.8) ? "" : ` : ${r.pick(words)}`);
  let groups = 0;
  const group = (depth) => {
    const id = `g${groups++}`;
    lines.push(`${r.pick(["package", "node", "rectangle"])} "Group ${id}" as ${id} {`);
    for (let part = r.int(1, 3); part > 0; part--) {
      const count = r.chance(0.5) ? r.int(9, 26) : r.int(1, 8);
      const kind = r.int(0, depth < 2 ? 4 : 3);
      if (kind === 0) for (let i = 0; i < count; i++) add();
      else if (kind === 1) {
        const hub = r.chance(0.5) ? add() : r.pick(all);
        const back = r.chance(0.2);
        for (let i = 0; i < count; i++) {
          const one = add();
          links.push(back ? `${one} --> ${hub}${text()}` : `${hub} --> ${one}${text()}`);
          if (r.chance(0.1)) links.push(`${one} --> ${add()}`);
        }
      } else if (kind === 2) {
        let last = add();
        for (let i = 0; i < count; i++) {
          const one = add();
          links.push(`${last} --> ${one}${text()}`);
          last = one;
        }
      } else if (kind === 3)
        for (let i = 0; i < count; i++) {
          const one = add();
          if (r.chance(0.3)) links.push(`${r.pick(all)} --> ${one}`);
        }
      else for (let i = r.int(1, 5); i > 0; i--) group(depth + 1);
    }
    lines.push("}");
  };
  add();
  for (let i = r.int(1, 3); i > 0; i--) group(0);
  for (let i = r.int(0, 3); i > 0; i--) links.push(`${add()} --> ${r.pick(all)}`);
  return { r, source: wrap([...lines, ...links], r.chance(0.5)), ids: all };
}

test("crowded random diagrams get no worse, and the same input gives the same output", async () => {
  const options = { kind: "component" };
  let changed = 0;
  const sums = [{}, {}];
  const areaOf = ({ layout }) =>
    Object.values(layout.groups).reduce((sum, g) => sum + g.width * g.height, 0);
  for (let seed = 0; seed < 20; seed++) {
    const { source } = crowded(seed);
    const line = await render(source, { ...options, rows: false });
    const result = await render(source, options);
    const known = problemsOf(line.layout).length;
    assert.ok(problemsOf(result.layout).length <= known, `seed ${seed}`);
    assert.equal(
      Object.keys(result.layout.edges).length,
      Object.keys(line.layout.edges).length,
      `seed ${seed}`,
    );
    [line, result].forEach((one, i) => {
      const numbers = { ...qualityOf(one), area: areaOf(one) };
      for (const [key, n] of Object.entries(numbers)) sums[i][key] = (sums[i][key] ?? 0) + n;
    });
    assert.ok(areaOf(result) < 1.7 * areaOf(line), `seed ${seed}`);
    if (JSON.stringify(line.layout) === JSON.stringify(result.layout)) continue;
    changed++;
    if (seed % 4) continue;
    clearLayoutCache();
    assert.deepEqual((await render(source, options)).excalidraw, result.excalidraw);
    const uncached = await render(source, { ...options, layoutCache: false });
    assert.deepEqual(uncached.excalidraw, result.excalidraw);
  }
  assert.ok(changed > 12, `${changed}`);
  const [before, after] = sums;
  // ELK leads a line through a small group now and then, in each version somewhere else.
  before.foreign++;
  for (const key of ["labels", "foreign", "leaving", "area"])
    assert.ok(after[key] <= before[key], `${key}: ${after[key]} instead of ${before[key]}`);
});

// Keeping an earlier layout ---------------------------------------------------

const GROWING = {
  "no connections": (ids) => inGroup(parts(ids)),
  "one switch in the group": CASES["one switch in the group"],
  "one switch outside": CASES["one switch outside"],
  "between two elements": CASES["between two elements"],
  "labels on the lines": (ids) => [
    'node "Switch" as sw',
    ...inGroup(parts(ids)),
    ...ids.map((id) => `sw --> ${id} : port`),
  ],
};

for (const [name, contentOf] of Object.entries(GROWING))
  test(`a new element takes the next free place: ${name}`, async () => {
    for (const lr of [false, true]) {
      let before = await render(wrap(contentOf(names(12)), lr));
      const first = gridOf(before, names(12));
      for (let count = 13; count <= 21; count++) {
        const ids = names(count);
        const after = await render(wrap(contentOf(ids), lr), {
          strict: true,
          previousLayout: stored(before.layout),
        });
        const about = `${lr ? "LR" : "TB"} ${count}`;
        assertClean(after, about);
        // What stands behind the group makes way when that gets longer.
        const isBehind = (id) => id === "db";
        for (const [id, box] of Object.entries(before.layout.nodes))
          if (!isBehind(id)) assert.deepEqual(after.layout.nodes[id], box, `${about}: ${id} stays`);
        for (const [id, { points, to }] of Object.entries(before.layout.edges))
          if (!isBehind(to))
            assert.deepEqual(after.layout.edges[id].points, points, `${about}: ${id} stays`);
        // Elements that are wider than the others begin where those do.
        const { rows, columns } = gridOf(after, ids, 6);
        assert.ok(rows.length * columns.length < count + Math.max(rows.length, columns.length));
        before = after;
      }
      const last = gridOf(before, names(21), 6);
      assert.ok(last.rows.length + last.columns.length > first.rows.length + first.columns.length);
      const ratio = ratioOf(before.layout.groups.G);
      assert.ok(ratio > 0.3 && ratio < 3.3, `${ratio}`);
    }
  });

/** Render `source` over an earlier result, and check that the new layout stays with the next render. */
async function continued(before, source, about) {
  const options = { kind: "component" };
  const after = await render(source, { ...options, previousLayout: stored(before.layout) });
  assert.deepEqual(problemsOf(after.layout), [], about);
  const again = await render(source, { ...options, previousLayout: stored(after.layout) });
  assert.deepEqual(again.layout, after.layout, `${about}: its own layout`);
  return after;
}

test("a new element of another size gets its line from the lane of its row", async () => {
  const ids = names(12);
  const elements = {
    tall: 'component "Service 13\\non port 443\\nVLAN 12\\nfloor 2" as new',
    wide: 'component "A service with a much longer name" as new',
    "a little wider": 'component "Service 1234" as new',
    small: 'component "X" as new',
    icon: 'actor "Somebody" as new',
    round: 'usecase "Something else" as new',
  };
  const content = (more = []) => [
    'node "Switch" as sw',
    ...inGroup([...parts(ids), ...more]),
    ...[...ids, ...more.map(() => "new")].map((id) => `sw --> ${id}`),
  ];
  for (const lr of [false, true])
    for (const [name, element] of Object.entries(elements)) {
      const before = await render(wrap(content(), lr));
      const about = `${lr ? "LR" : "TB"} ${name}`;
      const after = await continued(before, wrap(content([element]), lr), about);
      assertClean(after, about);
      assert.equal(qualityOf(after).shortHeads, 0, about);
      assert.equal(startOf(after, "sw->new#1"), startOf(after, "sw->s1#1"), about);
      for (const id of ids)
        assert.deepEqual(after.layout.nodes[id], before.layout.nodes[id], `${about}: ${id}`);
    }
});

test("a new line joins no lane that belongs to others", async () => {
  // Another colour.
  const ids = names(12);
  const lines = (arrow) => [
    ...inGroup(['node "Switch" as sw', ...parts(ids), ...(arrow ? ["component new"] : [])]),
    ...ids.map((id) => `sw --> ${id}`),
    ...(arrow ? [`sw ${arrow} new`] : []),
  ];
  for (const lr of [false, true]) {
    const before = await render(wrap(lines(), lr));
    for (const arrow of ["-[#red]->", "..>", "-->"]) {
      const after = await continued(before, wrap(lines(arrow), lr), arrow);
      assert.equal(mergedLooks(after), 0, arrow);
      const isShared = startOf(after, "sw->new#1") === startOf(after, "sw->s1#1");
      assert.equal(isShared, arrow === "-->", arrow);
    }
  }
  // The lines of a neighbour that go to the same elements.
  const [switches, servers] = [names(12, "w"), names(8)];
  const site = (more) => [
    'node "Core" as core',
    ...[...switches, ...more].map((id) => `node "Switch ${id.slice(1)}" as ${id}`),
    ...parts(servers),
    ...[...switches, ...more].map((id) => `core --> ${id}`),
    ...["w3", ...more].flatMap((id) => servers.map((server) => `${id} --> ${server}`)),
  ];
  for (const lr of [false, true]) {
    const before = await render(wrap(site([]), lr));
    const after = await continued(before, wrap(site(["w13"]), lr), "switches");
    assert.equal(qualityOf(after).mergedUnrelated, 0);
    const startsOf = (id) => new Set(servers.map((server) => startOf(after, `${id}->${server}#1`)));
    assert.equal(startsOf("w13").size, servers.length);
  }
});

test("a new element keeps away from the lines beside the rows", async () => {
  // The lines to the store run along the end of the rows.
  const ids = names(20);
  const lines = (count) => [
    'node "Switch A" as a',
    'node "Switch B" as b',
    ...inGroup(parts(ids.slice(0, count))),
    ...ids.slice(0, count).flatMap((id) => [`a --> ${id}`, `b --> ${id}`]),
  ];
  for (const lr of [false, true]) {
    let before = await render(wrap(lines(12), lr));
    for (let count = 13; count <= ids.length; count++) {
      const after = await continued(before, wrap(lines(count), lr), `${count}`);
      assert.deepEqual(unclearCrossings(after, "a", "b"), [], `${count}`);
      for (const [id, { points }] of Object.entries(before.layout.edges))
        assert.deepEqual(after.layout.edges[id].points, points, `${count}: ${id}`);
      before = after;
    }
  }
});

test("random additions of any size end where they should, and stay", async () => {
  const words = [
    "Service",
    "X",
    "Db\\non port 443\\nVLAN 12",
    "A server with a long name",
    "Y\\nZ",
  ];
  const kinds = ["component", "component", "node", "database", "actor", "interface"];
  for (let seed = 0; seed < 40; seed++) {
    const r = prng(seed);
    const lr = r.chance(0.5);
    const hubs = names(r.int(0, 2), "h");
    const arrow = r.pick(["-->", "-->", "..>", "--"]);
    const isOut = r.chance(0.5);
    const [elements, links] = [[], []];
    const add = (isPlain) => {
      const id = `s${elements.length + 1}`;
      const text = `${isPlain ? "Service" : r.pick(words)} ${elements.length + 1}`;
      elements.push(`${isPlain ? "component" : r.pick(kinds)} "${text}" as ${id}`);
      const own = isPlain || r.chance(0.7) ? arrow : r.pick(["-[#red]->", "-->", "..>"]);
      hubs.forEach((hub, i) => {
        if (!i || r.chance(0.8))
          links.push(i && lr ? `${id} ${own} ${hub}` : `${hub} ${own} ${id}`);
      });
    };
    const source = () => {
      const switches = hubs.map((id) => `node "Switch ${id}" as ${id}`);
      const [out, inside] = isOut ? [switches, []] : [[], switches];
      return wrap([...out, ...inGroup([...inside, ...elements]), ...links], lr);
    };
    const isEven = r.chance(0.6);
    for (let i = r.int(9, 24); i > 0; i--) add(isEven || r.chance(0.5));
    let last = await render(source(), { kind: "component" });
    for (let i = 0; i < 4; i++) {
      add(false);
      const next = await continued(last, source(), `seed ${seed}, ${i}`);
      assert.ok(mergedLooks(next) <= mergedLooks(last), `seed ${seed}, ${i}`);
      last = next;
    }
  }
});

test("a gap in the rows is filled first", async () => {
  const ids = names(12);
  for (const contentOf of [CASES["no connections"], CASES["one switch outside"]]) {
    const before = await render(wrap(contentOf(ids)));
    const left = ids.filter((id) => id !== "s6");
    const gap = await render(wrap(contentOf(left)), { previousLayout: stored(before.layout) });
    for (const id of left) assert.deepEqual(gap.layout.nodes[id], before.layout.nodes[id]);
    const after = await render(wrap(contentOf([...left, "new"])), {
      previousLayout: stored(gap.layout),
    });
    assertNear(middle(after.layout.nodes.new), middle(before.layout.nodes.s6), "new");
    assertClean(after, "filled");
  }
});

test("with rows: false a new element does not look for rows", async () => {
  const before = await render(wrap(CASES["no connections"](names(12))));
  const options = { previousLayout: stored(before.layout) };
  const source = wrap(CASES["no connections"](names(13)));
  const [on, off] = [
    await render(source, options),
    await render(source, { ...options, rows: false }),
  ];
  assert.deepEqual(problemsOf(off.layout), []);
  const { rows, columns } = gridOf(before, names(12));
  const place = [columns[0], 2 * rows.at(-1) - rows.at(-2)];
  assertNear(middle(on.layout.nodes.s13), place, "a new row");
  assert.notDeepEqual(on.layout.nodes.s13, off.layout.nodes.s13);
});

test("elements that do not stand in rows give no next place", () => {
  const box = (x, y) => ({ x, y, width: 80, height: 40, container: false });
  const context = { lr: false, isFree: () => true, hasLine: () => false, growth: () => 0 };
  const at = (peers) => nextPlace(box(0, 0), { x: 0, y: 0, w: 80, h: 40 }, peers, context);
  assert.equal(at([]), null);
  assert.equal(at(Array.from({ length: 9 }, (_, i) => box(100 * i, 0))), null, "one line");
  assert.equal(at(Array.from({ length: 9 }, (_, i) => box(100 * i, 70 * i))), null, "scattered");
  const grid = Array.from({ length: 9 }, (_, i) => box(100 * (i % 3), 70 * Math.floor(i / 3)));
  assert.deepEqual(at(grid), [0, 0], "the first free place");
  context.isFree = ({ x, y }) => !(x <= 200 && y <= 140);
  assert.deepEqual(at(grid), [0, 210], "a new row");
  context.growth = ({ y }) => y;
  assert.deepEqual(at(grid), [300, 0], "a new column when that costs less");
  context.isFree = () => false;
  assert.equal(at(grid), null, "no room");
});

test("rows with a collapsed group: it keeps its place, and expanding makes room", async () => {
  const racks = names(12, "g");
  const site = (linked) => [
    'node "Core" as core',
    ...inGroup(
      racks.flatMap((rack, i) => [
        `package "Rack ${i + 1}" as ${rack} {`,
        ...parts(names(3 + (i % 3), `${rack}x`)),
        "}",
      ]),
    ),
    ...(linked ? racks.map((rack) => `core --> ${rack}`) : []),
  ];
  const cornerOf = ({ layout }, id) => {
    const { x, y } = layout.groups[id] ?? layout.nodes[id];
    return [x, y];
  };
  for (const linked of [false, true])
    for (const lr of [false, true]) {
      const source = wrap(site(linked), lr);
      const open = await render(source, { collapsible: true });
      assert.deepEqual(problemsOf(open.layout), []);
      const ratio = ratioOf(open.layout.groups.G);
      assert.ok(ratio > 1 / 3 && ratio < 3, `${ratio}`);
      const closed = await render(source, {
        collapsible: true,
        collapsed: ["g5"],
        previousLayout: stored(open.layout),
      });
      assert.deepEqual(problemsOf(closed.layout), []);
      for (const id of racks) assert.deepEqual(cornerOf(closed, id), cornerOf(open, id), id);
      const again = await render(source, {
        collapsible: true,
        previousLayout: stored(closed.layout),
      });
      assert.deepEqual(again.layout.nodes, open.layout.nodes);
      assert.deepEqual(again.layout.groups, open.layout.groups);

      // All collapsed, they are elements like any other.
      const small = await render(source, { collapsible: true, collapsed: racks });
      assertGrid(small, racks, "collapsed");
      const grown = await render(source, {
        collapsible: true,
        collapsed: racks.filter((id) => id !== "g5"),
        previousLayout: stored(small.layout),
      });
      assert.deepEqual(problemsOf(grown.layout), []);
      assertNear(cornerOf(grown, "g5"), cornerOf(small, "g5"), "g5");
      const { places } = gridOf(small, racks);
      for (const axis of [0, 1])
        racks.forEach((a, i) =>
          racks.forEach((b, k) => {
            const inLine = places[i][1 - axis] === places[k][1 - axis];
            if (!inLine || places[i][axis] >= places[k][axis]) return;
            const at = axis === 0 ? 1 : 0;
            assert.ok(cornerOf(grown, a)[at] < cornerOf(grown, b)[at], `${a} before ${b}`);
          }),
        );
    }
});

test("an element with a position leaves its row, and the others stay", async () => {
  const ids = names(12);
  for (const contentOf of [CASES["no connections"], CASES["one switch in the group"]])
    for (const lr of [false, true]) {
      const source = wrap(contentOf(ids), lr);
      const before = await render(source);
      const { origin, groups, nodes } = before.layout;
      const positions = {
        s6: { x: origin.x + groups.G.x + groups.G.width + 200, y: origin.y + groups.G.y },
      };
      for (const previousLayout of [undefined, stored(before.layout)]) {
        const after = await render(source, { positions, previousLayout });
        assert.deepEqual(after.diagnostics, []);
        assert.deepEqual(problemsOf(after.layout, new Set(["s6"])), []);
        // Without an earlier layout, the group follows an element that was put far away.
        const [dx, dy] = ["x", "y"].map((k) => after.layout.nodes.s1[k] - nodes.s1[k]);
        if (previousLayout) assert.deepEqual([dx, dy], [0, 0]);
        const placeOf = (id) => [nodes[id].x + dx, nodes[id].y + dy];
        for (const id of ids) {
          const { x, y } = after.layout.nodes[id];
          if (id !== "s6") assertNear([x, y], placeOf(id), id);
        }
        const again = await render(source, { positions, previousLayout: stored(after.layout) });
        assert.deepEqual(again.layout, after.layout);
        if (!previousLayout) continue;
        // The place is free for the next one.
        const more = await render(wrap(contentOf([...ids, "s13"]), lr), {
          positions,
          previousLayout: stored(after.layout),
        });
        assertNear(middle(more.layout.nodes.s13), middle(nodes.s6), "s13");
      }
    }
});

test("random positions and collapsed groups in crowded diagrams settle at once", async () => {
  const options = { kind: "component", collapsible: true };
  for (let seed = 100; seed < 110; seed++) {
    const { r, source, ids } = crowded(seed);
    const first = await render(source, options);
    const known = problemsOf(first.layout).length;
    const { origin, nodes, groups } = first.layout;
    const id = r.pick(ids);
    const positions = {
      [id]: {
        x: Math.round(nodes[id].x + origin.x) + r.int(-300, 300),
        y: Math.round(nodes[id].y + origin.y) + r.int(-300, 300),
      },
    };
    let previousLayout = r.pick([undefined, stored(first.layout)]);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const { layout } = await render(source, { ...options, positions, previousLayout });
      assert.ok(problemsOf(layout, new Set([id])).length <= known, `seed ${seed}`);
      seen.push((previousLayout = stored(layout)));
    }
    assert.deepEqual(seen[2], seen[1], `seed ${seed}`);

    const group = r.pick(Object.keys(groups));
    const closed = await render(source, {
      ...options,
      collapsed: [group],
      previousLayout: stored(first.layout),
    });
    assert.ok(problemsOf(closed.layout).length <= known, `seed ${seed}`);
    const open = await render(source, { ...options, previousLayout: stored(closed.layout) });
    assert.deepEqual(open.layout.nodes, nodes, `seed ${seed}`);
  }
});
