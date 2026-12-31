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

/** @param {any} document */
const elementsOf = (document) => [
  ...new Set(
    document.elements
      .map((e) => e.customData?.excaliplantElement)
      .filter(Boolean)
      .map((e) => `${e.kind}:${e.id}`),
  ),
];

test("edges carry the author's ID or <from>-><to>#<n> as their public ID", async () => {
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
    elementsOf(result.excalidraw).filter((e) => e.startsWith("edge:")),
    ["edge:a->b#1", "edge:b->a#1", "edge:wire", "edge:a->b#2", "edge:a->a#1"],
  );
  assert.equal(result.model.edges[2].authorId, "wire");
  // The author's ID does not shift the numbers of the edges without one.
  assert.equal(result.model.edges[3].authorId ?? null, null);
});

test("an author's edge ID may equal a derived one, and groups are groups", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [{ id: "a" }, { id: "b" }, { id: "g", group: true }, { id: "c", parent: "g" }],
      edges: [
        { id: "a->b#1", from: "b", to: "a" },
        { from: "a", to: "b" },
      ],
    },
    OPTIONS,
  );
  const names = elementsOf(result.excalidraw);
  assert.ok(names.includes("edge:a->b#1"));
  assert.ok(names.includes("group:g"));
  assert.ok(names.includes("node:c"));
  assert.equal(new Set(names).size, names.length);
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
  await assert.rejects(
    renderGraph({ version: 1, nodes: [{ id: "x".repeat(257) }] }, OPTIONS),
    (error) =>
      error instanceof LimitError && error.message === "nodes[0].id: longer than 256 characters",
  );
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
    { version: 1, nodes: [{ id: "a", line: "wavy" }] },
    "nodes[0].line",
    /one of solid, dashed, dotted/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", lineWidth: 0 }] },
    "nodes[0].lineWidth",
    /above 0/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", lineWidth: "3" }] },
    "nodes[0].lineWidth",
    /above 0/,
  );
  await rejects(
    base({ edges: [{ from: "a", to: "b", lineWidth: 21 }] }),
    "edges[0].lineWidth",
    /at most 20/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", group: "yes" }] },
    "nodes[0].group",
    /true or false/,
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
  await assert.rejects(
    renderGraph(
      { version: 1, nodes: [{ id: "a", classes: Array.from({ length: 33 }, (_, i) => `c${i}`) }] },
      OPTIONS,
    ),
    (error) =>
      error instanceof LimitError && error.message === "nodes[0].classes: more than 32 entries",
  );
  await assert.rejects(
    renderGraph({ version: 1, nodes: [{ id: "a", link: `https://e.org/${"x".repeat(2048)}` }] }),
    (error) =>
      error instanceof LimitError && error.message === "nodes[0].link: longer than 2048 characters",
  );
  await assert.rejects(
    renderGraph({ version: 1, nodes: [{ id: "a", hook: "h".repeat(65) }] }),
    (error) =>
      error instanceof LimitError && error.message === "nodes[0].hook: longer than 64 characters",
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
      "theme: unknown field",
      "nodes[0].status: unknown field",
      "nodes[0].colors.glow: unknown field",
      "edges[0].weight: unknown field",
    ],
  );
  await rejects(data, "theme", /unknown field/, { strict: true });
  // The version comes first: data of another version is not read for its fields.
  await rejects({ version: 2, theme: "x", nodes: [] }, "version", /must be 1/, { strict: true });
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
    (error) => error instanceof LimitError && error.message === "nodes: more than 2 entries",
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
    (error) => error instanceof LimitError && error.message === "edges: more than 1 entries",
  );
  await assert.rejects(
    renderGraph(
      { version: 1, nodes: [{ id: "a", label: "x".repeat(11) }] },
      { limits: { maxTextLength: 10 } },
    ),
    (error) =>
      error instanceof LimitError && error.message === "nodes[0].label: longer than 10 characters",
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
  // Links count in the same budget as the texts.
  await assert.rejects(
    renderGraph(
      {
        version: 1,
        nodes: [
          { id: "a", link: `https://example.org/${"x".repeat(60)}` },
          { id: "b", link: `https://example.org/${"y".repeat(60)}` },
        ],
      },
      { limits: { maxInputBytes: 150 } },
    ),
    (error) => error instanceof LimitError && /^nodes\[1\]\.link: the text/.test(error.message),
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
    ["nodes[0].__proto__: unknown field"],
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
  assert.equal(schema.$id, "https://grethel-labs.github.io/excaliplant/graph-data.schema.json");
  const keys = (object) => Object.keys(object.properties).sort();
  /** The enumeration of a property that may also be null. */
  const names = (property) => property.enum.filter((value) => value !== null);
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
  assert.deepEqual(names(schema.$defs.node.properties.shape), GRAPH_DATA_SHAPES);
  assert.deepEqual(names(schema.$defs.edge.properties.startHead), GRAPH_DATA_HEADS);
  assert.deepEqual(names(schema.$defs.edge.properties.endHead), GRAPH_DATA_HEADS);
  assert.deepEqual(schema.$defs.line.enum, ["solid", "dashed", "dotted"]);
  assert.deepEqual(schema.required, ["version", "nodes"]);
  assert.deepEqual(schema.$defs.node.required, ["id"]);
  assert.deepEqual(schema.$defs.edge.required, ["from", "to"]);
  // null means "not given" everywhere except for the required fields.
  const allowsNull = (property) =>
    property.enum?.includes(null) ||
    [].concat(property.type ?? []).includes("null") ||
    property.anyOf?.some((alternative) => alternative.type === "null");
  for (const [owner, required] of [
    [schema, ["version", "nodes"]],
    [schema.$defs.node, ["id"]],
    [schema.$defs.edge, ["from", "to"]],
  ]) {
    for (const [name, property] of Object.entries(owner.properties)) {
      if (name === "$schema") continue;
      assert.equal(Boolean(allowsNull(property)), !required.includes(name), name);
    }
  }
  // Duplicate classes are merged, so the schema must not forbid them.
  assert.equal(JSON.stringify(schema).includes("uniqueItems"), false);
  // The union of heads in the types matches the heads in the schema.
  const source = await readFile(new URL("../src/diagrams/graph/data.mjs", import.meta.url), "utf8");
  const union = /@typedef \{([^}]*)\} GraphDataHead/.exec(source)[1];
  assert.deepEqual(
    [...union.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    GRAPH_DATA_HEADS,
  );
});

test("the package exports the schema", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.exports["./graph-data.schema.json"], "./docs/graph-data.schema.json");
  assert.ok(pkg.files.includes("docs/graph-data.schema.json"));
  const schema = JSON.parse(
    await readFile(new URL("../docs/graph-data.schema.json", import.meta.url), "utf8"),
  );
  assert.match(schema.$id, /graph-data\.schema\.json$/);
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
    elementsOf(result.excalidraw).filter((e) => e.startsWith("edge:")),
    ["edge:internet->router#1", "edge:lan"],
  );
  assert.match(page, /@startjson/);
});

test("groups show their description and stereotypes as written", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [
        { id: "g", group: true, description: "**d** <b>x</b>\n* item", stereotypes: ["<i>s</i>"] },
        { id: "p", shape: "package", description: "[[u]] //e//", stereotypes: ["**k**"] },
        { id: "c", parent: "p" },
      ],
    },
    OPTIONS,
  );
  assert.deepEqual(result.diagnostics, []);
  const shown = texts(result.excalidraw);
  for (const expected of ["**d** <b>x</b>\n* item", "«<i>s</i>»", "[[u]] //e//", "«**k**»"])
    assert.ok(shown.includes(expected), `missing ${JSON.stringify(expected)} in ${shown}`);
});

test("stereotypes named C4 and c4boundary are shown and force no fill", async () => {
  const data = (stereotypes) => ({
    version: 1,
    nodes: [{ id: "a", stereotypes }, { id: "b" }],
  });
  const plain = await renderGraph(data([]), { theme: "default" });
  const c4 = await renderGraph(data(["C4", "c4boundary", "c4"]), { theme: "default" });
  assert.ok(texts(c4.excalidraw).includes("«C4» «c4boundary» «c4»"), `${texts(c4.excalidraw)}`);
  const fill = (result) =>
    result.excalidraw.elements.find(
      (e) => e.type === "rectangle" && e.customData?.excaliplantElement?.id === "a",
    ).fillStyle;
  assert.equal(fill(c4), fill(plain));
  // In PlantUML the same stereotype selects the C4 look and is not shown.
  const puml = await render("@startuml\ncomponent a <<c4>>\n@enduml", OPTIONS);
  assert.deepEqual(
    texts(puml.excalidraw).filter((t) => /c4/i.test(t)),
    [],
  );
});

test("lineWidth and line set the outline of nodes, groups and edges", async () => {
  const result = await renderGraph(
    {
      version: 1,
      nodes: [
        { id: "a", lineWidth: 4, line: "dashed" },
        { id: "g", group: true, lineWidth: 3, line: "dotted" },
        { id: "b" },
      ],
      edges: [{ from: "a", to: "b", lineWidth: 5, line: "dotted" }],
    },
    OPTIONS,
  );
  const shape = (id, type) =>
    result.excalidraw.elements.find(
      (e) => e.type === type && e.customData?.excaliplantElement?.id === id,
    );
  assert.equal(shape("a", "rectangle").strokeWidth, 4);
  assert.equal(shape("a", "rectangle").strokeStyle, "dashed");
  assert.equal(shape("g", "rectangle").strokeWidth, 3);
  assert.equal(shape("g", "rectangle").strokeStyle, "dotted");
  assert.equal(shape("a->b#1", "arrow").strokeWidth, 5);
  assert.equal(shape("a->b#1", "arrow").strokeStyle, "dotted");
  assert.notEqual(shape("b", "rectangle").strokeWidth, 4);
});

test("a long label line that starts with | wraps and stays literal", async () => {
  const words = "word ".repeat(80).trim();
  const result = await renderGraph(
    {
      version: 1,
      nodes: [{ id: "a", label: `|${words}`, description: `| ${words}` }, { id: "b" }],
      edges: [{ from: "a", to: "b", label: `|${words}` }],
    },
    OPTIONS,
  );
  assert.deepEqual(result.diagnostics, []);
  const lines = texts(result.excalidraw).filter((t) => t.includes("word"));
  assert.equal(lines.length, 3);
  for (const text of lines) {
    assert.ok(text.includes("\n"), "the line is wrapped");
    assert.ok(text.startsWith("|"));
    assert.equal(text.replaceAll("\n", " ").replace(/^\|\s*/, ""), words);
  }
});

test("colours are a name, #rgb, #rrggbb, #rrggbbaa or transparent", async () => {
  const good = ["red", "Red", "#abc", "#AABBCC", "#aabbccdd", "transparent"];
  const result = await renderGraph(
    {
      version: 1,
      nodes: good.map((fill, i) => ({ id: `n${i}`, colors: { fill, stroke: fill, text: fill } })),
      edges: [{ from: "n0", to: "n1", colors: { stroke: "#abc" } }],
    },
    { ...OPTIONS, strict: true },
  );
  assert.deepEqual(result.diagnostics, []);
  for (const bad of [
    "red-ish",
    "red/blue",
    "none",
    "abc",
    "#abcd",
    "#red",
    "",
    " red",
    "rgb(1,2,3)",
  ])
    await rejects(
      { version: 1, nodes: [{ id: "a", colors: { text: bad } }] },
      "nodes[0].colors.text",
      /colour/,
    );
  await rejects(
    base({ edges: [{ from: "a", to: "b", colors: { stroke: "red-ish" } }] }),
    "edges[0].colors.stroke",
    /colour/,
  );
});

test("null means not given for every optional field", async () => {
  const empty = await renderGraph(base({ edges: [{ from: "a", to: "b" }] }), OPTIONS);
  const result = await renderGraph(
    {
      version: 1,
      title: null,
      direction: null,
      edges: [
        {
          id: null,
          from: "a",
          to: "b",
          label: null,
          fromLabel: null,
          toLabel: null,
          startHead: null,
          endHead: null,
          classes: null,
          hook: null,
          colors: { stroke: null },
          line: null,
          lineWidth: null,
        },
      ],
      nodes: [
        {
          id: "a",
          label: null,
          shape: null,
          parent: null,
          group: null,
          description: null,
          stereotypes: null,
          link: null,
          tooltip: null,
          classes: null,
          hook: null,
          colors: { fill: null, stroke: null, text: null },
          line: null,
          lineWidth: null,
        },
        { id: "b", colors: null },
      ],
    },
    { ...OPTIONS, strict: true },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(geometry(result.excalidraw), geometry(empty.excalidraw));
});

test("group: true draws an empty group, group: false on a parent is an error", async () => {
  const result = await renderGraph(
    { version: 1, nodes: [{ id: "g", group: true }, { id: "n" }] },
    OPTIONS,
  );
  assert.ok(elementsOf(result.excalidraw).includes("group:g"));
  assert.ok(elementsOf(result.excalidraw).includes("node:n"));
  const parent = await renderGraph(
    { version: 1, nodes: [{ id: "g" }, { id: "n", parent: "g" }] },
    OPTIONS,
  );
  assert.ok(elementsOf(parent.excalidraw).includes("group:g"));
  await rejects(
    {
      version: 1,
      nodes: [
        { id: "g", group: false },
        { id: "n", parent: "g" },
      ],
    },
    "nodes[0].group",
    /must not be false/,
  );
  const leaf = await renderGraph({ version: 1, nodes: [{ id: "g", group: false }] }, OPTIONS);
  assert.ok(elementsOf(leaf.excalidraw).includes("node:g"));
});

test("duplicate classes are merged", async () => {
  const result = await renderGraph(
    { version: 1, nodes: [{ id: "a", classes: ["x", "y", "x", "x"] }] },
    OPTIONS,
  );
  assert.deepEqual(result.diagnostics, []);
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  const classes = [...svg.matchAll(/data-excaliplant-hook-classes="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(classes.length > 0);
  for (const value of classes) assert.deepEqual(value.split(/\s+/), ["x", "y"]);
});

test("U+FFFE and U+FFFF are removed from texts and refused in IDs and links", async () => {
  const result = await renderGraph(
    {
      version: 1,
      title: "t\uFFFEt",
      nodes: [{ id: "a", label: "x\uFFFFy\uFFFE", description: "d\uFFFF", tooltip: "q\uFFFE" }],
    },
    OPTIONS,
  );
  assert.deepEqual(texts(result.excalidraw).sort(), ["d", "tt", "xy"]);
  assert.equal(result.diagnostics.length, 4);
  const png = await result.toPng();
  assert.ok(png.length > 100);
  await rejects({ version: 1, nodes: [{ id: "a\uFFFF" }] }, "nodes[0].id", /control/);
  await rejects({ version: 1, nodes: [{ id: "a\uFFFE" }] }, "nodes[0].id", /control/);
  await rejects(
    { version: 1, nodes: [{ id: "a", link: "https://example.org/\uFFFF" }] },
    "nodes[0].link",
    /http, https or mailto/,
  );
  await rejects(
    { version: 1, nodes: [{ id: "a", hook: "h\uFFFE" }] },
    "nodes[0].hook",
    /start with a letter/,
  );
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
