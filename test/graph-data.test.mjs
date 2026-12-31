// Graph data: renderGraph() draws nodes, groups and edges from JSON data with
// the shared graph layout and drawing code.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { render, renderGraph, GraphDataError, LimitError, ParseError } from "../src/index.mjs";
import { GraphModel } from "../src/model/graph.mjs";
import {
  GRAPH_DATA_FIELDS,
  GRAPH_DATA_HEADS,
  GRAPH_DATA_SHAPES,
} from "../src/diagrams/graph/data.mjs";
import { excalidrawToSvg } from "../src/render/svg.mjs";

const OPTIONS = { theme: "plain", sketch: false };

/** @param {any} document */
const texts = (document) => document.elements.filter((e) => e.type === "text").map((e) => e.text);

/** @param {any} document */
const geometry = (document) =>
  document.elements.map((e) => ({
    type: e.type,
    x: e.x,
    y: e.y,
    width: e.width,
    height: e.height,
    points: e.points,
    text: e.text,
  }));

/**
 * @param {unknown} data
 * @param {string} path
 * @param {RegExp} [message]
 * @param {object} [options]
 */
async function rejects(data, path, message, options) {
  await assert.rejects(renderGraph(/** @type {any} */ (data), options), (error) => {
    assert.ok(error instanceof GraphDataError, `${error}`);
    assert.ok(error instanceof ParseError);
    assert.equal(error.code, "INVALID_GRAPH_DATA");
    assert.equal(error.path, path);
    assert.ok(error.message.startsWith(`${path || "Graph data"}: `), error.message);
    if (message) assert.match(error.message, message);
    return true;
  });
}

const base = (extra = {}) => ({ version: 1, nodes: [{ id: "a" }, { id: "b" }], ...extra });

test("renderGraph returns a RenderResult for the graph kind", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [{ id: "a" }, { id: "b", shape: "database" }],
      edges: [{ from: "a", to: "b", endHead: "arrow" }],
    },
    OPTIONS,
  );
  assert.equal(result.kind, "graph");
  assert.equal(result.name, null);
  assert.equal(result.pages, 1);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.model instanceof GraphModel);
  assert.equal(result.excalidraw.type, "excalidraw");
  assert.match(await result.toSvg({ embedFont: false }), /^<svg/);
  assert.equal((await result.toPng({ width: 200 })).readUInt32BE(16), 200);
});

test("the same graph as JSON and PlantUML has the same geometry", async () => {
  const puml = (direction) => `@startuml
${direction}
cloud "Net" as net
package "Group" as g {
  rectangle "A" as a
  database "B" as b
}
net --> a : first
a --> b : uses
a ..> b
a -[#red]-> net
@enduml`;
  const data = (direction) => ({
    version: 1,
    direction,
    nodes: [
      { id: "net", label: "Net", shape: "cloud" },
      { id: "g", label: "Group", shape: "package" },
      { id: "a", label: "A", parent: "g" },
      { id: "b", label: "B", shape: "database", parent: "g" },
    ],
    edges: [
      { from: "net", to: "a", label: "first", endHead: "arrow" },
      { from: "a", to: "b", label: "uses", endHead: "arrow" },
      { from: "a", to: "b", line: "dashed", endHead: "arrow" },
      { from: "a", to: "net", endHead: "arrow", colors: { stroke: "red" } },
    ],
  });
  for (const [direction, line] of [
    ["TB", ""],
    ["LR", "left to right direction"],
  ]) {
    const fromPlantUml = await render(puml(line), OPTIONS);
    const fromData = await renderGraph(data(direction), OPTIONS);
    assert.equal(fromData.excalidraw.elements.length, fromPlantUml.excalidraw.elements.length);
    assert.deepEqual(geometry(fromData.excalidraw), geometry(fromPlantUml.excalidraw));
  }
});

test("a group can list its children before or after itself", async () => {
  const nodes = [
    { id: "child", parent: "group", label: "Child" },
    { id: "group", shape: "rectangle", label: "Group" },
    { id: "late", parent: "group", label: "Late" },
  ];
  const result = await renderGraph({ version: 1, nodes }, OPTIONS);
  const group = result.model.nodes.get("group");
  assert.deepEqual(
    group.children.map((n) => n.id),
    ["child", "late"],
  );
  assert.equal(group.container, true);
  assert.equal(result.model.nodes.get("child").parent, group);
  assert.deepEqual(
    result.model.roots().map((n) => n.id),
    ["group"],
  );
});

test("labels, descriptions, stereotypes, edge labels and the title are shown as written", async () => {
  const label = "**bold** //it// <b>tag</b> <br>\n[[https://example.org link]]\nline two\\n kept";
  const lists = "* item\n# number\n= head =\n----\n|a|b|\n<color:red>x</color> ~~wave~~ &check";
  const result = await renderGraph(
    {
      version: 1,
      title: "<b>Title</b> **x**",
      nodes: [
        { id: "a", label, description: lists, stereotypes: ["<i>s</i>"] },
        { id: "g", label: "[[https://example.org]] **g**", shape: "package" },
        { id: "c", parent: "g", label: "@enduml\nA -> B" },
      ],
      edges: [{ from: "a", to: "c", label: "<u>l</u>\n* x", fromLabel: "**1**", toLabel: "[[u]]" }],
    },
    OPTIONS,
  );
  assert.deepEqual(result.diagnostics, []);
  const shown = texts(result.excalidraw);
  for (const expected of [
    "<b>Title</b> **x**",
    label,
    lists,
    "«<i>s</i>»",
    "[[https://example.org]] **g**",
    "@enduml\nA -> B",
    "<u>l</u>\n* x",
    "**1**",
    "[[u]]",
  ])
    assert.ok(shown.includes(expected), `missing ${JSON.stringify(expected)} in ${shown}`);
  // Nothing became a link, a list, a rule, a table or bold text.
  assert.deepEqual(
    result.excalidraw.elements.filter((e) => e.link),
    [],
  );
  assert.equal(result.model.nodes.size, 3);
});

test("the same text in PlantUML is markup, which graph data must not be", async () => {
  const markup = await render('@startuml\ncomponent "**bold**" as a\n@enduml', OPTIONS);
  assert.deepEqual(texts(markup.excalidraw), ["bold"]);
  const literal = await renderGraph(
    { version: 1, nodes: [{ id: "a", label: "**bold**" }] },
    OPTIONS,
  );
  assert.deepEqual(texts(literal.excalidraw), ["**bold**"]);
});

test("only the ID identifies a node: labels are no aliases", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [
        { id: "a", label: "b" },
        { id: "b", label: "a" },
        { id: "c", label: "same" },
        { id: "d", label: "same" },
      ],
      edges: [
        { from: "a", to: "b" },
        { from: "c", to: "d" },
      ],
    },
    OPTIONS,
  );
  assert.equal(result.model.nodes.size, 4);
  assert.deepEqual(
    result.model.edges.map((e) => [e.from, e.to]),
    [
      ["a", "b"],
      ["c", "d"],
    ],
  );
  assert.equal(result.model.aliases.size, 0);
  assert.deepEqual(texts(result.excalidraw).sort(), ["a", "b", "same", "same"]);
  // Endpoints are IDs even when a label would match.
  await rejects(
    { version: 1, nodes: [{ id: "a", label: "x" }], edges: [{ from: "a", to: "x" }] },
    "edges[0].to",
    /unknown node "x"/,
  );
});

test("GraphModel.addNode never resolves through aliases", () => {
  const model = new GraphModel("graph");
  model.addNode("a", { label: "b" });
  const second = model.addNode("b", { label: "a" });
  assert.equal(second.id, "b");
  assert.equal(model.nodes.size, 2);
  assert.equal(model.aliases.size, 0);
  assert.throws(() => model.addNode("a"), /already exists/);
});

test("edges carry the author's ID or <from>-><to>#<n> in data.key", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [{ id: "a" }, { id: "b" }],
      edges: [
        { from: "a", to: "b", label: "x" },
        { from: "b", to: "a" },
        { id: "wire", from: "a", to: "b" },
        { from: "a", to: "b", label: "changed" },
        { from: "a", to: "a" },
      ],
    },
    OPTIONS,
  );
  assert.deepEqual(
    result.model.edges.map((e) => e.data.key),
    ["a->b#1", "b->a#1", "wire", "a->b#2", "a->a#1"],
  );
});

test("hooks and tooltips bind through the existing hook system", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [
        { id: "g", shape: "package", classes: ["area"], tooltip: "The group" },
        { id: "a", parent: "g", classes: ["device", "device", "online"], hook: "dev-a" },
        { id: "b", parent: "g", tooltip: "  " },
      ],
      edges: [
        { from: "a", to: "b", label: "x", classes: ["wire"], hook: "wire-ab" },
        { from: "b", to: "a" },
      ],
    },
    { ...OPTIONS, strict: true },
  );
  const hooks = (name) =>
    result.excalidraw.elements.filter((e) => e.customData?.excaliplantHook?.name === name);
  assert.ok(hooks("dev-a").length >= 2);
  for (const el of hooks("dev-a")) {
    assert.deepEqual(el.customData.excaliplantHook.classes, ["device", "online"]);
    assert.equal(el.customData.excaliplantHook.id, "dev-a");
    assert.equal(el.customData.excaliplantHook.parent, "@line:0:0");
  }
  assert.ok(hooks("@line:0:0").length >= 2);
  // An edge: its line, the label backdrop and the label text.
  const edge = hooks("wire-ab");
  assert.deepEqual(edge.map((e) => e.type).sort(), ["arrow", "rectangle", "text"]);
  const tipped = result.excalidraw.elements.filter((e) => e.customData?.excaliplantTooltip);
  assert.ok(tipped.length >= 2);
  assert.ok(tipped.every((e) => e.customData.excaliplantTooltip === "The group"));
  // Interactive output exposes them to bindHooks.
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.match(svg, /data-excaliplant-hook="dev-a"/);
  assert.match(svg, /data-excaliplant-hook="wire-ab"/);
  assert.doesNotMatch(await result.toSvg({ embedFont: false }), /data-excaliplant/);
});

test("rendering is deterministic and leaves the input untouched", async () => {
  const data = {
    version: 1,
    title: "T",
    nodes: [
      { id: "g", shape: "folder" },
      { id: "a", parent: "g", classes: ["x"], colors: { fill: "red" }, tooltip: "t" },
      { id: "b", stereotypes: ["s"] },
    ],
    edges: [{ from: "a", to: "b", label: "l", classes: ["y"] }],
  };
  const frozen = structuredClone(data);
  const deepFreeze = (value) => {
    if (value && typeof value === "object") Object.values(value).forEach(deepFreeze);
    return Object.freeze(value);
  };
  deepFreeze(data);
  const one = await renderGraph(data, { seed: "s" });
  const two = await renderGraph(data, { seed: "s", layoutCache: false });
  assert.deepEqual(one.excalidraw, two.excalidraw);
  assert.deepEqual(data, frozen);
  const other = await renderGraph(data, { seed: "other" });
  assert.notDeepEqual(other.excalidraw, one.excalidraw);
});

test("the structured input rejects what the format does not allow, with the JSON path", async () => {
  await rejects(null, "", /must be an object/);
  await rejects([], "", /must be an object/);
  await rejects("nodes", "", /must be an object/);
  await rejects({ nodes: [] }, "version", /must be 1/);
  await rejects({ version: 2, nodes: [] }, "version", /must be 1/);
  await rejects({ version: 1 }, "nodes", /must be an array/);
  await rejects({ version: 1, nodes: {} }, "nodes", /must be an array/);
  await rejects(base({ edges: "x" }), "edges", /must be an array/);
  await rejects(base({ title: 4 }), "title", /must be a string/);
  await rejects(base({ direction: "RL" }), "direction", /must be one of TB, LR/);
  await rejects({ version: 1, nodes: [{ id: "a" }, 4] }, "nodes[1]", /must be an object/);
  await rejects({ version: 1, nodes: [{}] }, "nodes[0].id", /must be a string/);
  await rejects({ version: 1, nodes: [{ id: "" }] }, "nodes[0].id", /must not be empty/);
  await rejects({ version: 1, nodes: [{ id: 7 }] }, "nodes[0].id", /must be a string/);
  await rejects({ version: 1, nodes: [{ id: "a\nb" }] }, "nodes[0].id", /control characters/);
  await rejects({ version: 1, nodes: [{ id: "a\tb" }] }, "nodes[0].id", /control characters/);
  await rejects({ version: 1, nodes: [{ id: "x".repeat(257) }] }, "nodes[0].id", /at most 256/);
  await rejects({ version: 1, nodes: [{ id: "__root" }] }, "nodes[0].id", /reserved/);
  await rejects(
    { version: 1, nodes: [{ id: "a", label: 5 }] },
    "nodes[0].label",
    /must be a string/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", stereotypes: ["ok", 3] }] },
    "nodes[0].stereotypes[1]",
    /must be a string/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", stereotypes: "x" }] },
    "nodes[0].stereotypes",
    /must be an array/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", shape: "blob" }] },
    "nodes[0].shape",
    /must be one of actor, agent/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", parent: 3 }] },
    "nodes[0].parent",
    /string or null/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", colors: [] }] },
    "nodes[0].colors",
    /must be an object/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", colors: { fill: "nope" } }] },
    "nodes[0].colors.fill",
    /colour/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", colors: { strokeStyle: "wavy" } }] },
    "nodes[0].colors.strokeStyle",
    /one of solid/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", colors: { strokeWidth: 0 } }] },
    "nodes[0].colors.strokeWidth",
    /above 0/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", colors: { strokeWidth: "3" } }] },
    "nodes[0].colors.strokeWidth",
    /above 0/,
  );
  await rejects(
    { ...base(), edges: [{ from: "a", to: "b", colors: { stroke: 1 } }] },
    "edges[0].colors.stroke",
    /must be a string/,
  );
  await rejects(base({ edges: [4] }), "edges[0]", /must be an object/);
  await rejects(base({ edges: [{ to: "b" }] }), "edges[0].from", /must be a string/);
  await rejects(base({ edges: [{ from: "a" }] }), "edges[0].to", /must be a string/);
  await rejects(
    base({ edges: [{ from: "a", to: "b", line: "wavy" }] }),
    "edges[0].line",
    /one of solid, dashed, dotted/,
  );
  await rejects(
    base({
      edges: [
        { from: "a", to: "b" },
        { from: "a", to: "b", endHead: "spear" },
      ],
    }),
    "edges[1].endHead",
    /must be one of/,
  );
  await rejects(
    base({ edges: [{ from: "a", to: "b", label: false }] }),
    "edges[0].label",
    /must be a string/,
  );
});

test("duplicate IDs, unknown references and parent cycles are named", async () => {
  await rejects(
    { version: 1, nodes: [{ id: "a" }, { id: "b" }, { id: "a" }] },
    "nodes[2].id",
    /duplicate ID "a" \(see nodes\[0\]\)/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a" }, { id: "b", parent: "ghost" }] },
    "nodes[1].parent",
    /unknown node "ghost"/,
  );
  await rejects(
    base({
      edges: [
        { from: "a", to: "b" },
        { from: "ghost", to: "b" },
      ],
    }),
    "edges[1].from",
    /unknown node "ghost"/,
  );
  await rejects(base({ edges: [{ from: "a", to: "ghost" }] }), "edges[0].to", /unknown node/);
  await rejects(
    { version: 1, nodes: [{ id: "a", parent: "a" }] },
    "nodes[0].parent",
    /its own parent/,
  );
  await rejects(
    {
      version: 1,
      nodes: [
        { id: "ok" },
        { id: "a", parent: "c" },
        { id: "b", parent: "a" },
        { id: "c", parent: "b" },
      ],
    },
    "nodes[1].parent",
    /parent cycle "a" -> "c" -> "b" -> "a"/,
  );
  await rejects(
    base({
      edges: [
        { id: "x", from: "a", to: "b" },
        { id: "x", from: "b", to: "a" },
      ],
    }),
    "edges[1].id",
    /duplicate ID "x" \(see edges\[0\]\.id\)/,
  );
  await rejects(
    base({
      edges: [
        { id: "a->b#1", from: "b", to: "a" },
        { from: "a", to: "b" },
      ],
    }),
    "edges[1]",
    /default ID "a->b#1" is already used by edges\[0\]\.id/,
  );
  await rejects(
    base({
      nodes: [{ id: "a", hook: "same" }, { id: "b" }],
      edges: [{ from: "a", to: "b", hook: "same" }],
    }),
    "edges[0].hook",
    /duplicate hook ID "same" \(see nodes\[0\]\.hook\)/,
  );
  // A node and an edge may use the same ID: they are different kinds of element.
  await renderGraph(base({ edges: [{ id: "a", from: "a", to: "b" }] }), OPTIONS);
});

test("hook names, classes and links are validated", async () => {
  await rejects(
    { version: 1, nodes: [{ id: "a", hook: "1bad" }] },
    "nodes[0].hook",
    /start with a letter/,
  );
  await rejects({ version: 1, nodes: [{ id: "a", hook: 4 }] }, "nodes[0].hook", /string/);
  await rejects(
    { version: 1, nodes: [{ id: "a", classes: ["ok", "has space"] }] },
    "nodes[0].classes[1]",
    /start with a letter/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", classes: Array.from({ length: 33 }, (_, i) => `c${i}`) }] },
    "nodes[0].classes",
    /at most 32/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", link: "javascript:alert(1)" }] },
    "nodes[0].link",
    /http, https or mailto/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", link: "https://example.org/a b" }] },
    "nodes[0].link",
    /http, https or mailto/,
  );
  const ok = await renderGraph(
    { version: 1, nodes: [{ id: "a", link: "mailto:ops@example.org" }] },
    OPTIONS,
  );
  const links = ok.excalidraw.elements.map((e) => e.link).filter(Boolean);
  assert.ok(links.length > 0);
  assert.ok(links.every((link) => link === "mailto:ops@example.org"));
});

test("unknown fields are reported and ignored, or rejected in strict mode", async () => {
  const data = {
    version: 1,
    theme: "x",
    nodes: [{ id: "a", status: "ok", colors: { glow: "red" } }, { id: "b" }],
    edges: [{ from: "a", to: "b", weight: 3 }],
  };
  const result = await renderGraph(data, OPTIONS);
  assert.deepEqual(
    result.diagnostics.map((d) => d.message),
    [
      'Graph data: unknown field "theme"',
      'nodes[0]: unknown field "status"',
      'nodes[0].colors: unknown field "glow"',
      'edges[0]: unknown field "weight"',
    ],
  );
  await rejects(data, "", /unknown field "theme"/, { strict: true });
  const withSchema = await renderGraph({ $schema: "./graph-data.schema.json", ...base() }, OPTIONS);
  assert.deepEqual(withSchema.diagnostics, []);
});

test("control characters in texts are removed with a diagnostic, line breaks stay", async () => {
  const result = await renderGraph(
    { version: 1, nodes: [{ id: "a", label: "x\u0000y\r\nz‮\u0007" }] },
    OPTIONS,
  );
  assert.deepEqual(texts(result.excalidraw), ["xy\nz‮"]);
  assert.deepEqual(
    result.diagnostics.map((d) => d.message),
    ["nodes[0].label: control characters were removed"],
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", label: "\u0000" }] },
    "nodes[0].label",
    /control/,
    {
      strict: true,
    },
  );
});

test("DEFAULT_LIMITS apply to graph data", async () => {
  await assert.rejects(
    renderGraph(
      { version: 1, nodes: [{ id: "a" }, { id: "b" }, { id: "c" }] },
      { limits: { maxNodes: 2 } },
    ),
    (error) => error instanceof LimitError && /More than 2 nodes/.test(error.message),
  );
  await assert.rejects(
    renderGraph(
      base({
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "a" },
        ],
      }),
      { limits: { maxEdges: 1 } },
    ),
    (error) => error instanceof LimitError && /More than 1 edges/.test(error.message),
  );
  await assert.rejects(
    renderGraph(
      { version: 1, nodes: [{ id: "a", label: "x".repeat(11) }] },
      { limits: { maxTextLength: 10 } },
    ),
    (error) =>
      error instanceof LimitError && /^nodes\[0\]\.label: longer than 10/.test(error.message),
  );
  await assert.rejects(
    renderGraph(
      {
        version: 1,
        nodes: [
          { id: "a", description: "x".repeat(60) },
          { id: "b", label: "y".repeat(60) },
        ],
      },
      { limits: { maxInputBytes: 100 } },
    ),
    (error) => error instanceof LimitError && /^nodes\[1\]\.label: the text/.test(error.message),
  );
  await assert.rejects(
    renderGraph(base(), { limits: { maxElements: 3 } }),
    (error) => error instanceof LimitError && /drawing elements/.test(error.message),
  );
  await assert.rejects(
    renderGraph(base(), { aspectRatio: -1 }),
    (error) => error instanceof RangeError,
  );
});

test("parent chains are checked in linear time, however long", async () => {
  const limits = { maxNodes: 300_000 };
  const long = 250_000;
  // Reversed order: every node names the next one as its parent, then the last closes the ring.
  const ring = Array.from({ length: long }, (_, i) => ({
    id: `n${i}`,
    parent: `n${(i + 1) % long}`,
  }));
  const started = performance.now();
  await rejects({ version: 1, nodes: ring }, "nodes[0].parent", /parent cycle "n0" -> "n1" -> /, {
    limits,
  });
  // A straight chain is no cycle but is too deep to draw.
  const chain = Array.from({ length: long }, (_, i) => ({
    id: `n${i}`,
    parent: i ? `n${i - 1}` : null,
  }));
  await assert.rejects(
    renderGraph({ version: 1, nodes: chain.reverse() }, { limits }),
    (error) =>
      error instanceof LimitError && /nested inside more than 64 groups/.test(error.message),
  );
  assert.ok(performance.now() - started < 20_000, "validation took too long");
});

test("a chain of 64 nested groups still draws", async () => {
  const nodes = Array.from({ length: 65 }, (_, i) => ({
    id: `n${i}`,
    parent: i ? `n${i - 1}` : null,
  }));
  const result = await renderGraph({ version: 1, nodes }, OPTIONS);
  assert.equal(result.model.nodes.get("n64").depth, 64);
});

test("an empty graph renders", async () => {
  const result = await renderGraph({ version: 1, nodes: [] }, OPTIONS);
  assert.equal(result.excalidraw.elements.length, 0);
});

test("plain objects only: class instances and inherited values are refused", async () => {
  class Node {
    id = "a";
  }
  await rejects({ version: 1, nodes: [new Node()] }, "nodes[0]", /must be an object/);
  const polluted = Object.create({ nodes: [{ id: "inherited" }], version: 1 });
  await rejects(polluted, "", /must be an object/);
  const bare = Object.assign(Object.create(null), { version: 1, nodes: [{ id: "a" }] });
  assert.equal((await renderGraph(bare, OPTIONS)).model.nodes.size, 1);
  // `__proto__` from JSON.parse is an ordinary key: it is reported and never applied.
  const parsed = JSON.parse(
    '{"version":1,"nodes":[{"id":"a","__proto__":{"parent":"ghost","label":"polluted"}}]}',
  );
  const result = await renderGraph(parsed, OPTIONS);
  assert.deepEqual(texts(result.excalidraw), ["a"]);
  assert.deepEqual(
    result.diagnostics.map((d) => d.message),
    ['nodes[0]: unknown field "__proto__"'],
  );
  assert.equal(
    Object.getPrototypeOf(result.model.nodes.get("a")),
    Object.getPrototypeOf(new (result.model.nodes.get("a").constructor)("x")),
  );
  assert.equal({}.label, undefined);
});

test("the JSON Schema matches the fields, shapes and heads the code accepts", async () => {
  const schema = JSON.parse(
    await readFile(new URL("../docs/graph-data.schema.json", import.meta.url), "utf8"),
  );
  const keys = (object) => Object.keys(object.properties).sort();
  assert.deepEqual(keys(schema), [...GRAPH_DATA_FIELDS.root].sort());
  assert.deepEqual(keys(schema.$defs.node), [...GRAPH_DATA_FIELDS.node].sort());
  assert.deepEqual(keys(schema.$defs.edge), [...GRAPH_DATA_FIELDS.edge].sort());
  assert.deepEqual(
    keys(schema.$defs.node.properties.colors),
    [...GRAPH_DATA_FIELDS.nodeColors].sort(),
  );
  assert.deepEqual(
    keys(schema.$defs.edge.properties.colors),
    [...GRAPH_DATA_FIELDS.edgeColors].sort(),
  );
  assert.deepEqual(schema.$defs.node.properties.shape.enum, GRAPH_DATA_SHAPES);
  assert.deepEqual(schema.$defs.edge.properties.startHead.enum, GRAPH_DATA_HEADS);
  assert.deepEqual(schema.$defs.edge.properties.endHead.enum, GRAPH_DATA_HEADS);
  assert.deepEqual(schema.required, ["version", "nodes"]);
  assert.deepEqual(schema.$defs.node.required, ["id"]);
  assert.deepEqual(schema.$defs.edge.required, ["from", "to"]);
});

test("every shape and head in the format renders", async () => {
  const nodes = GRAPH_DATA_SHAPES.map((shape) => ({ id: shape, shape }));
  const edges = GRAPH_DATA_HEADS.map((head, i) => ({
    from: nodes[i % nodes.length].id,
    to: nodes[(i + 1) % nodes.length].id,
    startHead: head,
    endHead: head,
  }));
  const result = await renderGraph({ version: 1, nodes, edges }, { ...OPTIONS, strict: true });
  assert.deepEqual(result.diagnostics, []);
});

test("the example in the documentation is valid and renders without diagnostics", async () => {
  const page = await readFile(new URL("../docs/graph-data.md", import.meta.url), "utf8");
  const example = /```json\n([\s\S]*?)```/.exec(page)[1];
  const result = await renderGraph(JSON.parse(example), { ...OPTIONS, strict: true });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.model.nodes.size, 4);
  assert.deepEqual(
    result.model.edges.map((e) => e.data.key),
    ["internet->router#1", "lan"],
  );
  assert.match(page, /@startjson/);
});

test("interactive SVG of graph data is escaped like any other", async () => {
  const hostile = '"><script>alert(1)</script><g onload="alert(2)';
  const result = await renderGraph(
    {
      version: 1,
      title: hostile,
      nodes: [
        {
          id: hostile,
          label: hostile,
          tooltip: hostile,
          description: hostile,
          stereotypes: [hostile],
        },
        { id: "b" },
      ],
      edges: [{ id: hostile, from: hostile, to: "b", label: hostile, fromLabel: hostile }],
    },
    OPTIONS,
  );
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.doesNotMatch(svg, /<script|\sonload="/);
  assert.match(excalidrawToSvg(result.excalidraw, { embedFont: false }), /&lt;script&gt;/);
});

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);

test(
  "hooks from graph data react to real pointer input in a browser",
  { skip: !runBrowser },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const args = ["--no-sandbox"];
    const browser = process.env.SITE_SMOKE_BROWSER
      ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
      : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    t.after(() => browser.close());
    const page = await browser.newPage();
    const result = await renderGraph(
      {
        version: 1,
        nodes: [
          {
            id: "a",
            label: "Alpha",
            classes: ["device"],
            hook: "alpha",
            tooltip: "First <b>node</b>",
          },
          { id: "b", label: "Beta", classes: ["device"] },
        ],
        edges: [{ from: "a", to: "b", label: "wire", hook: "wire" }],
      },
      { theme: "plain", strict: true },
    );
    const svg = await result.toSvg({ interactive: true, padding: 0, embedFont: false });
    const url = "https://example.test/graph";
    await page.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: `<!doctype html><main>${svg}</main>` }),
    );
    await page.goto(url);
    const module = await readFile(new URL("../src/browser/hooks.mjs", import.meta.url), "utf8");
    await page.addScriptTag({
      type: "module",
      content: `${module}\nObject.assign(window, { bindHooks });`,
    });
    await page.evaluate(() => {
      window.events = [];
      document
        .querySelector("main")
        .addEventListener("excaliplant:hook", (event) => window.events.push(event.detail));
      window.bindHooks(document.querySelector("svg"));
    });
    const element = (el) => page.locator(`[data-excaliplant-element-id="${el.id}"]`).first();
    const label = (text) => result.excalidraw.elements.find((el) => el.text === text);
    await element(label("Alpha")).click();
    await element(label("wire")).click();
    await element(label("Beta")).click();
    const events = await page.evaluate(() => window.events);
    const names = events.map((event) => [event.id ?? null, event.classes ?? [], event.type]);
    assert.ok(
      events.some((event) => event.id === "alpha"),
      JSON.stringify(names),
    );
    assert.ok(
      events.some((event) => event.id === "wire"),
      JSON.stringify(names),
    );
    assert.ok(
      events.some((event) => event.classes?.includes("device") && !event.id),
      JSON.stringify(names),
    );
    // The tooltip is plain text, not markup.
    const title = await page.locator("svg title", { hasText: "First" }).first().textContent();
    assert.equal(title, "First <b>node</b>");
  },
);
