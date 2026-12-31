// Scene IDs, stroke seeds and logical element metadata depend on the author's
// elements, not on the drawing order.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { render } from "../src/index.mjs";
import { sha256 } from "../src/core/hash.mjs";
import { GraphModel } from "../src/model/graph.mjs";
import { identifyGraph } from "../src/model/identity.mjs";

const wrap = (lines, type = "uml") => `@start${type}\n${lines.join("\n")}\n@end${type}`;
const elementOf = (el) => el.customData?.excaliplantElement;
const scene = async (source, options) =>
  (await render(source, { strict: true, ...options })).excalidraw.elements;

/** The metadata without the coordinates, which follow the layout as `x` and `y` do. */
const unplaced = ({ excaliplantPosition: _, ...metadata }) => metadata;

/** What must survive a change elsewhere, by scene ID. */
const identities = (elements) =>
  new Map(
    elements
      .filter(elementOf)
      .map(({ id, type, text, seed, versionNonce, groupIds, customData }) => [
        id,
        { type, text, seed, versionNonce, groupIds, customData: unplaced(customData) },
      ]),
  );

/** Every primitive in `before` whose logical element passes `kept` is unchanged in `after`. */
function assertKept(before, after, kept = () => true) {
  const next = identities(after);
  let count = 0;
  for (const [id, identity] of identities(before)) {
    if (!kept(identity.customData.excaliplantElement)) continue;
    assert.deepEqual(next.get(id), identity, id);
    count++;
  }
  assert.ok(count > 0, "the comparison covers some elements");
}

/** IDs are unique and every reference between elements resolves in both directions. */
function assertConsistent(elements) {
  const byId = new Map(elements.map((el) => [el.id, el]));
  assert.equal(byId.size, elements.length, "scene IDs are unique");
  for (const el of elements) {
    assert.match(el.id, /^[A-Za-z0-9_-]{1,256}$/);
    for (const binding of [el.startBinding, el.endBinding]) {
      if (binding)
        assert.ok(byId.get(binding.elementId).boundElements.some(({ id }) => id === el.id));
    }
    for (const { id } of el.boundElements ?? []) {
      const arrow = byId.get(id);
      assert.ok([arrow.startBinding, arrow.endBinding].some((b) => b?.elementId === el.id));
    }
    for (const group of el.groupIds) {
      assert.ok(!byId.has(group), "groups and elements have separate IDs");
      const owners = elements.filter((other) => other.groupIds.includes(group)).map(elementOf);
      for (const owner of owners) assert.deepEqual(owner, elementOf(el));
    }
  }
}

const graph = [
  'package "Shop" as shop {',
  '  component "Web" as web',
  '  component "Orders" as orders',
  "}",
  'component "Payments" as payments',
  'database "Ledger" as ledger',
  'web "1" --> "n" orders : places >',
  "orders --> payments",
  "orders ..> payments : retries",
  "orders --> orders : ages",
  "payments --> ledger",
  "note right of ledger : Nightly backup",
];

test("adding, removing or reordering unrelated elements changes no ID, seed or metadata", async () => {
  const base = await scene(wrap(graph));
  assertConsistent(base);

  // Unrelated additions at the front shift the drawing order of everything.
  const added = await scene(
    wrap([
      "title Added",
      'component "Audit" as audit',
      "audit --> ledger",
      "note left of audit : First",
      ...graph,
    ]),
  );
  assertConsistent(added);
  assertKept(base, added);
  assertKept(added, base, ({ id, from }) => !id.startsWith("audit") && !from?.startsWith("audit"));

  const reordered = await scene(
    wrap([graph[5], graph[4], ...graph.slice(0, 4), ...graph.slice(6).reverse()]),
  );
  // Only the two parallel edges are related, and they swapped places.
  assertKept(base, reordered, ({ id }) => !id.startsWith("orders->payments"));
  const parallel = (elements) =>
    elements.filter((el) => el.type === "arrow" && elementOf(el).id.startsWith("orders->payments"));
  assert.deepEqual(
    parallel(base).map((el) => elementOf(el).id),
    ["orders->payments#1", "orders->payments#2"],
  );
  assert.notEqual(parallel(reordered)[0].strokeStyle, parallel(base)[0].strokeStyle);
  assert.equal(elementOf(parallel(reordered)[0]).id, "orders->payments#1");
});

test("a line that crosses a container title does not shift the title's IDs", async () => {
  const lines = [
    'rectangle "A long container title for crossing lines" as outer {',
    "  component inner",
    "}",
    "component above",
  ];
  const quiet = await scene(wrap(lines));
  const crossed = await scene(wrap([...lines, "above --> inner"]));
  assert.ok(
    crossed.some((el) => el.id.endsWith("-title-plate-0")),
    "the added line makes the title draw a plate",
  );
  assertKept(quiet, crossed);
  assertConsistent(crossed);
});

test("a line that changes the detected diagram kind keeps the IDs", async () => {
  const component = ['component "Web" as web', "rectangle orders", "web --> orders : uses"];
  const deployment = ['node "Host" as host', "host --> net : serves"];
  for (const [lines, added, before, after] of [
    [component, "usecase pay", "component", "usecase"],
    [component, "class Order", "component", "class"],
    [deployment, "usecase pay", "deployment", "usecase"],
  ]) {
    const base = await render(wrap(lines));
    const changed = await render(wrap([...lines, added]));
    assert.deepEqual([base.kind, changed.kind], [before, after]);
    assertKept(base.excalidraw.elements, changed.excalidraw.elements);
  }
});

test("arrowheads and labels of an edge are numbered separately", async () => {
  const link = async (arrow) => scene(wrap(["class A", "class B", `A ${arrow} B : uses`]));
  const base = await link('--> "many"');
  const more = await link('"one <b>or</b> two" x--> "many"');
  assert.ok(more.length > base.length + 3, "two strokes of the head and several texts");
  assertKept(base, more);
  assertConsistent(more);
});

test("changing a label keeps the IDs of nodes, groups and edges", async () => {
  const base = await scene(wrap(graph));
  const relabelled = await scene(
    wrap(
      graph.map((line) =>
        line
          .replace('"Shop"', '"Storefront"')
          .replace('"Orders"', '"Order service"')
          .replace("retries", "tries again"),
      ),
    ),
  );
  const shape = (elements) =>
    elements.filter(elementOf).map(({ id, type, seed, customData }) => ({
      id,
      type,
      seed,
      customData: unplaced(customData),
    }));
  assert.deepEqual(shape(relabelled), shape(base));
  assert.ok(relabelled.some((el) => el.text === "tries again"));

  // A label that appears leaves the line and the end labels alone.
  const plain = await scene(wrap(graph.map((line) => line.replace(" : places >", ""))));
  assertKept(plain, base);
});

test("elements without an ID in the source are numbered within their neighbour", async () => {
  const notes = [
    "component a",
    "component b",
    "note right of a : one",
    "note left of b : two",
    "note left of b : three",
  ];
  const base = await scene(wrap(notes));
  assert.deepEqual(
    new Set(base.map(elementOf).filter(({ kind, id }) => kind === "node" && id.includes("note"))),
    new Set([
      { kind: "node", id: "a.note#1" },
      { kind: "node", id: "b.note#1" },
      { kind: "node", id: "b.note#2" },
    ]),
  );
  assertKept(await scene(wrap(notes.toSpliced(2, 1))), base);

  // An author who picked such a name keeps it, wherever the name appears.
  const taken = await scene(wrap([...notes, "[a.note#1]"]));
  const byId = (id) => taken.filter((el) => elementOf(el)?.id === id).map(({ text }) => text);
  assert.ok(byId("a.note#1").includes("a.note#1"));
  assert.ok(byId("a.note#2").includes("one"));
  assertConsistent(taken);

  const chen = [
    "entity PERSON {",
    "Name",
    "Born",
    "}",
    "entity MOVIE {",
    "Name",
    "Code <<key>>",
    "}",
  ];
  const chart = await scene(wrap(chen, "chen"));
  assert.ok(chart.some((el) => elementOf(el)?.id === "MOVIE.Name#1"));
  assertConsistent(chart);
  assertKept(await scene(wrap(chen.toSpliced(1, 1), "chen")), chart);

  const legacy = (first) => [
    '(*) --> "Read"',
    ...(first ? ['if "empty" then', '-->[yes] "Stop"', "else", '-->[no] "Parse"', "endif"] : []),
    '"Save" --> "Check"',
    'if "valid" then',
    '-->[yes] "Done"',
    "endif",
  ];
  const activity = await scene(wrap(legacy(true)));
  assert.ok(activity.some((el) => elementOf(el)?.id === "Check.if#1"));
  assertConsistent(activity);
  assertKept(await scene(wrap(legacy(false))), activity);
});

test("every graph family covers its nodes, groups and edges with metadata", async () => {
  const sources = {
    class: ["class A {", "+run()", "}", "package P {", "class B", "}", 'A "1" *-- "n" B : has'],
    object: ["object A", "object B", "A --> B"],
    usecase: ["actor A", "usecase (Buy) as B", "A --> B"],
    deployment: ["node A {", "artifact B", "}", "cloud C", "B --> C"],
    state: ["[*] --> A", "state A {", "[*] --> B", "--", "[*] --> C", "}", "A --> [*]"],
  };
  for (const [kind, lines] of Object.entries(sources)) {
    const result = await render(wrap(lines), { strict: true });
    assert.equal(result.kind, kind);
    const { elements } = result.excalidraw;
    assertConsistent(elements);
    assert.ok(
      elements.every((el) => ["node", "group", "edge"].includes(elementOf(el)?.kind)),
      kind,
    );
    const nodes = new Set(
      elements
        .map(elementOf)
        .filter(({ kind }) => kind !== "edge")
        .map(({ id }) => id),
    );
    for (const { kind: type, from, to } of elements.map(elementOf)) {
      assert.deepEqual([nodes.has(from), nodes.has(to)], Array(2).fill(type === "edge"));
    }
  }
});

test("custom heads and labels belong to their edge", async () => {
  const elements = await scene(
    wrap(["class A", "class B", 'A "one" x--+ "two" B : some <b>rich</b> text']),
  );
  const edge = elements.filter((el) => elementOf(el).kind === "edge");
  assert.ok(edge.length > 7, "arrow, two drawn heads and three labels");
  for (const el of edge)
    assert.deepEqual(elementOf(el), { kind: "edge", id: "A->B#1", from: "A", to: "B" });
  assert.equal(edge.find((el) => el.text === "rich").customData.bold, true);
  assertConsistent(elements);
});

test("participants are nodes and keep their IDs when others join", async () => {
  const lines = [
    'actor "Ann" as ann',
    "participant shop",
    "ann -> shop : order",
    "note over shop : busy",
  ];
  const base = await scene(wrap(lines));
  assertConsistent(base);
  const shop = base.filter((el) => elementOf(el)?.id === "shop");
  assert.equal(shop.filter((el) => el.text === "shop").length, 2, "head and footbox");
  assert.ok(shop.every((el) => elementOf(el).kind === "node"));
  const joined = await scene(wrap(["title Shop", "database stock", ...lines, "shop -> stock"]));
  assertConsistent(joined);
  assertKept(base, joined);
  // Messages and notes have sequences of their own.
  const seeds = (elements) =>
    ["order", "busy"].map((text) => {
      const { id, seed } = elements.find((el) => el.text === text);
      return { id, seed };
    });
  assert.deepEqual(seeds(joined), seeds(base));
});

test("the render seed separates scenes and equal renders are identical", async () => {
  const [first, again, other] = await Promise.all([
    scene(wrap(graph)),
    scene(wrap(graph)),
    scene(wrap(graph), { seed: "other" }),
  ]);
  assert.deepEqual(first, again);
  const ids = new Set(first.map((el) => el.id));
  assert.ok(other.every((el) => !ids.has(el.id)));
  assert.deepEqual(other.map(elementOf), first.map(elementOf));
});

test("hostile names give unique IDs that do not depend on each other", async () => {
  const long = "x".repeat(300);
  const names = [
    ...["a", "b", "c", "a->b", "b->c", "a->b->c", "a->b#1", "a#1", "a-b", "a_-b", "a_b", "n-a"],
    ...["a b", "a_x0020b", "a__b", "a.b", "-", "_", "ä", "ä", "😀", "0", "title", "a-title-0"],
    ...["__proto__", "constructor", "toString", "<b>", "&lt;b&gt;"],
    ...[`${long}1`, `${long}2`, `${long}-1`, `h-${sha256(`n-${long}1`)}`],
  ];
  const quoted = names.map((name) => `"${name}"`);
  const edges = quoted.flatMap((from) => quoted.map((to) => `${from} -> ${to};`));
  const parallel = ['"a->b" -> "c";', '"a" -> "b->c";', '"a" -> "a";'];
  const nodes = quoted.map((name) => `${name};`);
  const dot = (statements) => `@startdot\ndigraph g {\n${statements.join("\n")}\n}\n@enddot`;

  // Identity only: laying out a thousand edges adds nothing here.
  const { parse } = await import("../src/index.mjs");
  const read = (statements) => identifyGraph(parse(dot(statements)).model);
  const all = read([...nodes, ...edges, ...parallel]);
  for (const map of [all.nodes, all.edges]) {
    const values = [...map.values()];
    assert.equal(new Set(values.map(({ token }) => token)).size, values.length);
    assert.equal(new Set(values.map(({ element }) => element.id)).size, values.length);
    for (const { token } of values) assert.match(token, /^[A-Za-z0-9_-]{1,220}$/);
  }
  assert.equal(all.edges.size, names.length ** 2 + parallel.length);

  const token = ({ edges }, from, to) =>
    [...edges.values()]
      .filter(({ element }) => element.from === from && element.to === to)
      .map(({ token }) => token);
  const alone = read(['"a" -> "b->c";']);
  assert.deepEqual(token(alone, "a", "b->c"), token(all, "a", "b->c").slice(0, 1));

  // Draw a part of them.
  const drawn = await scene(
    dot([...nodes, ...edges.filter((_, i) => i % 23 === 0), ...parallel, ...parallel]),
  );
  assertConsistent(drawn);
});

test("author IDs name an edge regardless of its position", () => {
  const model = new GraphModel("test");
  model.add("a");
  model.add("b", { container: true });
  model.connect("a", "b", { authorId: "uplink" });
  model.connect("a", "b");
  model.connect("a", "b", { authorId: "a->b#3" });
  model.connect("a", "b");
  model.connect("a", "b", { authorId: "uplink" });
  model.connect("a", "missing");
  const { nodes, edges } = identifyGraph(model);
  assert.deepEqual(
    [...nodes.values()].map(({ element }) => element),
    [
      { kind: "node", id: "a" },
      { kind: "group", id: "b" },
    ],
  );
  // `n` leaves out edges with an ID and passes over taken numbers. A duplicate
  // falls back to a derived ID.
  assert.deepEqual(
    [...edges.values()].map(({ element }) => element.id),
    ["uplink", "a->b#1", "a->b#3", "a->b#2", "a->b#4"],
  );
  assert.equal(new Set([...edges.values()].map(({ token }) => token)).size, 5);
});

test("interactive SVG names the logical element and the default SVG stays plain", async () => {
  const result = await render(
    wrap([
      "@hook #web alias:web",
      '@tooltip alias:ledger "Books"',
      ...graph,
      "component linked [[https://example.com]]",
    ]),
    { strict: true },
  );
  const plain = await result.toSvg({ embedFont: false });
  assert.doesNotMatch(plain, /data-excaliplant/);
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  const groups = svg.match(/<g data-excaliplant-kind="[^>]*>/g);
  const count = (id) =>
    result.excalidraw.elements.filter(
      (el) => elementOf(el)?.id === id && !(el.strokeColor === "transparent" && !el.text),
    ).length;
  for (const [kind, id] of [
    ["node", "web"],
    ["node", "ledger"],
    ["node", "linked"],
    ["group", "shop"],
  ]) {
    const start = `<g data-excaliplant-kind="${kind}" data-excaliplant-key="${id}"`;
    assert.equal(groups.filter((tag) => tag.startsWith(start)).length, count(id), id);
  }
  assert.ok(
    groups.some((tag) =>
      tag.startsWith(
        '<g data-excaliplant-kind="edge" data-excaliplant-key="web-&gt;orders#1" data-excaliplant-from="web" data-excaliplant-to="orders"',
      ),
    ),
  );
  // Removing the new attributes leaves the markup that hooks already relied on.
  const bare = result.toJSON();
  for (const el of bare.elements) delete el.customData?.excaliplantElement;
  const { excalidrawToSvg } = await import("../src/render/svg.mjs");
  assert.equal(
    svg.replace(/ data-excaliplant-(?:kind|key|from|to|position|parent)="[^"]*"/g, ""),
    excalidrawToSvg(bare, { interactive: true, embedFont: false }),
  );
});

test("the documented schema and example match the scene metadata", async () => {
  const schema = JSON.parse(
    await readFile(new URL("../docs/hooks.schema.json", import.meta.url), "utf8"),
  ).$defs.sceneElement;
  for (const element of (await scene(wrap(graph))).map(elementOf)) {
    const rules = [schema, ...(element.kind === "edge" ? [schema.then] : [])];
    for (const key of rules.flatMap((rule) => rule.required)) assert.ok(key in element, key);
    for (const [key, value] of Object.entries(element)) {
      const { type, enum: values } = schema.properties[key];
      assert.ok(values ? values.includes(value) : typeof value === type, key);
    }
  }
  const spec = await readFile(new URL("../docs/hooks.md", import.meta.url), "utf8");
  const [, example] = /### Connections and labels[\s\S]+?```js\n([\s\S]+?)```/.exec(spec);
  const run = new Function("result", `${example}\nreturn parts;`);
  const elements = await scene(
    wrap(["component orders", "component payments", "orders --> payments : pays"]),
  );
  assert.deepEqual(
    run({ excalidraw: { elements } }).map((el) => el.type),
    ["arrow", "rectangle", "text"],
  );
});

test("the bundled SHA-256 matches the platform digest", () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 5000]) {
    const text = "n-Orders_x00e4".repeat(400).slice(0, length);
    assert.equal(sha256(text), createHash("sha256").update(text).digest("hex"), String(length));
  }
});
