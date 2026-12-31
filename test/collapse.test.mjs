// Contracts of `collapsed` and `collapsible`: a collapsed group is one node, IDs
// stay, hidden parts cause no diagnostics, and expanding brings everything back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { render, renderAll, renderGraph } from "../src/index.mjs";
import { STATUS_SEVERITY } from "../src/diagrams/graph/collapse.mjs";
import { STATUS_STATES } from "../src/draw/status.mjs";
import { edit, problemsOf, randomDiagram, sourceOf } from "./graph_geometry.mjs";

const stored = (value) => JSON.parse(JSON.stringify(value));
const wrap = (...lines) => ["@startuml", ...lines.flat(), "@enduml"].join("\n");
const messages = (result) => result.diagnostics.map((d) => d.message);
const ids = (table) => Object.keys(table).sort();
const elementsOf = (result, id) =>
  result.excalidraw.elements.filter((el) => el.customData?.excaliplantElement?.id === id);
const infoOf = (result, id) => elementsOf(result, id)[0]?.customData.excaliplantElement;
const textsOf = (result, id) =>
  elementsOf(result, id)
    .filter((el) => el.type === "text")
    .map((el) => el.text);
const marksOf = (result, id, kind) =>
  elementsOf(result, id).flatMap(({ customData: { excaliplantMark: mark } }) =>
    mark?.kind === kind && mark.alt ? mark : [],
  );

const SHOP = [
  'package "Shop" as shop {',
  "  component Web as web",
  "  component Orders as orders",
  '  node "Storage" as store {',
  "    database DB as db",
  "    component Cache as cache",
  "  }",
  "}",
  "component Card as card",
  "actor User as u",
  "u --> web : uses",
  "web --> orders",
  "orders --> db : r/w",
  "orders --> cache : r/w",
  "orders --> card : pays",
  "card --> db",
  "cache <-- card",
  "u --> shop : opens",
];

test("a collapsed group is one node with the number of what it hides", async () => {
  const result = await render(wrap(SHOP), { collapsed: ["shop"], strict: true });
  assert.deepEqual(messages(result), []);
  assert.deepEqual(ids(result.layout.nodes), ["card", "shop", "u"]);
  assert.deepEqual(ids(result.layout.groups), []);
  assert.deepEqual(infoOf(result, "shop"), { kind: "group", id: "shop", hidden: 5 });
  assert.deepEqual(textsOf(result, "shop"), ["Shop", "5"]);
  assert.deepEqual(marksOf(result, "shop", "count"), [
    { kind: "count", alt: "Collapsed, 5 hidden" },
  ]);
  for (const id of ["web", "store", "db"]) assert.deepEqual(elementsOf(result, id), []);
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.match(
    svg,
    /data-excaliplant-kind="group" data-excaliplant-key="shop" data-excaliplant-hidden="5"/,
  );
  assert.match(svg, /data-excaliplant-mark="count" role="img" aria-label="Collapsed, 5 hidden"/);
  assert.doesNotMatch(svg, /data-excaliplant-toggle/);
});

test("edges keep their IDs, and only parallel ones of hidden nodes are merged", async () => {
  const open = await render(wrap(SHOP));
  const inner = await render(wrap(SHOP), { collapsed: ["store"] });
  const outer = await render(wrap(SHOP), { collapsed: ["shop", "store"] });
  assert.deepEqual(ids(open.layout.edges), [
    "cache->card#1",
    "card->db#1",
    "orders->cache#1",
    "orders->card#1",
    "orders->db#1",
    "u->shop#1",
    "u->web#1",
    "web->orders#1",
  ]);
  assert.deepEqual(ids(inner.layout.edges), [
    "card->store#merged",
    "orders->card#1",
    "orders->store#merged",
    "u->shop#1",
    "u->web#1",
    "web->orders#1",
  ]);
  assert.deepEqual(ids(outer.layout.edges), [
    "card->shop#merged",
    "orders->card#1",
    "u->shop#1",
    "u->web#1",
  ]);
  // What stays alone keeps its ID, label and style, and says where it is drawn.
  assert.deepEqual(infoOf(outer, "orders->card#1"), {
    kind: "edge",
    id: "orders->card#1",
    from: "shop",
    to: "card",
  });
  assert.deepEqual(textsOf(outer, "orders->card#1"), ["pays"]);
  // A line that the author drew to the group is not merged with others.
  assert.deepEqual(textsOf(outer, "u->shop#1"), ["opens"]);
  // `card --> db` and `cache <-- card` point the same way.
  assert.deepEqual(infoOf(inner, "card->store#merged"), {
    kind: "edge",
    id: "card->store#merged",
    from: "card",
    to: "store",
    count: 2,
  });
  assert.deepEqual(textsOf(inner, "card->store#merged"), ["×2"]);
  assert.deepEqual(textsOf(inner, "orders->store#merged"), ["r/w ×2"]);
  const svg = await inner.toSvg({ interactive: true, embedFont: false });
  assert.match(
    svg,
    /data-excaliplant-key="card-&gt;store#merged" data-excaliplant-from="card" data-excaliplant-to="store" data-excaliplant-count="2"/,
  );
});

test("the numbers of other edges do not depend on what is collapsed", async () => {
  const source = wrap(
    "package P {\ncomponent A\n}",
    "component B",
    "A --> B",
    "A --> B",
    "P --> B",
    "P --> B",
  );
  const open = await render(source);
  const closed = await render(source, { collapsed: ["P"] });
  assert.deepEqual(ids(open.layout.edges), ["A->B#1", "A->B#2", "P->B#1", "P->B#2"]);
  assert.deepEqual(ids(closed.layout.edges), ["P->B#1", "P->B#2", "P->B#merged"]);
});

test("directions, heads and styles of merged edges", async () => {
  const data = (edges) => ({
    version: 1,
    nodes: [
      { id: "g", group: true },
      { id: "a", parent: "g" },
      { id: "b", parent: "g" },
      { id: "x" },
    ],
    edges,
  });
  const merged = async (...edges) => {
    const result = await renderGraph(data(edges), { collapsed: ["g"], strict: true });
    const lines = result.excalidraw.elements.filter((el) => el.type === "arrow");
    return lines.map((el) => ({
      id: el.customData.excaliplantElement.id,
      heads: [el.startArrowhead, el.endArrowhead],
      style: el.strokeStyle,
      color: el.strokeColor,
      width: el.strokeWidth,
      label: textsOf(result, el.customData.excaliplantElement.id).join(),
    }));
  };
  const plain = { style: "solid", color: "#495057", width: 2 };
  // One direction each.
  const [out, back] = await merged(
    { from: "a", to: "x", endHead: "arrow", line: "dashed", lineWidth: 3, label: "one" },
    { from: "x", to: "a", endHead: "triangle", line: "dotted", label: "same\nlines" },
    { from: "b", to: "x", endHead: "triangle", line: "dashed", lineWidth: 3, label: "two" },
    { from: "b", to: "x", endHead: "triangle", line: "dashed", lineWidth: 3 },
    { from: "b", to: "x", startHead: "triangle", line: "dotted", label: "same\nlines" },
  );
  assert.deepEqual(out, {
    id: "g->x#merged",
    heads: [null, "arrow"],
    style: "dashed",
    color: plain.color,
    width: out.width,
    label: "×3",
  });
  assert.ok(out.width > back.width);
  assert.deepEqual(
    [back.id, back.heads, back.style, back.label],
    ["x->g#merged", [null, "triangle"], "dotted", "same\nlines\n×2"],
  );
  // Without heads, and with two, the way of writing does not matter.
  const [line, both] = await merged(
    { from: "x", to: "a", colors: { stroke: "#ff0000" } },
    { from: "b", to: "x", startHead: "dot", endHead: "bar" },
    { from: "b", to: "x" },
    { from: "x", to: "a", startHead: "bar", endHead: "dot" },
  );
  assert.deepEqual([line.id, line.heads, line.color], ["g--x#merged", [null, null], plain.color]);
  assert.deepEqual([both.id, both.heads], ["g<->x#merged", ["dot", "bar"]]);
  // An ID that the author uses is passed over.
  const taken = await merged(
    { from: "x", to: "x", id: "g->x#merged" },
    { from: "a", to: "x", endHead: "arrow" },
    { from: "b", to: "x", endHead: "arrow" },
  );
  assert.deepEqual(taken.map((e) => e.id).sort(), ["g->x#merged", "g->x#merged#2"]);
});

test("edges within a group and from a group to its content disappear", async () => {
  const source = wrap(
    "package P {\ncomponent A\ncomponent B\n}",
    "component C",
    "A --> B",
    "A --> A",
    "P --> A",
    "B --> P",
    "C --> C",
    "C --> P",
  );
  const result = await render(source, { collapsed: ["P"], strict: true });
  assert.deepEqual(ids(result.layout.edges), ["C->C#1", "C->P#1"]);
});

for (const [name, options] of [
  ["with an open and a collapsed group", { collapsed: ["store"], collapsible: true }],
  ["with everything collapsed", { collapsed: ["shop", "store"], collapsible: true }],
]) {
  test(`hidden elements and their extras cause no diagnostics, ${name}`, async () => {
    const plain = await render(wrap(SHOP), { seed: "s" });
    const db = elementsOf(plain, "db")[0].id;
    const [line] = elementsOf(plain, "card->db#1");
    const extras = [
      "@hook #db alias:db .part parent:#web",
      "@hook #web alias:web parent:#shop",
      "@hook #late alias:card parent:#db",
      `@hook #piece element:${line.id}`,
      "@hook #shop alias:shop",
      '@tooltip alias:cache "Fast"',
      `@tooltip element:${db} "First part"`,
      "@status alias:db ok",
      '@badge alias:cache "80"',
    ];
    const all = await render(wrap(extras, SHOP), { seed: "s", strict: true });
    assert.deepEqual(messages(all), []);
    const result = await render(wrap(extras, SHOP), { ...options, seed: "s", strict: true });
    assert.deepEqual(messages(result), []);
    const [card] = elementsOf(result, "card");
    assert.equal(card.customData.excaliplantHook.parent, undefined);
    assert.equal(elementsOf(result, "shop")[0].customData.excaliplantHook.name, "shop");
    // A real mistake is still reported.
    const wrong = await render(
      wrap(
        '@tooltip alias:nobody "x"',
        "@hook #no element:nobody-0",
        "@status alias:none ok",
        SHOP,
      ),
      { ...options, seed: "s" },
    );
    assert.equal(wrong.diagnostics.length, 3);
  });
}

test("hooks and tooltips of graph data go with their nodes and edges", async () => {
  const data = {
    version: 1,
    nodes: [
      { id: "g", group: true, tooltip: "Group" },
      { id: "a", parent: "g", hook: "a", tooltip: "A", status: { state: "busy" }, badges: ["1"] },
      { id: "b", parent: "g" },
      { id: "c" },
    ],
    edges: [
      { from: "a", to: "c", endHead: "arrow", hook: "first" },
      { from: "b", to: "c", endHead: "arrow", hook: "second" },
      { from: "c", to: "a", endHead: "arrow", hook: "alone" },
    ],
  };
  const result = await renderGraph(data, { collapsed: ["g"], strict: true });
  const hooks = new Set(
    result.excalidraw.elements.flatMap((el) => el.customData?.excaliplantHook?.name ?? []),
  );
  assert.deepEqual([...hooks], ["alone"]);
  assert.equal(elementsOf(result, "g")[0].customData.excaliplantTooltip, "Group");
  assert.deepEqual(marksOf(result, "g", "badge"), []);
});

test("a collapsed group shows the worst status inside unless it has its own", async () => {
  assert.deepEqual([...STATUS_SEVERITY].sort(), [...STATUS_STATES].sort());
  const alt = async (lines, options = { collapsed: ["shop"] }) => {
    const result = await render(wrap(lines, SHOP), { strict: true, ...options });
    return marksOf(result, "shop", "status").map((mark) => mark.alt);
  };
  assert.deepEqual(await alt([]), []);
  assert.deepEqual(await alt(["@status alias:web ok"]), ["Status: ok. Web"]);
  assert.deepEqual(
    await alt([
      "@status alias:web ok",
      '@status alias:cache error "disk full"',
      "@status alias:db error",
      "@status alias:store warning",
    ]),
    ["Status: error. DB (+1)"],
  );
  assert.deepEqual(
    await alt(['@status alias:cache error "disk full"', "@status alias:web unknown"]),
    ["Status: error. Cache: disk full"],
  );
  assert.deepEqual(await alt(["@status alias:shop off", "@status alias:db error"]), [
    "Status: off",
  ]);
  // An open group shows nothing of its content, and the outer one wins over an inner one.
  assert.deepEqual(await alt(["@status alias:db error"], { collapsed: ["store"] }), []);
  assert.deepEqual(await alt(["@status alias:db error"], { collapsed: ["store", "shop"] }), [
    "Status: error. DB",
  ]);
  // The text stays within the limit of a status.
  const long = "x".repeat(200);
  const [text] = await alt([`@status alias:db error "${long}"`, "@status alias:web error"]);
  assert.ok(text.length <= "Status: error. ".length + 200, String(text.length));
});

test("the order of severity", async () => {
  const nodes = STATUS_SEVERITY.map((state, i) => ({
    id: `n${i}`,
    parent: "g",
    status: { state },
  })).reverse();
  for (let i = 0; i < STATUS_SEVERITY.length; i++) {
    const data = { version: 1, nodes: [{ id: "g" }, ...nodes.slice(0, nodes.length - i)] };
    const result = await renderGraph(data, { collapsed: ["g"] });
    assert.equal(marksOf(result, "g", "status")[0].state, STATUS_SEVERITY[i]);
  }
});

test("a list that names no group is reported once and changes nothing", async () => {
  const source = wrap(SHOP);
  const plain = JSON.stringify((await render(source)).excalidraw);
  const cases = [
    [["nope"], 'collapsed names no group of this diagram: "nope"'],
    [["web", "shop "], 'collapsed names no group of this diagram: "web", "shop "'],
    [
      ["1", "2", "3", "4", "5"],
      'collapsed names no group of this diagram: "1", "2", "3" and 2 more',
    ],
    ["shop", "collapsed was not used: it is not an array of IDs"],
    [{ length: 1, 0: "shop" }, "collapsed was not used: it is not an array of IDs"],
    [["shop", 1], "collapsed was not used: every ID must be a string"],
    [Array(5001).fill("shop"), "collapsed was not used: it has more than 5000 IDs"],
  ];
  for (const [collapsed, message] of cases) {
    const result = await render(source, { collapsed, strict: true });
    assert.deepEqual(messages(result), [message]);
    assert.equal(JSON.stringify(result.excalidraw), plain, message);
  }
  for (const collapsed of [[], null, undefined]) {
    const result = await render(source, { collapsed, collapsible: false });
    assert.deepEqual(messages(result), []);
    assert.equal(JSON.stringify(result.excalidraw), plain);
  }
  // A known group next to an unknown one is collapsed.
  const mixed = await render(source, { collapsed: ["gone", "store"] });
  assert.equal(messages(mixed).length, 1);
  assert.ok(mixed.layout.nodes.store);
});

test("diagram types without groups ignore the options", async () => {
  const source = "@startuml\nA -> B : hi\n@enduml";
  const plain = JSON.stringify((await render(source)).excalidraw);
  const result = await render(source, { collapsed: ["A"], collapsible: true });
  assert.deepEqual(messages(result), ["collapsed has no effect on sequence diagrams"]);
  assert.equal(JSON.stringify(result.excalidraw), plain);
  assert.deepEqual(messages(await render(source, { collapsed: [], collapsible: true })), []);
});

const KINDS = {
  package: ["package P {", "component A", "}", "component B", "A --> B"],
  node: ["node P {", "component A", "}", "component B", "A --> B"],
  rectangle: ["rectangle P {", "component A", "}", "component B", "A --> B"],
  cloud: ["cloud P {", "component A", "}", "component B", "A --> B"],
  frame: ["frame P {", "component A", "}", "component B", "A --> B"],
  database: ["database P {", "component A", "}", "component B", "A --> B"],
  "without a title": ['rectangle "" as P {', "component A", "}", "component B", "A --> B"],
  "with rich text": [
    'rectangle "**The** <color:red>name\\nin two lines" as P {',
    "component A",
    "}",
    "component B",
    "A --> B",
  ],
  "class package": ["package P {", "class A", "}", "class B", "A <|-- B"],
  "C4 boundary": [
    "!include <C4/C4_Container>",
    'System_Boundary(P, "Shop") {',
    'Container(A, "Web", "Go", "Serves")',
    "}",
    'Person(B, "User")',
    'Rel(B, A, "Uses", "HTTPS")',
  ],
  "composite state": ["state P {", "[*] --> A", "--", "[*] --> C", "}", "P --> B", "A --> B"],
};
for (const [kind, lines] of Object.entries(KINDS)) {
  for (const direction of ["top to bottom direction", "left to right direction"]) {
    test(`${kind}, ${direction}`, async () => {
      const includes = lines.filter((line) => line.startsWith("!"));
      const source = wrap(includes, direction, lines.slice(includes.length));
      const options = { strict: true, collapsible: true, seed: 1 };
      const open = await render(source, options);
      assert.deepEqual(messages(open), []);
      assert.ok(open.layout.groups.P);
      const [control] = marksOf(open, "P", "toggle");
      assert.equal(control.state, "expanded");
      const closed = await render(source, {
        ...options,
        collapsed: ["P"],
        previousLayout: stored(open.layout),
      });
      assert.deepEqual(messages(closed), []);
      assert.ok(closed.layout.nodes.P);
      assert.deepEqual(marksOf(closed, "P", "toggle"), [{ ...control, state: "collapsed" }]);
      assert.deepEqual(problemsOf(closed.layout), []);
      // The control has the same scene IDs in both states, and stays about where it was.
      const place = (result) =>
        elementsOf(result, "P").find((el) => el.customData.excaliplantMark?.alt);
      assert.equal(place(open).id, place(closed).id);
      const way = Math.hypot(place(open).x - place(closed).x, place(open).y - place(closed).y);
      assert.ok(way < 40, `${way}`);
      assert.deepEqual(closed.layout.nodes.B, open.layout.nodes.B);
      const again = await render(source, { ...options, previousLayout: stored(closed.layout) });
      assert.equal(JSON.stringify(again.excalidraw), JSON.stringify(open.excalidraw));
      assert.deepEqual(again.layout, open.layout);
    });
  }
}

test("clusters of DOT and groups of graph data in both directions", async () => {
  const dot =
    "@startdot\ndigraph { subgraph cluster_a { label=Shop; x; y } x -> z; y -> z }\n@enddot";
  const result = await render(dot, { collapsed: ["cluster_a"], collapsible: true, strict: true });
  assert.deepEqual(messages(result), []);
  assert.deepEqual(infoOf(result, "cluster_a->z#merged").count, 2);
  for (const direction of ["TB", "LR"]) {
    const data = {
      version: 1,
      direction,
      nodes: [{ id: "g", shape: "frame", label: "A *b*" }, { id: "a", parent: "g" }, { id: "b" }],
      edges: [{ from: "a", to: "b", id: "mine" }],
    };
    const closed = await renderGraph(data, { collapsed: ["g"], collapsible: true, strict: true });
    assert.deepEqual(infoOf(closed, "mine"), { kind: "edge", id: "mine", from: "g", to: "b" });
    assert.deepEqual(textsOf(closed, "g"), ["A *b*", "1"]);
    assert.equal(marksOf(closed, "g", "toggle")[0].alt, "A *b*");
  }
});

test("only groups with something to see inside get a control", async () => {
  const source = wrap("package Empty {\n}", "package Full {\ncomponent A\n}", "component B");
  const result = await render(source, { collapsible: true, collapsed: ["Empty"], strict: true });
  assert.deepEqual(messages(result), []);
  assert.deepEqual(marksOf(result, "Empty", "toggle"), []);
  assert.equal(marksOf(result, "Full", "toggle").length, 1);
  assert.deepEqual(marksOf(result, "B", "toggle"), []);
  // A region of a composite state is no group of its own.
  const state = wrap("state P {", "[*] --> A", "--", "[*] --> C", "}");
  const region = await render(state, { collapsible: true, collapsed: ["P__r0"] });
  assert.equal(messages(region).length, 1);
  assert.deepEqual(marksOf(region, "P__r0", "toggle"), []);
  assert.equal(infoOf(await render(state, { collapsed: ["P"] }), "P").hidden, 4);
});

test("an inner group keeps its own state while the outer one is collapsed", async () => {
  const source = wrap(SHOP);
  const options = { collapsible: true, seed: 1, strict: true };
  const draw = async (collapsed, previous) => {
    const result = await render(source, {
      ...options,
      collapsed,
      previousLayout: stored(previous.layout),
    });
    assert.deepEqual(messages(result), []);
    assert.deepEqual(problemsOf(result.layout), []);
    return result;
  };
  const same = (a, b) => assert.equal(JSON.stringify(a.excalidraw), JSON.stringify(b.excalidraw));
  const open = await render(source, options);
  const inner = await draw(["store"], open);
  const both = await draw(["store", "shop"], inner);
  assert.deepEqual(ids(both.layout.nodes), ["card", "shop", "u"]);
  assert.deepEqual(ids(both.layout.collapsed), ["shop", "store"]);
  same(await draw(["store"], both), inner);
  same(await draw([], both), open);
  // The inner group is expanded or collapsed while nobody sees it.
  const outer = await draw(["shop"], both);
  same(outer, both);
  same(await draw([], outer), open);
  const changed = await draw(["shop", "store"], await draw(["shop"], open));
  same(await draw([], await draw(["store"], changed)), open);
  assert.equal((await draw([], both)).layout.collapsed, undefined);
});

test("collapsing and expanding in any order does not drift", async () => {
  let same = 0;
  let count = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const d = randomDiagram(seed);
    if (!d.groups.length) continue;
    const source = sourceOf(d);
    const options = { kind: "component", collapsible: true, seed: 1, strict: true };
    const first = await render(source, options);
    const known = problemsOf(first.layout);
    const collapsed = new Set();
    let last = first;
    for (let step = 0; step < 6; step++) {
      const { id } = d.r.pick(d.groups);
      if (!collapsed.delete(id)) collapsed.add(id);
      if (step === 5) collapsed.clear();
      last = await render(source, {
        ...options,
        collapsed: [...collapsed],
        previousLayout: stored(last.layout),
      });
      assert.deepEqual(messages(last), [], `${seed}`);
      const found = problemsOf(last.layout).filter((p) => !known.includes(p));
      assert.deepEqual(found, [], `${seed} ${step}`);
    }
    assert.deepEqual(last.layout.nodes, first.layout.nodes, `${seed}`);
    assert.equal(last.layout.collapsed, undefined);
    count++;
    if (JSON.stringify(last.excalidraw) === JSON.stringify(first.excalidraw)) same++;
  }
  // A title may stay beside a line that ran through it for a while.
  assert.ok(count > 30 && same >= count - 2, `${same} of ${count}`);
});

test("changes in between keep the drawing in order", async () => {
  const kinds = [
    "add a node",
    "rename a node",
    "remove a node",
    "add edges",
    "label an edge",
    "move a node",
    "move a group",
    "remove a group around its content",
    "add a group",
  ];
  for (let seed = 1; seed <= 50; seed++) {
    const d = randomDiagram(seed);
    if (!d.groups.length) continue;
    const options = { kind: "component", collapsible: true, seed: 1 };
    let last = await render(sourceOf(d), options);
    const known = problemsOf(last.layout).length;
    const collapsed = new Set();
    for (let step = 0; step < 8; step++) {
      const kind = step % 2 ? edit(d, `X${step}`, d.r.pick(kinds)) : "";
      if (!d.groups.length) break;
      const { id } = d.r.pick(d.groups);
      if (!collapsed.delete(id)) collapsed.add(id);
      const wanted = [...collapsed].filter((x) => d.groups.some((g) => g.id === x));
      last = await render(sourceOf(d), {
        ...options,
        collapsed: wanted,
        previousLayout: stored(last.layout),
      });
      const about = `${seed} ${step} ${kind}`;
      // Not every edited group has content left.
      const other = messages(last).filter((m) => !m.startsWith("collapsed names no group"));
      assert.deepEqual(other, [], about);
      assert.ok(problemsOf(last.layout).length <= known, `${about} ${problemsOf(last.layout)}`);
    }
  }
});

test("the content of a group follows a group that moved while it was collapsed", async () => {
  const source = (more = "") =>
    wrap(more, "component Top", "node G {\ncomponent A\ncomponent B\nA --> B\n}", "Top --> A");
  const options = { collapsible: true, seed: 1, strict: true };
  const open = await render(source(), options);
  const closed = await render(source(), {
    ...options,
    collapsed: ["G"],
    previousLayout: stored(open.layout),
  });
  const layout = stored(closed.layout);
  layout.nodes.G.x += 300;
  layout.nodes.G.y += 40;
  const back = await render(source(), { ...options, previousLayout: layout });
  assert.deepEqual(messages(back), []);
  const [a, b] = [open.layout, back.layout];
  assert.deepEqual([b.groups.G.x - a.groups.G.x, b.groups.G.y - a.groups.G.y], [300, 40]);
  for (const id of ["A", "B"])
    assert.deepEqual([b.nodes[id].x - a.nodes[id].x, b.nodes[id].y - a.nodes[id].y], [300, 40]);
  const inner = (l) => l.edges["A->B#1"].points;
  assert.deepEqual(
    inner(b),
    inner(a).map(([x, y]) => [x + 300, y + 40]),
  );
  assert.deepEqual(problemsOf(b), []);
});

test("a snapshot stays bounded and holds only what the source has", async () => {
  const options = { collapsible: true, seed: 1 };
  const open = await render(wrap(SHOP), options);
  let last = open;
  let size = 0;
  for (let i = 0; i < 6; i++) {
    last = await render(wrap(SHOP), {
      ...options,
      collapsed: i % 2 ? ["store"] : ["shop", "store"],
      previousLayout: stored(last.layout),
    });
    if (i === 1) size = JSON.stringify(last.layout).length;
  }
  assert.equal(JSON.stringify(last.layout).length, size);
  const layout = stored(last.layout);
  layout.collapsed.store.nodes.ghost = { x: 0, y: 0, width: 1, height: 1, parent: "store" };
  layout.collapsed.ghost = layout.collapsed.store;
  layout.collapsed.store.edges["ghost->db#1"] = {
    from: "ghost",
    to: "db",
    points: [
      [0, 0],
      [1, 1],
    ],
  };
  const less = SHOP.filter((line) => !/cache/i.test(line));
  const next = await render(wrap(less), {
    ...options,
    collapsed: ["store"],
    previousLayout: layout,
  });
  assert.deepEqual(messages(next), []);
  assert.deepEqual(ids(next.layout.collapsed), ["store"]);
  assert.deepEqual(ids(next.layout.collapsed.store.nodes), ["db"]);
  assert.ok(!JSON.stringify(next.layout).includes("ghost"));
});

test("the control changes the size of titles and nothing else without the option", async () => {
  const plain = await render(wrap(SHOP), { seed: 1 });
  const controls = await render(wrap(SHOP), { seed: 1, collapsible: true });
  assert.deepEqual(ids(plain.layout.nodes), ids(controls.layout.nodes));
  assert.ok(!JSON.stringify(plain.excalidraw).includes("excaliplantMark"));
  const parts = controls.excalidraw.elements;
  const box = (el) => [el.x, el.y, el.x + el.width, el.y + el.height];
  for (const id of ["shop", "store"]) {
    const own = elementsOf(controls, id);
    const [x1, y1, x2, y2] = box(own.find((el) => el.customData.excaliplantMark?.alt));
    // The control covers no text and no other mark.
    for (const el of parts) {
      if (el.type !== "text" && !["status", "badge"].includes(el.customData?.excaliplantMark?.kind))
        continue;
      const [a1, b1, a2, b2] = box(el);
      assert.ok(a2 <= x1 || a1 >= x2 || b2 <= y1 || b1 >= y2, `${id} ${el.text}`);
    }
  }
});

const CHILD_FIRST = {
  component: [
    "component",
    ["B --> C", "A --> B", "package G {", "component A", "component B", "}"],
    ["C", "G"],
  ],
  class: ["class", ["A --> C", "B --> C", "package G {", "class A", "class B", "}"], ["C", "G"]],
  state: ["state", ["A --> C", "state G {", "state A", "state B", "A --> B", "}"], ["C", "G"]],
  nested: [
    "component",
    [
      "A --> C",
      "B --> A",
      "package G {",
      "component A",
      "package H {",
      "component B",
      "}",
      "}",
      "H --> C",
    ],
    ["C", "G"],
  ],
};
for (const [name, [kind, lines, visible]] of Object.entries(CHILD_FIRST)) {
  test(`what stands before its group in the source is hidden with it: ${name}`, async () => {
    const options = { kind, collapsible: true, seed: 1, strict: true };
    const open = await render(wrap(lines), options);
    for (const collapsed of [["G"], ["G", "H"]].slice(0, name === "nested" ? 2 : 1)) {
      for (const previousLayout of [undefined, stored(open.layout)]) {
        const result = await render(wrap(lines), { ...options, collapsed, previousLayout });
        assert.deepEqual(messages(result), []);
        assert.deepEqual(ids(result.layout.nodes), visible);
        assert.deepEqual(result.layout.groups, {});
        assert.equal(infoOf(result, "G").hidden, name === "nested" ? 3 : 2);
      }
    }
  });
}

test("what stands before its group in graph data is hidden with it", async () => {
  const data = {
    version: 1,
    nodes: [
      { id: "disk", parent: "rack" },
      { id: "router", parent: "office" },
      { id: "nas", parent: "office" },
      { id: "rack", parent: "office" },
      { id: "office" },
      { id: "net" },
    ],
    edges: [
      { from: "net", to: "router" },
      { from: "disk", to: "net" },
    ],
  };
  const draw = (collapsed) => renderGraph(data, { collapsed, collapsible: true, strict: true });
  const outer = await draw(["office"]);
  assert.deepEqual(ids(outer.layout.nodes), ["net", "office"]);
  assert.equal(infoOf(outer, "office").hidden, 4);
  const inner = await draw(["rack"]);
  assert.deepEqual(ids(inner.layout.nodes), ["nas", "net", "rack", "router"]);
  assert.deepEqual(ids((await draw(["rack", "office"])).layout.nodes), ["net", "office"]);
});

test("the order of the source does not matter for what is hidden", async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const d = randomDiagram(seed);
    if (!d.groups.length) continue;
    const nodes = [
      ...d.groups.map((g) => ({ id: g.id, parent: g.parent, group: true })),
      ...d.nodes.map((n) => ({ id: n.id, parent: n.parent })),
    ];
    for (let i = nodes.length - 1; i > 0; i--) {
      const other = d.r.int(0, i);
      [nodes[i], nodes[other]] = [nodes[other], nodes[i]];
    }
    const data = {
      version: 1,
      direction: d.lr ? "LR" : "TB",
      nodes,
      edges: d.edges.map(({ from, to }) => ({ from, to })),
    };
    const parentOf = new Map(nodes.map((n) => [n.id, n.parent]));
    const collapsed = new Set();
    const options = { collapsible: true, seed: 1, strict: true };
    let last = await renderGraph(data, options);
    const known = problemsOf(last.layout).length;
    for (let step = 0; step < 5; step++) {
      const { id } = d.r.pick(d.groups);
      if (!collapsed.delete(id)) collapsed.add(id);
      last = await renderGraph(data, {
        ...options,
        collapsed: [...collapsed],
        previousLayout: step % 2 ? undefined : stored(last.layout),
      });
      assert.deepEqual(messages(last), [], `${seed} ${step}`);
      const isShown = ({ parent }) => {
        for (let p = parent; p; p = parentOf.get(p)) if (collapsed.has(p)) return false;
        return true;
      };
      const drawn = [...ids(last.layout.nodes), ...ids(last.layout.groups)].sort();
      const wanted = nodes.filter(isShown).map((n) => n.id);
      assert.deepEqual(drawn, wanted.sort(), `${seed} ${step}`);
      const now = problemsOf(last.layout);
      assert.ok(now.length <= known, `${seed} ${step} ${now}`);
    }
  }
});

test("lines and marks keep to the body of a collapsed package", async () => {
  const TAB = 12;
  for (const direction of ["LR", "TB"]) {
    for (const shape of ["package", "folder"]) {
      for (let count = 1; count <= 8; count++) {
        const other = Array.from({ length: count }, (_, i) => `n${i}`);
        const data = {
          version: 1,
          direction,
          nodes: [
            { id: "g", shape, label: "A longer title" },
            { id: "a", parent: "g", status: { state: "error" } },
            ...other.map((id) => ({ id })),
          ],
          // Both ways, so that lines arrive on two sides.
          edges: other.map((id, i) => (i % 3 ? { from: "a", to: id } : { from: id, to: "a" })),
        };
        const options = { collapsed: ["g"], seed: 1, strict: true };
        const open = await renderGraph(data, { seed: 1 });
        for (const previousLayout of [undefined, stored(open.layout)]) {
          const result = await renderGraph(data, { ...options, previousLayout });
          const about = `${direction} ${shape} ${count} ${!!previousLayout}`;
          const { x, y } = result.excalidraw.elements
            .filter((el) => infoOf(result, "g") && el.customData?.excaliplantElement?.id === "g")
            .find((el) => el.type === "rectangle" && el.width > 60);
          const body = result.layout.nodes.g;
          const top = y;
          const right = x + body.width;
          for (const el of result.excalidraw.elements) {
            const info = el.customData?.excaliplantElement;
            if (info?.kind !== "edge" || el.type !== "arrow") continue;
            const [px, py] = el.points.at(info.to === "g" ? -1 : 0);
            const [ex, ey] = [el.x + px, el.y + py];
            if (Math.abs(ex - right) < 0.5)
              assert.ok(ey >= top + 2, `${about}: beside the tab ${ey - top}`);
            else if (ex > x + 62)
              assert.ok(ey >= top - 0.5, `${about}: above the body ${ey - top}`);
          }
          const mark = elementsOf(result, "g").find(
            (el) => el.customData.excaliplantMark?.kind === "status",
          );
          const middle = mark.y + mark.height / 2;
          assert.ok(Math.abs(middle - top) < 1, `${about}: status ${middle - top} of ${TAB}`);
        }
      }
    }
  }
});

test("lines from a collapsed package to itself keep to its outline", async () => {
  for (const direction of ["LR", "TB"]) {
    for (let count = 1; count <= 3; count++) {
      const data = {
        version: 1,
        direction,
        nodes: [
          { id: "g", shape: "package", label: "Title" },
          { id: "a", parent: "g" },
        ],
        edges: Array.from({ length: count }, () => ({ from: "g", to: "g" })),
      };
      const open = await renderGraph(data, { seed: 1 });
      for (const previousLayout of [undefined, stored(open.layout)]) {
        const { layout } = await renderGraph(data, { collapsed: ["g"], seed: 1, previousLayout });
        const { x, y, width, height } = layout.nodes.g;
        for (const { points } of Object.values(layout.edges)) {
          for (const [px, py] of [points[0], points.at(-1)]) {
            const about = `${direction} ${count} ${!!previousLayout} ${px - x} ${py - y}`;
            const isAt = (a, b) => Math.abs(a - b) < 0.1;
            assert.ok(
              [x, x + width].some((e) => isAt(e, px)) || [y, y + height].some((e) => isAt(e, py)),
              about,
            );
            if (previousLayout && isAt(px, x + width)) assert.ok(py >= y + 14, about);
          }
        }
      }
    }
  }
});

test("a merged line shows the notes on its links", async () => {
  const lines = (...notes) => [
    "package G {\ncomponent A\ncomponent B\ncomponent C\ncomponent D\ncomponent E\n}",
    "component X",
    ...["A", "B", "C", "D", "E"].flatMap((id, i) => [
      `X --> ${id} : uses`,
      ...(notes[i] ? [`note on link : ${notes[i]}`] : []),
    ]),
  ];
  const textOf = async (...notes) => {
    const result = await render(wrap(lines(...notes)), { collapsed: ["G"], strict: true });
    assert.deepEqual(messages(result), []);
    return textsOf(result, "X->G#merged").join("\n");
  };
  assert.equal(await textOf(), "uses ×5");
  assert.equal(await textOf("slow", null, "slow", "over VPN"), "uses ×5\nslow\nover VPN");
  assert.equal(await textOf("1", "2", "3", "4", "5"), "uses ×5\n1\n2\n3\n(+2)");
});

test("a group on another page or in another block is no unknown group", async () => {
  const pages = wrap(
    "package A {\ncomponent a\n}",
    "newpage",
    "package B {\ncomponent b\n}",
    "newpage",
    "Alice -> Bob : hi",
  );
  const collapsed = ["A", "B"];
  for (const page of [0, 1, 2]) {
    const result = await render(pages, { page, collapsed, strict: true });
    assert.equal(result.pages, 3);
    assert.deepEqual(messages(result), [], `${page}`);
    const [all] = await renderAll(pages, { page, collapsed });
    assert.deepEqual(messages(all), [], `${page}`);
    if (page < 2) assert.equal(infoOf(result, collapsed[page]).hidden, 1);
    const missing = await render(pages, { page, collapsed: ["A", "nope"] });
    const wanted = page < 2 ? ['collapsed names no group of this diagram: "nope"'] : [];
    assert.deepEqual(messages(missing), wanted);
  }
  assert.deepEqual(messages(await render(pages, { page: 2, collapsed: ["nope"] })), [
    "collapsed has no effect on sequence diagrams",
  ]);
  const blocks = [
    wrap("package A {\ncomponent a\n}"),
    wrap("package B {\ncomponent b\n}"),
    pages.replaceAll("package A", "package C"),
  ].join("\n");
  const all = await renderAll(blocks, { collapsed: ["A", "B", "C", "nope"] });
  for (const result of all)
    assert.deepEqual(messages(result), ['collapsed names no group of this diagram: "nope"']);
  // A page that cannot be read says nothing about the one that is shown.
  const broken = wrap("package A {\ncomponent a\n}", "newpage", "@hook nonsense", "package B {");
  assert.equal(
    messages(await render(broken, { collapsed: ["A", "B"], strict: true })).length <= 1,
    true,
  );
});
