// Paths through a diagram: the pure search in Node, the highlight in a real browser.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import { renderGraph } from "../src/index.mjs";
import { findPath } from "../src/browser/path.mjs";
import { checkPath, createPathIndex, resolvePath } from "../src/browser/path_graph.mjs";
import { definitions } from "../src/draw/themes/definitions.generated.mjs";

const node = (id) => ({ kind: "node", id });
const group = (id) => ({ kind: "group", id });
const edge = (id, from, to) => ({ kind: "edge", id, from, to });
/** A scene of rectangles that carry only the metadata. */
const scene = (...entries) => ({
  type: "excalidraw",
  elements: entries.map((excaliplantElement, i) => ({
    id: `e${i}`,
    type: "rectangle",
    customData: { excaliplantElement },
  })),
});

const NETWORK = {
  version: 1,
  direction: "LR",
  nodes: [
    { id: "internet", label: "Internet", shape: "cloud" },
    { id: "gw", label: "Gateway" },
    { id: "core", label: "Core switch" },
    { id: "dc", label: "Server room", shape: "package" },
    { id: "sw1", label: "Switch A", parent: "dc" },
    { id: "sw2", label: "Switch B", parent: "dc" },
    { id: "web", label: "Web server", parent: "dc" },
    { id: "db", label: "Database", shape: "database", parent: "dc" },
    { id: "office", label: "Office", shape: "package" },
    { id: "ap", label: "Access point", parent: "office" },
    { id: "pc", label: "Laptop", parent: "office" },
  ],
  edges: [
    { from: "internet", to: "gw", label: "fibre", endHead: "arrow" },
    { from: "gw", to: "core", endHead: "arrow" },
    { from: "core", to: "sw1" },
    { from: "core", to: "sw2" },
    { from: "sw1", to: "web" },
    { from: "sw2", to: "web" },
    { from: "web", to: "db" },
    { id: "wifi", from: "core", to: "ap" },
    { from: "ap", to: "pc" },
    { from: "core", to: "sw1", label: "backup" },
  ],
};

test("findPath finds a shortest path and returns the edge IDs", () => {
  const s = scene(
    node("a"),
    node("b"),
    node("c"),
    node("d"),
    edge("a->b#1", "a", "b"),
    edge("b->c#1", "b", "c"),
    edge("a->c#1", "a", "c"),
    edge("c->d#1", "c", "d"),
  );
  assert.deepEqual(findPath(s, "a", "d"), { nodes: ["a", "c", "d"], edges: ["a->c#1", "c->d#1"] });
  assert.deepEqual(findPath(s, "b", "a"), { nodes: ["b", "a"], edges: ["a->b#1"] });
  assert.deepEqual(findPath({ excalidraw: s }, "a", "d"), findPath(s, "a", "d"));
  assert.deepEqual(findPath(s, "a", "a"), { nodes: ["a"], edges: [] });
});

test("findPath follows edges against their direction unless it is directed", () => {
  const s = scene(
    node("a"),
    node("b"),
    node("c"),
    edge("b->a#1", "b", "a"),
    edge("b->c#1", "b", "c"),
  );
  assert.deepEqual(findPath(s, "a", "c")?.nodes, ["a", "b", "c"]);
  assert.equal(findPath(s, "a", "c", { directed: true }), null);
  assert.deepEqual(findPath(s, "b", "c", { directed: true })?.nodes, ["b", "c"]);
  assert.equal(findPath(s, "c", "b", { directed: true }), null);
});

test("findPath is deterministic: the earlier edge in the scene wins", () => {
  const entries = [
    node("a"),
    node("b"),
    node("c"),
    node("d"),
    edge("x", "a", "b"),
    edge("y", "a", "c"),
    edge("p", "b", "d"),
    edge("q", "c", "d"),
    edge("a->b#1", "a", "b"),
  ];
  assert.deepEqual(findPath(scene(...entries), "a", "d"), {
    nodes: ["a", "b", "d"],
    edges: ["x", "p"],
  });
  // The same scene with the two routes swapped takes the other one.
  const swapped = [...entries.slice(0, 4), entries[5], entries[4], entries[7], entries[6]];
  assert.deepEqual(findPath(scene(...swapped), "a", "d").nodes, ["a", "c", "d"]);
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(findPath(scene(...entries), "a", "d"), findPath(scene(...entries), "a", "d"));
  }
});

test("findPath handles cycles, loops, unknown IDs and unreachable nodes", () => {
  const s = scene(
    node("a"),
    node("b"),
    node("c"),
    node("lonely"),
    edge("a->b#1", "a", "b"),
    edge("b->a#1", "b", "a"),
    edge("b->b#1", "b", "b"),
    edge("b->c#1", "b", "c"),
    edge("c->a#1", "c", "a"),
  );
  assert.deepEqual(findPath(s, "a", "c")?.nodes, ["a", "c"]);
  assert.equal(findPath(s, "a", "lonely"), null);
  assert.equal(findPath(s, "a", "missing"), null);
  assert.equal(findPath(s, "missing", "a"), null);
  assert.equal(findPath(s, "missing", "missing"), null);
  assert.throws(() => findPath(s, 1, "a"), TypeError);
  assert.throws(() => findPath({}, "a", "b"), /render result/);
});

test("findPath ignores deleted elements and edges that were not drawn", () => {
  const s = scene(
    node("a"),
    node("b"),
    node("c"),
    edge("a->b#1", "a", "b"),
    edge("b->c#1", "b", "c"),
  );
  assert.equal(findPath(s, "a", "c")?.nodes.length, 3);
  s.elements[4].isDeleted = true;
  assert.equal(findPath(s, "a", "c"), null);
  // An edge to a node that is not in the scene does not exist either.
  const dangling = scene(node("a"), node("c"), edge("a->b#1", "a", "b"), edge("b->c#1", "b", "c"));
  assert.equal(findPath(dangling, "a", "c"), null);
  // Several primitives of one edge, such as its line and its label, count once.
  const labelled = scene(node("a"), node("b"), edge("e", "a", "b"), edge("e", "a", "b"));
  assert.deepEqual(findPath(labelled, "a", "b"), { nodes: ["a", "b"], edges: ["e"] });
});

test("a group is a node: it is linked by its edges and not to its content", () => {
  const s = scene(
    group("dc"),
    node("sw"),
    node("gw"),
    node("web"),
    edge("gw->dc#1", "gw", "dc"),
    edge("sw->web#1", "sw", "web"),
  );
  assert.deepEqual(findPath(s, "gw", "dc")?.nodes, ["gw", "dc"]);
  assert.equal(findPath(s, "gw", "web"), null);
});

test("findPath works on a render result and on its document, without a DOM", async () => {
  assert.equal(typeof globalThis.document, "undefined");
  const result = await renderGraph(NETWORK);
  const found = findPath(result, "internet", "db");
  assert.deepEqual(found, {
    nodes: ["internet", "gw", "core", "sw1", "web", "db"],
    edges: ["internet->gw#1", "gw->core#1", "core->sw1#1", "sw1->web#1", "web->db#1"],
  });
  assert.deepEqual(findPath(result.excalidraw, "internet", "db"), found);
  assert.deepEqual(findPath(result, "pc", "internet", { directed: true }), null);
  assert.deepEqual(findPath(result, "internet", "pc")?.edges.at(-2), "wifi");
});

test("findPath is linear: a long chain and a dense graph finish at once", () => {
  const n = 20000;
  const entries = [];
  for (let i = 0; i < n; i++) entries.push(node(`n${i}`));
  for (let i = 1; i < n; i++) entries.push(edge(`e${i}`, `n${i - 1}`, `n${i}`));
  const started = performance.now();
  assert.equal(findPath(scene(...entries), "n0", `n${n - 1}`).edges.length, n - 1);
  const hub = [node("hub"), ...entries.slice(0, n)];
  for (let i = 0; i < n; i++) hub.push(edge(`h${i}`, "hub", `n${i}`));
  assert.deepEqual(findPath(scene(...hub), "n0", `n${n - 1}`).nodes, ["n0", "hub", `n${n - 1}`]);
  assert.ok(performance.now() - started < 3000);
});

test("resolvePath picks edges in both directions and reports what is missing", () => {
  const index = createPathIndex([
    node("a"),
    node("b"),
    node("c"),
    node("d"),
    edge("b->a#1", "b", "a"),
    edge("a->b#1", "a", "b"),
    edge("a->b#2", "a", "b"),
    edge("lane", "a", "b"),
    edge("c->b#1", "c", "b"),
  ]);
  const plan = (path) => resolvePath(index, checkPath(path));
  // The edge drawn in the direction of the path wins, then the first of the parallel ones.
  assert.deepEqual([...plan({ nodes: ["a", "b"] }).edges.keys()], ["a->b#1"]);
  assert.deepEqual(
    [...plan({ nodes: ["b", "a"] }).edges],
    [["b->a#1", { state: null, forward: true }]],
  );
  // A link drawn from c to b is a link between b and c.
  assert.deepEqual(
    [...plan({ nodes: ["b", "c"] }).edges],
    [["c->b#1", { state: null, forward: false }]],
  );
  // An explicit edge decides between parallel edges.
  assert.deepEqual([...plan({ nodes: ["a", "b"], edges: ["lane"] }).edges.keys()], ["lane"]);
  // A step without an edge shows its nodes and is reported.
  const broken = plan({ nodes: ["a", "d", "c"] });
  assert.deepEqual([...broken.nodes.keys()], ["a", "d", "c"]);
  assert.deepEqual(broken.missing, [
    { kind: "step", from: "a", to: "d" },
    { kind: "step", from: "d", to: "c" },
  ]);
  const unknown = plan({ nodes: ["a", "ghost", "b", "ghost"], edges: ["nope"] });
  assert.deepEqual(unknown.missing, [
    { kind: "edge", id: "nope" },
    { kind: "node", id: "ghost" },
  ]);
  assert.deepEqual([...unknown.nodes.keys()], ["a", "b"]);
  assert.equal(unknown.edges.size, 0, "a and b are not consecutive, so no step is guessed");
  // Edges without nodes stand for themselves with both ends.
  const alone = plan({ edges: ["c->b#1"] });
  assert.deepEqual([...alone.nodes.keys()].sort(), ["b", "c"]);
  assert.deepEqual(plan({ states: { a: "failed" }, nodes: ["a"] }).nodes.get("a"), "failed");
});

test("findPath prefers an edge in the direction of the path", () => {
  const s = scene(node("a"), node("b"), edge("back", "b", "a"), edge("fore", "a", "b"));
  assert.deepEqual(findPath(s, "a", "b").edges, ["fore"]);
  assert.deepEqual(findPath(s, "b", "a").edges, ["back"]);
});

test("a second explicit edge between the same nodes gets its own direction", () => {
  const index = createPathIndex([node("a"), node("b"), edge("x", "a", "b"), edge("y", "b", "a")]);
  const plan = resolvePath(index, checkPath({ nodes: ["a", "b"], edges: ["x", "y"] }));
  assert.equal(plan.edges.get("x").forward, true);
  assert.equal(plan.edges.get("y").forward, false, "y is drawn against the way a to b");
});

test("checkPath rejects wrong types and accepts hostile IDs", () => {
  for (const bad of [null, 1, "a", [], new Map(), { nodes: "a" }, { nodes: [1] }, { edges: {} }]) {
    assert.throws(() => checkPath(bad), TypeError, String(bad));
  }
  assert.throws(() => checkPath({ states: { a: "bad" } }), /ok, failed or unknown/);
  assert.throws(() => checkPath({ states: [], nodes: new Array(10001).fill("a") }), TypeError);
  const hostile = JSON.parse(
    '{"nodes":["__proto__","constructor"],"states":{"__proto__":"failed","constructor":"ok"}}',
  );
  const checked = checkPath(hostile);
  assert.equal(checked.states.get("__proto__"), "failed");
  assert.equal({}.failed, undefined, "no pollution");
  const index = createPathIndex([
    node("__proto__"),
    node("constructor"),
    edge("__proto__", "__proto__", "constructor"),
  ]);
  const plan = resolvePath(index, checked);
  assert.deepEqual(
    [...plan.nodes],
    [
      ["__proto__", "failed"],
      ["constructor", "ok"],
    ],
  );
  assert.deepEqual([...plan.edges.keys()], ["__proto__"]);
  // Entries that are not well formed are ignored.
  assert.equal(
    createPathIndex([null, undefined, {}, node(1), edge("e", "a", "b"), edge("f", 1, 2)]).edges
      .length,
    0,
  );
});

test("the theme colours for the path are valid in every theme", async () => {
  const { pathColors } = await import("../src/draw/path_colors.mjs");
  const { createTheme } = await import("../src/draw/theme.mjs");
  const pattern =
    /^(?:(?:path|ok|failed|unknown)=#[0-9a-f]{6}(?:[0-9a-f]{2})?,#[0-9a-f]{6}(?:[0-9a-f]{2})?,#[0-9a-f]{6}(?:[0-9a-f]{2})?;?){4}$/i;
  for (const { id } of definitions) {
    assert.match(pathColors(createTheme(id)), pattern, id);
    const result = await renderGraph(NETWORK, { theme: id });
    assert.match(result.excalidraw.appState.excaliplantPathColors, pattern, id);
    assert.match(
      await result.toSvg({ interactive: true, embedFont: false }),
      /<svg [^>]*data-excaliplant-path-colors="path=#/,
      id,
    );
  }
});

test("the default SVG and diagrams without nodes carry no path colours", async () => {
  const result = await renderGraph(NETWORK);
  assert.doesNotMatch(await result.toSvg({ embedFont: false }), /path-colors/);
  const { render } = await import("../src/index.mjs");
  const mindmap = await render("@startmindmap\n* root\n** child\n@endmindmap");
  assert.ok(!mindmap.excalidraw.elements.some((el) => el.customData?.excaliplantElement));
  assert.equal(mindmap.excalidraw.appState.excaliplantPathColors, undefined);
});

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = {
  skip: runBrowser
    ? false
    : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it in a real browser",
};

let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const result = await esbuild.build({
    stdin: {
      contents: `export * from ${file("../src/browser/live.mjs")};
        export * from ${file("../src/browser/path.mjs")};
        export * from ${file("../src/browser/hooks.mjs")};
        export * from ${file("../src/browser/status.mjs")};`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "kit",
    write: false,
    logLevel: "silent",
  });
  bundle = result.outputFiles[0].text;
  const { chromium } = await import("playwright-core");
  const args = ["--no-sandbox"];
  browser = process.env.SITE_SMOKE_BROWSER
    ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
    : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
});

after(() => browser?.close());

/** @param {import("node:test").TestContext} t */
async function openPage(
  t,
  {
    theme = "base",
    data = NETWORK,
    hooks = "",
    viewport = { width: 1600, height: 520 },
    liveStatus = false,
  } = {},
) {
  const page = await browser.newPage({ viewport });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  t.after(() => assert.deepEqual(errors, []));
  const result = await renderGraph(
    { ...data, nodes: data.nodes.map((n) => ({ ...n, ...(hooks && { hook: n.id }) })) },
    { theme, liveStatus },
  );
  const dark = /dark/.test(theme);
  await page.setContent(
    `<body style="margin:0;background:${dark ? "#121212" : "#fff"}"><main></main></body>`,
  );
  await page.addScriptTag({ content: bundle });
  await page.evaluate((doc) => {
    window.diagram = window.kit.mountDiagram(document.querySelector("main"), doc);
    window.marks = () => {
      const out = {};
      for (const el of window.diagram.svg.querySelectorAll("[data-excaliplant-path]")) {
        const mark = el.getAttribute("data-excaliplant-path");
        if (mark === "underlay" || mark === "marker") continue;
        const kind = el.getAttribute("data-excaliplant-kind") ?? "other";
        const key = el.getAttribute("data-excaliplant-key") ?? "";
        (out[`${kind}:${key}`] ??= new Set()).add(mark);
      }
      return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].join()]));
    };
  }, result.excalidraw);
  return { page, result };
}

const PATH = {
  nodes: ["internet", "gw", "core", "sw1", "web", "db"],
  states: { "core->sw1#1": "failed", sw1: "unknown", gw: "ok", "gw->core#1": "ok" },
};

test(
  "highlightPath emphasizes the path, dims the rest and keeps the content of groups",
  inBrowser,
  async (t) => {
    const { page } = await openPage(t);
    const missing = await page.evaluate((path) => {
      window.clear = window.kit.highlightPath(window.diagram.svg, path);
      return window.clear.missing;
    }, PATH);
    assert.deepEqual(missing, []);
    const marks = await page.evaluate(() => window.marks());
    for (const id of PATH.nodes) assert.equal(marks[`node:${id}`], "step", id);
    assert.equal(marks["edge:core->sw1#1"], "step");
    assert.equal(marks["edge:core->sw1#2"], "dim", "the parallel edge is not on the path");
    assert.equal(marks["node:sw2"], "dim");
    assert.equal(marks["group:office"], "dim");
    assert.equal(marks["group:dc"], "context", "the group around the path is dimmed less");
    const opacity = (id) =>
      page.evaluate((key) => {
        const el = window.diagram.svg.querySelector(`[data-excaliplant-key="${key}"]`);
        return Number(getComputedStyle(el).opacity);
      }, id);
    assert.equal(await opacity("sw2"), 0.25);
    assert.ok((await opacity("dc")) > 0.5 && (await opacity("dc")) < 1);
    assert.equal(await opacity("web"), 1);
    // A step is also drawn without colour: a pattern at the line and a symbol.
    const patterns = await page.evaluate(() => {
      const layer = window.diagram.svg.querySelector("[data-excaliplant-path-layer]");
      return {
        failed: [...layer.querySelectorAll("path[stroke-dasharray]")].map((p) =>
          p.getAttribute("stroke-linecap"),
        ),
        markers: [...layer.querySelectorAll("[data-excaliplant-path-marker]")]
          .map((m) => m.getAttribute("aria-label"))
          .sort(),
      };
    });
    assert.ok(patterns.failed.includes("butt") && patterns.failed.includes("round"));
    assert.deepEqual(
      patterns.markers,
      ["Step failed", "Step ok", "Step ok", "Step unknown"].sort(),
    );
    await page.evaluate(() => window.clear());
    assert.deepEqual(await page.evaluate(() => window.marks()), {});
    assert.equal(
      await page.evaluate(() => window.diagram.svg.querySelector("[data-excaliplant-path-layer]")),
      null,
    );
    assert.equal(
      await page.evaluate(() => window.diagram.svg.hasAttribute("data-excaliplant-path-scope")),
      false,
    );
  },
);

test(
  "a path without a node, or with a missing step, does not throw and says so",
  inBrowser,
  async (t) => {
    const { page } = await openPage(t);
    const result = await page.evaluate(() => {
      const events = [];
      window.diagram.svg.addEventListener("excaliplant:path", (e) => events.push(e.detail));
      const unknown = window.kit.highlightPath(window.diagram.svg, {
        nodes: ["nope"],
        edges: ["nada"],
      });
      const afterUnknown = { missing: unknown.missing, marks: window.marks() };
      const broken = window.kit.highlightPath(window.diagram.svg, {
        nodes: ["internet", "gw", "pc", "ghost"],
      });
      return { afterUnknown, missing: broken.missing, marks: window.marks(), events };
    });
    assert.deepEqual(result.afterUnknown.missing, [
      { kind: "edge", id: "nada" },
      { kind: "node", id: "nope" },
    ]);
    assert.deepEqual(
      result.afterUnknown.marks,
      {},
      "nothing is dimmed for a path that is not there",
    );
    assert.deepEqual(result.missing, [
      { kind: "step", from: "gw", to: "pc" },
      { kind: "node", id: "ghost" },
    ]);
    assert.equal(result.marks["node:pc"], "step");
    assert.equal(result.marks["node:core"], "dim");
    assert.deepEqual(
      result.events.map((e) => e.active),
      [true, true],
      "the second call replaced the first without an end of its own",
    );
    await assert.rejects(
      page.evaluate(() => window.kit.highlightPath(window.diagram.svg, { nodes: 3 })),
      /Expected nodes/,
    );
    await assert.rejects(
      page.evaluate(() => window.kit.highlightPath({}, { nodes: [] })),
      /inline SVG/,
    );
    await assert.rejects(
      page.evaluate(() =>
        window.kit.highlightPath(window.diagram.svg, {}, { colors: { ok: { fill: "red;x" } } }),
      ),
      /not a colour/,
    );
  },
);

test("a second call replaces the first and the old handle does nothing", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const out = await page.evaluate(() => {
    const first = window.kit.highlightPath(window.diagram.svg, { nodes: ["internet", "gw"] });
    const second = window.kit.highlightPath(window.diagram.svg, { nodes: ["pc", "ap"] });
    first();
    const still = window.marks()["node:pc"];
    const layers = window.diagram.svg.querySelectorAll("[data-excaliplant-path-layer]").length;
    second();
    return { still, layers, after: window.marks() };
  });
  assert.equal(out.still, "step");
  assert.equal(out.layers, 1);
  assert.deepEqual(out.after, {});
});

test("the highlight survives update() for elements that still exist", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const changed = structuredClone(NETWORK);
  changed.nodes.find((n) => n.id === "web").label = "Web server (new)";
  changed.nodes.push({ id: "extra", label: "Extra", parent: "dc" });
  changed.edges.push({ from: "web", to: "extra" });
  const next = await renderGraph(changed);
  const removed = await renderGraph({
    ...NETWORK,
    nodes: NETWORK.nodes.filter((n) => n.id !== "sw1"),
    edges: NETWORK.edges.filter((e) => e.from !== "sw1" && e.to !== "sw1"),
  });
  const result = await page.evaluate(
    async ({ path, next, removed }) => {
      const events = [];
      window.diagram.svg.addEventListener("excaliplant:path", (e) =>
        events.push(e.detail.missing.length),
      );
      const handle = window.kit.highlightPath(window.diagram.svg, path);
      const svg = window.diagram.svg;
      const text = () => svg.querySelector('[data-excaliplant-key="web"] text')?.textContent;
      await window.diagram.update(next);
      const afterLabel = {
        same: svg === window.diagram.svg,
        text: text(),
        marks: window.marks(),
        layers: svg.querySelectorAll("[data-excaliplant-path-layer]").length,
      };
      await window.diagram.update(removed);
      const afterRemoval = { missing: handle.missing, marks: window.marks() };
      await window.diagram.update(next);
      return {
        afterLabel,
        afterRemoval,
        back: { missing: handle.missing, marks: window.marks() },
        events,
      };
    },
    { path: PATH, next: next.excalidraw, removed: removed.excalidraw },
  );
  assert.equal(result.afterLabel.text, "Web server (new)");
  assert.equal(result.afterLabel.layers, 1);
  for (const id of PATH.nodes) assert.equal(result.afterLabel.marks[`node:${id}`], "step", id);
  assert.equal(result.afterLabel.marks["node:extra"], "dim", "new elements arrive dimmed");
  assert.equal(result.afterRemoval.missing.length >= 1, true);
  assert.deepEqual(result.afterRemoval.missing[0], { kind: "node", id: "sw1" });
  assert.equal(result.afterRemoval.marks["node:web"], "step");
  assert.deepEqual(result.back.missing, []);
  assert.equal(result.back.marks["node:sw1"], "step", "it comes back when the node does");
  assert.deepEqual(
    result.events,
    [0, 1, 0],
    "the event reports a change of missing, not every update",
  );
});

test("status symbols and badges stay above the highlight and are dimmed", inBrowser, async (t) => {
  const data = {
    version: 1,
    nodes: [
      { id: "a", status: { state: "ok" }, badges: ["v2"] },
      { id: "b" },
      { id: "c", status: { state: "error" } },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
  };
  const { page } = await openPage(t, { data, liveStatus: true });
  const seen = await page.evaluate(async () => {
    const { svg } = window.diagram;
    const layer = () => svg.querySelector("[data-excaliplant-path-layer]");
    const copies = () => [...layer().querySelectorAll('[data-excaliplant-path="mark"]')];
    const live = (id) => {
      const el = svg.querySelector(`[data-excaliplant-live-status][data-excaliplant-key="${id}"]`);
      return el && Number(getComputedStyle(el).opacity);
    };
    const settled = () => new Promise((done) => setTimeout(done, 20));
    window.kit.setStatus(svg, "b", { state: "busy" });
    const clear = window.kit.highlightPath(svg, { nodes: ["a", "b"], states: { a: "failed" } });
    const order = [...layer().children]
      .map((el) => el.getAttribute("data-excaliplant-path"))
      .filter(Boolean);
    const out = {
      order: order.filter((kind, i) => kind !== order[i - 1]),
      below: layer().nextElementSibling?.hasAttribute("data-excaliplant-live-status-layer"),
      shown: copies().filter((el) => !el.hasAttribute("display")).length,
      texts: copies().map((el) => el.textContent.trim()),
      moved: copies().filter((el) => {
        const box = (one) => {
          const b = one.getBoundingClientRect();
          return [b.x, b.y, b.width, b.height].map(Math.round).join();
        };
        return ![...svg.querySelectorAll("[data-excaliplant-mark]")].some(
          (mark) => box(mark) === box(el),
        );
      }).length,
      focusable: layer().querySelectorAll("a, [pointer-events=painted]").length,
      step: live("b"),
    };
    // Set while the highlight is shown.
    window.kit.setStatus(svg, "a", null);
    window.kit.setStatus(svg, "c", { state: "off" });
    await settled();
    out.after = copies()
      .filter((el) => !el.hasAttribute("display"))
      .map((el) => el.textContent.trim());
    out.dimmed = live("c");
    clear();
    out.cleared = live("c");
    return out;
  });
  assert.deepEqual(seen.order, ["underlay", "mark", "marker"]);
  assert.equal(seen.below, true, "symbols of setStatus() are above the highlight");
  assert.ok(seen.shown >= 3, "the status symbol and the badge");
  assert.ok(seen.texts.includes("v2"));
  assert.equal(seen.moved, 0, "a copy lies exactly on its mark");
  assert.equal(seen.focusable, 0);
  assert.equal(seen.step, 1);
  assert.ok(seen.after.length > 0 && seen.after.length < seen.shown, "only the badge is left");
  assert.equal(seen.dimmed, 0.25);
  assert.equal(seen.cleared, 1);
});

test("update() redraws the highlight where a node moved", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const moved = structuredClone(NETWORK);
  moved.nodes.unshift({
    id: "banner",
    label: "A very wide banner node at the start",
    shape: "rectangle",
  });
  const next = await renderGraph(moved);
  const boxes = await page.evaluate(
    async ({ next }) => {
      window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] });
      const rect = () => {
        const svg = window.diagram.svg;
        const node = svg.querySelector('[data-excaliplant-key="core"]').getBoundingClientRect();
        const halo = svg.querySelector("[data-excaliplant-path-layer]").getBoundingClientRect();
        return {
          node: [node.left, node.top],
          halo: [halo.left, halo.top, halo.right, halo.bottom],
        };
      };
      const before = rect();
      await window.diagram.update(next);
      return { before, after: rect() };
    },
    { next: next.excalidraw },
  );
  assert.notDeepEqual(boxes.before.node, boxes.after.node, "the diagram moved");
  const inside = ({ node, halo }) =>
    halo[0] <= node[0] + 1 && halo[2] >= node[0] && halo[1] <= node[1] + 1;
  assert.ok(inside(boxes.before) && inside(boxes.after), JSON.stringify(boxes));
});

test(
  "hover, focus and selection show every primitive of a dimmed element, with or without a hook",
  inBrowser,
  async (t) => {
    const { page } = await openPage(t);
    const hooked = await renderGraph({
      ...NETWORK,
      nodes: NETWORK.nodes.map((n) => ({ ...n, ...(n.id !== "sw1" && { hook: `h-${n.id}` }) })),
    });
    await page.evaluate((doc) => {
      window.diagram.destroy();
      window.diagram = window.kit.mountDiagram(document.querySelector("main"), doc);
      window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] });
    }, hooked.excalidraw);
    const settle = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
    /** Opacity of each primitive of a node: its shape and its label. */
    const opacities = (id) =>
      page.evaluate((key) => {
        const svg = window.diagram.svg;
        const tops = [...svg.querySelectorAll(`[data-excaliplant-key="${key}"]`)].map(
          (el) => el.closest("svg > g > *") ?? el,
        );
        return tops.map((el) => Number(getComputedStyle(el).opacity));
      }, id);
    const centre = (id) =>
      page.evaluate((key) => {
        const el = window.diagram.svg.querySelector(`[data-excaliplant-key="${key}"]`);
        const b = el.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }, id);
    const dimmed = await opacities("sw2");
    assert.ok(dimmed.length >= 2, "shape and label are separate primitives");
    assert.ok(dimmed.every((o) => o === 0.25));
    const sees = (list) => list.every((o) => o >= 0.9);

    // Hook hover, then selection, then keyboard focus.
    const at = await centre("sw2");
    await page.mouse.move(at.x, at.y);
    await settle();
    assert.ok(sees(await opacities("sw2")), "hover reveals shape and label");
    await page.mouse.click(at.x, at.y);
    await page.mouse.move(0, 0);
    await settle();
    assert.ok(sees(await opacities("sw2")), "a selected element stays visible");
    await page.mouse.click(at.x, at.y);
    await page.mouse.move(0, 0);
    await settle();
    assert.ok(
      (await opacities("sw2")).every((o) => o === 0.25),
      "and dims again when deselected",
    );
    await page.evaluate(() => {
      const el = window.diagram.svg.querySelector('[data-excaliplant-key="web"][tabindex]');
      el.focus();
    });
    await settle();
    assert.ok(sees(await opacities("web")), "keyboard focus reveals shape and label");
    await page.evaluate(() => document.activeElement.blur());
    await settle();
    assert.ok((await opacities("web")).every((o) => o === 0.25));

    // An element without a hook.
    assert.ok((await opacities("sw1")).every((o) => o === 0.25));
    const plain = await centre("sw1");
    await page.mouse.move(plain.x, plain.y);
    await settle();
    assert.ok(sees(await opacities("sw1")), "hover on an element without a hook");
    await page.mouse.move(0, 0);
    await settle();
    assert.ok((await opacities("sw1")).every((o) => o === 0.25));

    // Steps are never dimmed.
    assert.ok((await opacities("gw")).every((o) => o === 1));
  },
);

test(
  "a halo follows the outer outline only, also with hatch fills and icons",
  inBrowser,
  async (t) => {
    for (const theme of ["hachure", "sketch", "plain", "dark"]) {
      const { page } = await openPage(t, { theme });
      const out = await page.evaluate(() => {
        window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] });
        const layer = window.diagram.svg.querySelector("[data-excaliplant-path-layer]");
        const halos = [...layer.querySelectorAll('[data-excaliplant-path="underlay"]')];
        const own = (id) =>
          [...window.diagram.svg.querySelectorAll(`[data-excaliplant-key="${id}"] path`)].filter(
            (p) => p.getAttribute("stroke") !== "none",
          ).length;
        return { halos: halos.length, strokes: own("gw") + own("core") };
      });
      // One outline per node, not one per hatch stroke.
      assert.ok(out.halos <= 4, `${theme}: ${out.halos} halos`);
      if (theme === "hachure") assert.ok(out.strokes > out.halos, "hachure has more strokes");
    }
    const { page } = await openPage(t, {
      theme: "base",
      data: {
        version: 1,
        nodes: [
          { id: "a", label: "A", shape: "component" },
          { id: "b", label: "B", shape: "component" },
        ],
        edges: [{ from: "a", to: "b" }],
      },
    });
    const halos = await page.evaluate(() => {
      window.kit.highlightPath(window.diagram.svg, { nodes: ["a"] });
      return window.diagram.svg.querySelectorAll(
        '[data-excaliplant-path-layer] [data-excaliplant-path="underlay"]',
      ).length;
    });
    assert.equal(halos, 1, "no halo for the small icon of a component");
  },
);

test(
  "symbols of nodes sit on the outline, also of a cloud, and come last",
  inBrowser,
  async (t) => {
    const { page } = await openPage(t);
    const out = await page.evaluate(() => {
      const svg = window.diagram.svg;
      window.kit.highlightPath(svg, {
        nodes: ["internet", "gw"],
        states: { internet: "ok", gw: "failed" },
      });
      const layer = svg.querySelector("[data-excaliplant-path-layer]");
      const kids = [...layer.children];
      const lastUnderlay = kids
        .map((k) => k.getAttribute("data-excaliplant-path"))
        .lastIndexOf("underlay");
      const firstMarker = kids.findIndex(
        (k) => k.getAttribute("data-excaliplant-path") === "marker",
      );
      const marker = layer.querySelector('[data-excaliplant-path-marker="ok"]');
      const [, tx, ty] = /translate\(([-\d.]+) ([-\d.]+)\)/
        .exec(marker.getAttribute("transform"))
        .map(Number);
      // Distance to the nearest point of the cloud outline.
      const shapes = [...svg.querySelectorAll('[data-excaliplant-key="internet"] path')].filter(
        (p) => p.getAttribute("stroke") !== "none",
      );
      let nearest = Infinity;
      for (const p of shapes) {
        const total = p.getTotalLength();
        for (let i = 0; i <= 400; i++) {
          const q = p.getPointAtLength((total * i) / 400);
          nearest = Math.min(nearest, Math.hypot(q.x - tx, q.y - ty));
        }
      }
      return { lastUnderlay, firstMarker, nearest };
    });
    assert.ok(out.firstMarker > out.lastUnderlay, "symbols after underlays");
    assert.ok(out.nearest < 4, `the symbol is ${out.nearest}px from the cloud outline`);
  },
);

test("a symbol on a self-loop stays off the label", inBrowser, async (t) => {
  const { page } = await openPage(t, {
    data: {
      version: 1,
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      edges: [
        { id: "loop", from: "a", to: "a", label: "retry after timeout" },
        { from: "a", to: "b" },
      ],
    },
  });
  const out = await page.evaluate(() => {
    const svg = window.diagram.svg;
    window.kit.highlightPath(svg, { nodes: ["a"], edges: ["loop"], states: { loop: "failed" } });
    const marker = svg
      .querySelector('[data-excaliplant-path-marker="failed"]')
      .getBoundingClientRect();
    const text = [
      ...svg.querySelectorAll('[data-excaliplant-key="loop"] text'),
    ][0].getBoundingClientRect();
    const overlap =
      marker.left < text.right &&
      text.left < marker.right &&
      marker.top < text.bottom &&
      text.top < marker.bottom;
    return { overlap, markers: svg.querySelectorAll("[data-excaliplant-path-marker]").length };
  });
  assert.equal(out.overlap, false);
  assert.equal(out.markers, 1);
});

test("a diagram that is shown later gets its symbols and groups then", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const settle = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await page.evaluate(() => {
    document.querySelector("main").style.display = "none";
    window.kit.highlightPath(window.diagram.svg, {
      nodes: ["sw1", "web"],
      states: { sw1: "failed" },
    });
  });
  const hidden = await page.evaluate(() => ({
    markers: window.diagram.svg.querySelectorAll("[data-excaliplant-path-marker]").length,
    marks: window.marks(),
  }));
  assert.equal(hidden.markers, 0);
  assert.notEqual(hidden.marks["group:dc"], "context", "no group is guessed from empty boxes");
  await page.evaluate(() => (document.querySelector("main").style.display = ""));
  await settle();
  const shown = await page.evaluate(() => ({
    markers: window.diagram.svg.querySelectorAll("[data-excaliplant-path-marker]").length,
    marks: window.marks(),
  }));
  assert.equal(shown.markers, 1);
  assert.equal(shown.marks["group:dc"], "context");
  assert.equal(shown.marks["group:office"], "dim");
});

test("listeners may start a highlight, and null removes it", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const out = await page.evaluate(() => {
    const svg = window.diagram.svg;
    let again = null;
    svg.addEventListener("excaliplant:path", (e) => {
      if (!e.detail.active && !again)
        again = window.kit.highlightPath(svg, { nodes: ["pc", "ap"] });
    });
    const first = window.kit.highlightPath(svg, { nodes: ["gw", "core"] });
    first();
    const afterEnd = svg.querySelectorAll("[data-excaliplant-path-layer]").length;
    const replaced = window.kit.highlightPath(svg, { nodes: ["internet", "gw"] });
    const afterReplace = svg.querySelectorAll("[data-excaliplant-path-layer]").length;
    const result = window.kit.highlightPath(svg, null);
    return {
      afterEnd,
      afterReplace,
      none: result.missing,
      left: svg.querySelectorAll("[data-excaliplant-path-layer]").length,
      marks: window.marks(),
      replaced: replaced.missing,
    };
  });
  assert.equal(out.afterEnd, 1, "one layer, from the call in the listener");
  assert.equal(out.afterReplace, 1);
  assert.deepEqual(out.none, []);
  assert.equal(out.left, 0);
  assert.deepEqual(out.marks, {});
});

test("flow animation is off by default and with prefers-reduced-motion", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const count = () =>
    page.evaluate(() => window.diagram.svg.querySelectorAll("[data-excaliplant-path-flow]").length);
  await page.evaluate(() =>
    window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] }),
  );
  assert.equal(await count(), 0);
  await page.evaluate(() =>
    window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] }, { flow: true }),
  );
  assert.equal(await count(), 1);
  const animated = await page.evaluate(() => {
    const el = window.diagram.svg.querySelector("[data-excaliplant-path-flow]");
    return getComputedStyle(el).animationName;
  });
  assert.equal(animated, "excaliplant-path-flow");
  const settle = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await settle();
  assert.equal(await count(), 0, "the preference is followed while the highlight is shown");
  await page.evaluate(() =>
    window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] }, { flow: true }),
  );
  assert.equal(await count(), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await settle();
  assert.equal(await count(), 1);
  // Traveling against the direction of the edge reverses the motion.
  await page.evaluate(() =>
    window.kit.highlightPath(window.diagram.svg, { nodes: ["core", "gw"] }, { flow: true }),
  );
  assert.equal(
    await page.evaluate(() =>
      document
        .querySelector("[data-excaliplant-path-flow]")
        .getAttribute("data-excaliplant-path-flow"),
    ),
    "reverse",
  );
});

test(
  "a scene without theme colours uses a fallback, and options override the theme",
  inBrowser,
  async (t) => {
    const { page } = await openPage(t);
    const colors = await page.evaluate(() => {
      const svg = window.diagram.svg;
      const read = () =>
        [
          ...svg.querySelectorAll("[data-excaliplant-path-layer] [data-excaliplant-path=underlay]"),
        ].map((p) => p.getAttribute("stroke"));
      svg.setAttribute(
        "data-excaliplant-path-colors",
        "path=#112233,#ffffff,#000000;ok=#445566,#ffffff,#000000;failed=#778899,#ffffff,#000000;unknown=#aabbcc,#ffffff,#000000",
      );
      window.kit.highlightPath(svg, { nodes: ["gw", "core"] });
      const themed = read()[0];
      window.kit.highlightPath(
        svg,
        { nodes: ["gw", "core"] },
        { colors: { path: { fill: "#ff0000" } } },
      );
      const overridden = read()[0];
      svg.removeAttribute("data-excaliplant-path-colors");
      window.kit.highlightPath(svg, { nodes: ["gw", "core"] });
      const fallback = read()[0];
      svg.setAttribute("data-excaliplant-path-colors", 'path=#112233"onload="x,#ffffff,#000000');
      window.kit.highlightPath(svg, { nodes: ["gw", "core"] });
      return {
        themed,
        overridden,
        fallback,
        hostile: read()[0],
        html: svg.outerHTML.includes('onload="x'),
      };
    });
    assert.equal(colors.themed, "#112233");
    assert.equal(colors.overridden, "#ff0000");
    assert.equal(colors.fallback, "darkorange");
    assert.equal(colors.hostile, "darkorange");
  },
);

test("a theme change reaches the colours through update()", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const dark = await renderGraph(NETWORK, { theme: "dark" });
  const out = await page.evaluate(async (doc) => {
    window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] });
    const read = () =>
      window.diagram.svg
        .querySelector("[data-excaliplant-path-layer] [data-excaliplant-path=underlay]")
        .getAttribute("stroke");
    const light = read();
    await window.diagram.update(doc);
    return { light, dark: read() };
  }, dark.excalidraw);
  assert.equal(out.light, "#d9480f");
  assert.equal(out.dark, "#ffa94d");
});

test("two diagrams on one page keep their own dimming", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const out = await page.evaluate(
    async (doc) => {
      const second = window.kit.mountDiagram(document.querySelector("main"), doc);
      window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] }, { dim: 0.1 });
      window.kit.highlightPath(second.svg, { nodes: ["gw", "core"] }, { dim: 0.6 });
      const o = (svg) =>
        Number(getComputedStyle(svg.querySelector('[data-excaliplant-key="sw2"]')).opacity);
      return [o(window.diagram.svg), o(second.svg)];
    },
    (await renderGraph(NETWORK)).excalidraw,
  );
  assert.deepEqual(out, [0.1, 0.6]);
});

test("the work for a long path grows with its length only", inBrowser, async (t) => {
  const ids = Array.from({ length: 200 }, (_, i) => `n${i}`);
  const { page } = await openPage(t, {
    data: {
      version: 1,
      nodes: ids.map((id) => ({ id, label: id })),
      edges: ids.slice(1).map((to, i) => ({ from: ids[i], to })),
    },
  });
  const out = await page.evaluate((nodes) => {
    // How many elements are looked at in lists of children.
    const own = HTMLCollection.prototype[Symbol.iterator];
    let seen = 0;
    HTMLCollection.prototype[Symbol.iterator] = function* () {
      for (const el of { [Symbol.iterator]: () => own.call(this) }) {
        seen++;
        yield el;
      }
    };
    window.kit.highlightPath(window.diagram.svg, { nodes });
    HTMLCollection.prototype[Symbol.iterator] = own;
    const drawn = window.diagram.svg.querySelectorAll("[data-excaliplant-path-edge]").length;
    return { seen, drawn, all: window.diagram.svg.querySelectorAll("*").length };
  }, ids);
  assert.ok(out.drawn >= 199, JSON.stringify(out));
  assert.ok(out.seen <= 3 * out.all, JSON.stringify(out));
});

test("a diagram in a shadow root works", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const out = await page.evaluate(
    async (doc) => {
      const host = document.createElement("div");
      document.body.append(host);
      const shadow = host.attachShadow({ mode: "open" });
      const diagram = window.kit.mountDiagram(shadow, doc);
      const handle = window.kit.highlightPath(diagram.svg, { nodes: ["gw", "core"] });
      const sw2 = diagram.svg.querySelector('[data-excaliplant-key="sw2"]');
      return { opacity: Number(getComputedStyle(sw2).opacity), missing: handle.missing };
    },
    (await renderGraph(NETWORK)).excalidraw,
  );
  assert.deepEqual(out, { opacity: 0.25, missing: [] });
});

test(
  "pictures: a network map with a failed step in light and dark themes",
  inBrowser,
  async (t) => {
    for (const theme of ["base", "sketch", "hachure", "plain", "dark"]) {
      const { page } = await openPage(t, { theme });
      await page.evaluate(
        (path) => window.kit.highlightPath(window.diagram.svg, path, { flow: true }),
        {
          ...PATH,
          states: {
            ...PATH.states,
            "web->db#1": "unknown",
            web: "ok",
            internet: "ok",
            "internet->gw#1": "ok",
          },
        },
      );
      if (process.env.EXCALIPLANT_PATH_SHOTS) {
        await page.screenshot({ path: `${process.env.EXCALIPLANT_PATH_SHOTS}/path-${theme}.png` });
      }
    }
  },
);

test("a highlighted path adds no tab stop, also in a shadow root", inBrowser, async (t) => {
  for (const shadow of [false, true]) {
    const { page, result } = await openPage(t, { hooks: true });
    await page.evaluate(
      ({ doc, shadow }) => {
        if (shadow) {
          window.diagram.destroy();
          const host = document.querySelector("main").appendChild(document.createElement("div"));
          window.diagram = window.kit.mountDiagram(host.attachShadow({ mode: "open" }), doc);
        }
        for (const [id, where] of [
          ["first", "prepend"],
          ["last", "append"],
        ]) {
          const button = document.createElement("button");
          button.id = id;
          document.body[where](button);
        }
      },
      { doc: result.excalidraw, shadow },
    );
    /** The elements Tab reaches between the two buttons. */
    const stops = async () => {
      await page.evaluate(() => document.getElementById("first").focus());
      const found = [];
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press("Tab");
        const name = await page.evaluate(() => {
          let el = document.activeElement;
          while (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
          return el.id === "last" ? null : `${el.localName} ${el.getAttribute("aria-label")}`;
        });
        if (name === null) return found;
        found.push(name);
      }
      return found;
    };
    const without = await stops();
    assert.ok(without.length > 5);
    await page.evaluate(() => {
      window.clear = window.kit.highlightPath(window.diagram.svg, { nodes: ["gw", "core"] });
    });
    assert.deepEqual(await stops(), without, shadow ? "shadow root" : "page");
    // Focus still shows a dimmed element.
    const opacity = await page.evaluate(async () => {
      const el = window.diagram.svg.querySelector('[data-excaliplant-key="web"][tabindex]');
      el.focus();
      await new Promise((done) => setTimeout(done, 60));
      const shown = Number(getComputedStyle(el).opacity);
      el.blur();
      await new Promise((done) => setTimeout(done, 60));
      return [shown, Number(getComputedStyle(el).opacity)];
    });
    assert.deepEqual(opacity, [0.9, 0.25], shadow ? "shadow root" : "page");
  }
});
