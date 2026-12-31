// What a collapsed group hides still counts for `setStatus()`, `findPath()` and
// `highlightPath()`: the same input gives the same picture as in the data.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import { render, renderGraph } from "../src/index.mjs";
import { findPath } from "../src/browser/path.mjs";
import { checkPath, indexScene, resolvePath } from "../src/browser/path_graph.mjs";
import { readContent } from "../src/draw/content.mjs";
import { STATUS_STATES } from "../src/draw/status.mjs";
import { randomDiagram } from "./graph_geometry.mjs";

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = { skip: runBrowser ? false : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 to run it" };

/** A server room with a rack and a NAS, a printer in an office, and lines across. */
const MAP = {
  version: 1,
  direction: "LR",
  nodes: [
    { id: "gw", label: "Gateway" },
    { id: "room", label: "Server room", group: true },
    { id: "rack", label: "Rack", group: true, parent: "room" },
    { id: "web", label: "Web server", parent: "rack" },
    { id: "db", label: "Database", parent: "rack", shape: "database" },
    { id: "nas", label: "NAS", parent: "room" },
    { id: "office", label: "Office", group: true },
    { id: "printer", parent: "office" },
    { id: "cloud", label: "Backup", shape: "cloud" },
  ],
  edges: [
    { id: "gw-web", from: "gw", to: "web", endHead: "arrow" },
    { id: "gw-nas", from: "gw", to: "nas", endHead: "arrow" },
    { id: "web-db", from: "web", to: "db", endHead: "arrow" },
    { id: "db-nas", from: "db", to: "nas", endHead: "arrow" },
    { id: "nas-cloud", from: "nas", to: "cloud", endHead: "arrow" },
    { id: "gw-office", from: "gw", to: "office" },
  ],
};
const PLACES = MAP.nodes.map((n) => n.id);
const withStatus = (statuses, data = MAP) => ({
  ...data,
  nodes: data.nodes.map((n) => (statuses[n.id] ? { ...n, status: statuses[n.id] } : n)),
});
const draw = (data, collapsed, options) =>
  renderGraph(data, { strict: true, collapsed, liveStatus: true, ...options });
const contentsOf = (result) =>
  Object.fromEntries(
    result.excalidraw.elements
      .filter((el) => el.customData?.excaliplantContent)
      .map((el) => [
        el.customData.excaliplantElement.id,
        readContent(el.customData.excaliplantContent),
      ]),
  );
const resolve = (result, path) => {
  const { nodes, edges, missing } = resolvePath(indexScene(result), checkPath(path));
  return { nodes: Object.fromEntries(nodes), edges: Object.fromEntries(edges), missing };
};
const edge = (id, from, to, at) => ({ id, from, to, at });

test("the scene names once what a collapsed group hides and a line stands for", async () => {
  const data = withStatus({ nas: { state: "error", text: "disk full" }, rack: { state: "ok" } });
  const result = await draw(data, ["room"]);
  assert.deepEqual(contentsOf(result), {
    room: {
      own: false,
      nodes: [
        { id: "rack", name: "Rack", status: { state: "ok" } },
        { id: "web", name: "Web server", status: null },
        { id: "db", name: "Database", status: null },
        { id: "nas", name: "NAS", status: { state: "error", text: "disk full" } },
      ],
      edges: [edge("web-db", "web", "db", 2), edge("db-nas", "db", "nas", 3)],
    },
    "gw->room#merged": {
      own: false,
      nodes: [],
      edges: [edge("gw-web", "gw", "web", 0), edge("gw-nas", "gw", "nas", 1)],
    },
    "nas-cloud": { own: false, nodes: [], edges: [edge("nas-cloud", "nas", "cloud", 4)] },
  });
  const own = await draw(withStatus({ room: { state: "ok" } }), ["room"]);
  assert.equal(contentsOf(own).room.own, true);
  // Names and statuses are only there for `setStatus()`.
  const quiet = await draw(data, ["room"], { liveStatus: false });
  assert.deepEqual(
    quiet.excalidraw.elements.find((el) => el.customData?.excaliplantContent).customData
      .excaliplantContent.nodes,
    [["rack"], ["web"], ["db"], ["nas"]],
  );
});

test("only an interactive SVG with a collapsed group names its content", async () => {
  const collapsed = await draw(MAP, ["room"]);
  const svg = (result, interactive) => result.toSvg({ interactive, embedFont: false });
  assert.equal((await svg(collapsed, true)).match(/data-excaliplant-content='/g).length, 3);
  assert.doesNotMatch(await svg(collapsed, false), /excaliplant-content/);
  const open = await draw(MAP, []);
  assert.deepEqual(contentsOf(open), {});
  assert.doesNotMatch(await svg(open, true), /excaliplant-content/);
});

test("an edge to a hidden element does not appear when its group is collapsed", async () => {
  const source = `@startuml
package "Group" as g {
  component A as a
  component B as b
}
component X as x
x --> a
a --> x
x --> b
hide a
@enduml`;
  for (const collapsed of [[], ["g"]]) {
    const result = await render(source, { collapsed, strict: true });
    const arrows = result.excalidraw.elements.filter((el) => el.type === "arrow");
    assert.equal(arrows.length, 1, `collapsed: ${collapsed}`);
  }
});

test("a path through a collapsed group shows on the group and its lines", async () => {
  const result = await draw(MAP, ["room"]);
  const through = { nodes: ["gw", "web", "db", "nas", "cloud"] };
  assert.deepEqual(resolve(result, through), {
    nodes: { gw: null, room: null, cloud: null },
    edges: {
      "gw->room#merged": { state: null, forward: true },
      "nas-cloud": { state: null, forward: true },
    },
    missing: [],
  });
  const back = resolve(result, { nodes: [...through.nodes].reverse() });
  assert.deepEqual(
    Object.values(back.edges).map((e) => e.forward),
    [false, false],
  );
  // It can end inside, and edges can come without nodes.
  assert.deepEqual(resolve(result, { nodes: ["gw", "nas"] }).nodes, { gw: null, room: null });
  assert.deepEqual(resolve(result, { edges: ["web-db"] }), {
    nodes: { room: null },
    edges: {},
    missing: [],
  });
  // Or name what is drawn.
  for (const path of [{ nodes: ["gw", "room"] }, { edges: ["gw->room#merged"] }]) {
    assert.deepEqual(resolve(result, path), {
      nodes: { gw: null, room: null },
      edges: { "gw->room#merged": { state: null, forward: true } },
      missing: [],
    });
  }
  // A step to the group uses the edge that the path names.
  const chosen = resolve(result, {
    nodes: ["room", "gw"],
    edges: ["gw-nas"],
    states: { "gw-nas": "ok" },
  });
  assert.deepEqual(chosen.edges, { "gw->room#merged": { state: "ok", forward: false } });
  assert.deepEqual(chosen.missing, []);
  // What the diagram does not have stays missing.
  assert.deepEqual(resolve(result, { nodes: ["gw", "db", "nope", "web", "nas"] }).missing, [
    { kind: "step", from: "gw", to: "db" },
    { kind: "node", id: "nope" },
    { kind: "step", from: "web", to: "nas" },
  ]);
});

test("the worst state of the hidden steps counts: failed, unknown, ok, none", async () => {
  const result = await draw(MAP, ["room"]);
  const nodes = ["gw", "web", "db", "nas", "cloud"];
  const state = (states) => {
    const found = resolve(result, { nodes, edges: ["gw-nas"], states });
    return [found.nodes.room, found.edges["gw->room#merged"].state];
  };
  assert.deepEqual(state({}), [null, null]);
  assert.deepEqual(state({ web: "ok" }), ["ok", null]);
  assert.deepEqual(state({ web: "ok", nas: "unknown" }), ["unknown", null]);
  assert.deepEqual(state({ web: "failed", db: "unknown", nas: "ok" }), ["failed", null]);
  assert.deepEqual(state({ web: "ok", "db-nas": "failed" }), ["failed", null]);
  assert.deepEqual(state({ "gw-web": "ok" }), [null, "ok"]);
  assert.deepEqual(state({ "gw-web": "ok", "gw-nas": "failed" }), [null, "failed"]);
  assert.deepEqual(state({ "gw->room#merged": "unknown", "gw-web": "ok" }), [null, "unknown"]);
  // As in the open diagram, a state of something beside the path does not count.
  assert.deepEqual(resolve(result, { nodes: ["gw", "web"], states: { nas: "failed" } }).nodes, {
    gw: null,
    room: null,
  });
});

test("findPath finds the way of the open diagram through collapsed groups", async () => {
  const [open, closed, inner] = await Promise.all([
    draw(MAP, []),
    draw(MAP, ["room", "office"]),
    draw(MAP, ["rack"]),
  ]);
  for (const [from, to] of [
    ["gw", "cloud"],
    ["web", "cloud"],
    ["db", "gw"],
    ["office", "db"],
    ["printer", "gw"],
  ]) {
    const path = findPath(open, from, to);
    assert.deepEqual(findPath(closed, from, to), path, `${from} ${to}`);
    assert.deepEqual(findPath(inner, from, to), path, `${from} ${to}`);
  }
  // A collapsed group stands for what is in it, and the result fits the open diagram.
  assert.equal(findPath(open, "cloud", "room"), null);
  assert.deepEqual(findPath(closed, "cloud", "room"), {
    nodes: ["cloud", "nas"],
    edges: ["nas-cloud"],
  });
  assert.deepEqual(findPath(closed, "room", "office"), {
    nodes: ["web", "gw", "office"],
    edges: ["gw-web", "gw-office"],
  });
  assert.equal(findPath(closed, "cloud", "room", { directed: true }), null);
  // Not to its own content, as in the open diagram.
  assert.equal(findPath(closed, "room", "nas"), null);
  assert.deepEqual(findPath(closed, "room", "room"), { nodes: ["room"], edges: [] });
});

test("an edge at the group itself comes before those of hidden elements", async () => {
  const data = {
    version: 1,
    nodes: [{ id: "gw" }, { id: "room", group: true }, { id: "web", parent: "room" }],
    edges: [
      { id: "web-gw", from: "web", to: "gw" },
      { id: "uplink", from: "gw", to: "room" },
    ],
  };
  const result = await draw(data, ["room"]);
  const failed = { uplink: "failed" };
  assert.deepEqual(resolve(result, { nodes: ["room", "gw"], states: failed }), {
    nodes: { room: null, gw: null },
    edges: { uplink: { state: "failed", forward: false } },
    missing: [],
  });
  assert.deepEqual(resolve(result, { nodes: ["gw", "room"], states: failed }).edges, {
    uplink: { state: "failed", forward: true },
  });
  // An explicit edge to something inside stands beside it, with the states of its ends.
  const path = { nodes: ["gw", "room"], edges: ["web-gw"], states: { ...failed, web: "failed" } };
  assert.deepEqual(resolve(result, path), {
    nodes: { gw: null, room: "failed" },
    edges: {
      uplink: { state: "failed", forward: true },
      "web-gw": { state: null, forward: true },
    },
    missing: [],
  });
  // Without the edge at the group it is the step, and its ends count as well.
  const alone = await draw({ ...data, edges: data.edges.slice(0, 1) }, ["room"]);
  assert.deepEqual(resolve(alone, path), {
    nodes: { gw: null, room: "failed" },
    edges: { "web-gw": { state: null, forward: false } },
    missing: [],
  });
});

test("of parallel edges the same one counts as in the open diagram", async () => {
  const data = {
    version: 1,
    nodes: [
      { id: "gw" },
      { id: "room", group: true },
      { id: "nas", parent: "room" },
      { id: "web", parent: "room" },
    ],
    edges: [
      { from: "gw", to: "nas", endHead: "arrow" },
      { from: "gw", to: "web" },
      { from: "gw", to: "web", endHead: "arrow" },
    ],
  };
  const [open, closed] = [await draw(data, []), await draw(data, ["room"])];
  assert.deepEqual(findPath(closed, "gw", "web"), findPath(open, "gw", "web"));
  assert.deepEqual(findPath(closed, "gw", "web")?.edges, ["gw->web#1"]);
  const path = { nodes: ["gw", "web"], states: { "gw->web#1": "failed" } };
  assert.deepEqual(resolve(closed, path).edges, {
    "gw->web#1": { state: "failed", forward: true },
  });
});

/** The worse of two states of a path. */
const worse = (a, b) => ["failed", "unknown", "ok"].find((s) => s === a || s === b) ?? null;

/** A map with nested groups, parallel edges, all kinds of heads and edges at groups. */
function randomMap(seed) {
  const { r } = randomDiagram(seed);
  const groups = Array.from({ length: r.int(1, 4) }, (_, i) => ({
    id: `G${i}`,
    group: true,
    ...(i && r.chance(0.4) && { parent: `G${r.int(0, i - 1)}` }),
  }));
  const nodes = Array.from({ length: r.int(3, 9) }, (_, i) => ({
    id: `N${i}`,
    ...(r.chance(0.7) && { parent: r.pick(groups).id }),
  }));
  const all = [...groups, ...nodes];
  const edges = Array.from({ length: r.int(4, 22) }, (_, i) => {
    const [startHead, endHead] = [r.chance(0.3), r.chance(0.6)];
    return {
      id: `e${i}`,
      from: r.pick(r.chance(0.2) ? all : nodes).id,
      to: r.pick(r.chance(0.2) ? all : nodes).id,
      ...(startHead && { startHead: "arrow" }),
      ...(endHead && { endHead: "arrow" }),
    };
  });
  return { r, data: { version: 1, nodes: all, edges }, groups, nodes };
}

test("a collapsed diagram shows the path of the open one", async () => {
  let compared = 0;
  for (let seed = 0; seed < 200; seed++) {
    const { r, data, groups, nodes } = randomMap(seed);
    const wanted = groups.filter(() => r.chance(0.6)).map((g) => g.id);
    const [open, closed] = [await draw(data, []), await draw(data, wanted)];
    const drawn = new Map(
      closed.excalidraw.elements
        .map((el) => el.customData?.excaliplantElement)
        .filter((element) => element?.kind === "edge")
        .map((element) => [element.id, element]),
    );
    const parents = new Map(data.nodes.map((n) => [n.id, n.parent]));
    const isFull = (id) => data.nodes.some((n) => n.parent === id);
    /** What is drawn for a node: the outermost collapsed group around it. */
    const shown = (id) => {
      let at = id;
      for (let up = parents.get(id); up; up = parents.get(up)) if (wanted.includes(up)) at = up;
      return at;
    };
    const isCollapsed = (id) => wanted.includes(id) && isFull(id);
    /** The line that shows an edge, by the documented ID of merged lines. */
    const lineOf = (e) => {
      const [a, b] = [shown(e.from), shown(e.to)];
      if (a === b && (a !== e.from || b !== e.to)) return null;
      if (drawn.has(e.id)) return drawn.get(e.id);
      const ids =
        !e.startHead === !e.endHead
          ? [`${a}${e.endHead ? "<->" : "--"}${b}`, `${b}${e.endHead ? "<->" : "--"}${a}`]
          : [e.startHead ? `${b}->${a}` : `${a}->${b}`];
      const found = ids.map((id) => drawn.get(`${id}#merged`)).find(Boolean);
      assert.ok(found, `seed ${seed}: no line for ${e.id}`);
      return found;
    };
    const byId = new Map(data.edges.map((e) => [e.id, e]));
    /** The result of the open diagram on what the collapsed one draws. */
    const project = (path) => {
      const found = resolve(open, path);
      const out = { nodes: {}, edges: {}, missing: found.missing };
      const mark = (id, state) => (out.nodes[id] = worse(out.nodes[id], state));
      for (const [id, state] of Object.entries(found.nodes)) mark(shown(id), state);
      for (const [id, { state, forward }] of Object.entries(found.edges)) {
        const e = byId.get(id);
        const line = lineOf(e);
        if (!line) {
          mark(shown(e.from), state);
          continue;
        }
        const before = out.edges[line.id];
        out.edges[line.id] = {
          state: worse(before?.state, state),
          forward: before?.forward ?? forward === (line.from === shown(e.from)),
        };
      }
      return out;
    };
    const linked = (a, b) =>
      data.edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
    for (let i = 0; i < 12; i++) {
      const where = `seed ${seed}.${i}`;
      const [from, to] = [r.pick(data.nodes).id, r.pick(data.nodes).id];
      const directed = r.chance(0.3);
      if (from === to || !(isCollapsed(from) || isCollapsed(to)))
        assert.deepEqual(
          findPath(closed, from, to, { directed }),
          findPath(open, from, to, { directed }),
          where,
        );
      const steps = [from];
      while (steps.length < 6) {
        const last = steps.at(-1);
        const next = data.edges.filter((e) => e.from === last || e.to === last);
        const e = next.length && r.chance(0.8) ? r.pick(next) : null;
        steps.push(e ? (e.from === last ? e.to : e.from) : r.pick(nodes).id);
      }
      // A step that only a collapsed group makes possible has no counterpart.
      const special = steps.some(
        (id, k) =>
          k &&
          id !== steps[k - 1] &&
          [id, steps[k - 1]].some(isCollapsed) &&
          !linked(id, steps[k - 1]),
      );
      if (special) continue;
      const states = {};
      for (const { id } of [...data.nodes, ...data.edges])
        if (r.chance(0.4)) states[id] = r.pick(["ok", "failed", "unknown"]);
      const edges = data.edges.filter(() => r.chance(0.15)).map((e) => e.id);
      const path = { nodes: r.chance(0.9) ? steps : [], edges, states };
      assert.deepEqual(resolve(closed, path), project(path), where);
      compared++;
    }
  }
  assert.ok(compared > 1500, String(compared));
});

test("the order of edges in an imported scene is only a hint", () => {
  const element = (excaliplantElement, excaliplantContent) => ({
    id: excaliplantElement.id,
    type: "rectangle",
    customData: { excaliplantElement, excaliplantContent },
  });
  const at = [Number.MAX_SAFE_INTEGER, 0, 0, -1, 1.5, "0", null];
  const scene = {
    type: "excalidraw",
    elements: [
      element({ kind: "group", id: "g" }, { nodes: [["n"]] }),
      element({ kind: "node", id: "a" }),
      element({ kind: "edge", id: "own", from: "a", to: "g" }),
      element(
        { kind: "edge", id: "line", from: "a", to: "g" },
        { edges: at.map((n, i) => [`e${i}`, "a", "n", n]) },
      ),
    ],
  };
  assert.deepEqual(
    indexScene(scene).source.map((e) => e.id),
    ["e1", "e2", "own", "e0"],
  );
});

let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const result = await esbuild.build({
    stdin: {
      contents: ["live", "path", "status"]
        .map((name) => `export * from ${file(`../src/browser/${name}.mjs`)};`)
        .join("\n"),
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

/** A page with a mounted diagram and `shown()`: the statuses a person sees, by ID. */
async function open(t, result) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  t.after(() => assert.deepEqual(errors, []));
  await page.setContent('<body style="margin:0"><main></main></body>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate((scene) => {
    window.diagram = window.kit.mountDiagram(document.querySelector("main"), scene, {
      embedFont: false,
    });
    window.svg = window.diagram.svg;
    window.set = (id, status) => window.kit.setStatus(window.svg, id, status);
    window.reset = (id) => window.kit.resetStatus(window.svg, id);
    window.shown = () => {
      const out = {};
      const symbols =
        '[data-excaliplant-mark="status"][aria-label]:not([display]), [data-excaliplant-live-status]';
      for (const el of window.svg.querySelectorAll(symbols)) {
        const id = el.getAttribute("data-excaliplant-key");
        if (out[id]) throw new Error(`two symbols on ${id}`);
        out[id] = el.getAttribute("aria-label");
      }
      return out;
    };
  }, result.toJSON());
  return page;
}

test("live statuses give the same picture as statuses in the data", inBrowser, async (t) => {
  const texts = [undefined, "disk full", "  two  spaces ", "x".repeat(200), "<b>&amp;"];
  const page = await open(t, await draw(MAP, []));
  const results = [];
  for (let seed = 0; seed < 24; seed++) {
    const { r } = randomDiagram(seed);
    const random = () =>
      Object.fromEntries(
        PLACES.filter(() => r.chance(0.5)).map((id) => {
          const text = r.pick(texts);
          return [id, { state: r.pick(STATUS_STATES), ...(text && { text }) }];
        }),
      );
    const collapsed = ["room", "rack", "office"].filter(() => r.chance(0.6));
    const [before, wanted] = [random(), random()];
    // A group whose status goes away has no status of its own in the data. `null` says that it shows none.
    for (const id of ["room", "rack", "office"]) if (!wanted[id]) delete before[id];
    results.push({
      collapsed,
      wanted,
      before: (await draw(withStatus(before), collapsed)).toJSON(),
      after: (await draw(withStatus(wanted), collapsed)).toJSON(),
      changes: PLACES.filter((id) => before[id] || wanted[id]).map((id) => [
        id,
        wanted[id] ?? null,
      ]),
    });
  }
  for (const { collapsed, wanted, before, after, changes } of results) {
    const found = await page.evaluate(
      ([before, after, changes]) => {
        window.diagram.update(before);
        const start = window.shown();
        const known = changes.map(([id, status]) => window.set(id, status));
        const live = window.shown();
        const taken = changes.map(([id]) => window.reset(id));
        const end = window.shown();
        window.diagram.update(after);
        return { start, live, end, known, taken, data: window.shown() };
      },
      [before, after, changes],
    );
    const where = JSON.stringify({ collapsed, wanted });
    assert.deepEqual(found.live, found.data, where);
    assert.deepEqual(found.end, found.start, where);
    assert.ok(
      [...found.known, ...found.taken].every((value) => value === true),
      where,
    );
  }
});

test("a status set live follows collapsing, expanding and other updates", inBrowser, async (t) => {
  const scenes = {};
  for (const [name, collapsed] of Object.entries({
    open: [],
    rack: ["rack"],
    room: ["room"],
    both: ["rack", "room"],
  }))
    scenes[name] = (await draw(MAP, collapsed)).toJSON();
  scenes.data = (await draw(withStatus({ db: { state: "busy" } }), ["room"])).toJSON();
  scenes.own = (await draw(withStatus({ room: { state: "off" } }), ["room"])).toJSON();
  scenes.gone = (
    await draw({ ...MAP, nodes: MAP.nodes.filter((n) => n.id !== "printer") }, ["room"])
  ).toJSON();
  const page = await open(t, await draw(MAP, []));
  const go = (steps) =>
    page.evaluate(
      ([scenes, steps]) =>
        steps.map(([what, ...args]) => {
          const value =
            what === "show" ? window.diagram.update(scenes[args[0]]) : window[what](...args);
          return [typeof value === "boolean" ? value : null, window.shown()];
        }),
      [scenes, steps],
    );
  const error = { state: "error", text: "disk full" };
  const steps = [
    [["set", "db", error], true, { db: "Status: error. disk full" }],
    [["show", "rack"], null, { rack: "Status: error. Database: disk full" }],
    [["show", "both"], null, { room: "Status: error. Database: disk full" }],
    [["set", "nas", { state: "error" }], true, { room: "Status: error. Database: disk full (+1)" }],
    [["set", "db", { state: "ok" }], true, { room: "Status: error. NAS" }],
    [["set", "nas", null], true, { room: "Status: ok. Database" }],
    [["set", "room", { state: "warning" }], true, { room: "Status: warning" }],
    [["set", "db", error], true, { room: "Status: warning" }],
    [["show", "open"], null, { room: "Status: warning", db: "Status: error. disk full" }],
    [["show", "room"], null, { room: "Status: warning" }],
    [["reset", "room"], true, { room: "Status: error. Database: disk full" }],
    [["set", "room", null], true, {}],
    [["reset", "room"], true, { room: "Status: error. Database: disk full" }],
    [["reset", "db"], true, {}],
    [["reset", "db"], false, {}],
    [["set", "nope", error], false, {}],
    // A status of the scene wins over one that was set before.
    [["set", "db", error], true, { room: "Status: error. Database: disk full" }],
    [["set", "printer", { state: "off" }], true, null],
    [["show", "data"], null, { room: "Status: busy. Database", printer: "Status: off" }],
    [
      ["set", "db", { state: "ok" }],
      true,
      { room: "Status: ok. Database", printer: "Status: off" },
    ],
    [["reset", "db"], true, { room: "Status: busy. Database", printer: "Status: off" }],
    [["set", "web", error], true, null],
    [["show", "own"], null, { room: "Status: off", printer: "Status: off" }],
    [["show", "gone"], null, { room: "Status: error. Web server: disk full" }],
    [["show", "open"], null, { web: "Status: error. disk full" }],
  ];
  const found = await go(steps.map(([step]) => step));
  for (const [i, [step, value, shown]] of steps.entries()) {
    assert.equal(found[i][0], value, `${i}: ${step}`);
    if (shown) assert.deepEqual(found[i][1], shown, `${i}: ${step}`);
  }
});

test("a highlight goes through a group that is collapsed and expanded", inBrowser, async (t) => {
  const [closed, inner] = [await draw(MAP, ["room"]), await draw(MAP, ["rack"])];
  const page = await open(t, await draw(MAP, []));
  const found = await page.evaluate(
    ([closed, inner]) => {
      const path = window.kit.highlightPath(window.svg, {
        nodes: ["gw", "web", "db", "nas", "cloud", "nope"],
        states: { web: "ok", db: "failed", "gw-web": "ok" },
      });
      const look = () => {
        const out = {};
        for (const el of window.svg.querySelectorAll('[data-excaliplant-path="step"]')) {
          const named = el.matches("[data-excaliplant-key]")
            ? el
            : el.querySelector("[data-excaliplant-key]");
          out[named.getAttribute("data-excaliplant-key")] = el.getAttribute(
            "data-excaliplant-path-state",
          );
        }
        return [out, path.missing];
      };
      const all = [look()];
      for (const scene of [inner, closed]) {
        window.diagram.update(scene);
        all.push(look());
      }
      return all;
    },
    [closed.toJSON(), inner.toJSON()],
  );
  const missing = [{ kind: "node", id: "nope" }];
  assert.deepEqual(found[0][0], {
    gw: null,
    web: "ok",
    db: "failed",
    nas: null,
    cloud: null,
    "gw-web": "ok",
    "web-db": null,
    "db-nas": null,
    "nas-cloud": null,
  });
  assert.deepEqual(found[1][0], {
    gw: null,
    rack: "failed",
    nas: null,
    cloud: null,
    "gw-web": "ok",
    "db-nas": null,
    "nas-cloud": null,
  });
  assert.deepEqual(found[2][0], {
    gw: null,
    room: "failed",
    cloud: null,
    "gw->room#merged": "ok",
    "nas-cloud": null,
  });
  for (const [, list] of found) assert.deepEqual(list, missing);
});

test("content that a page wrote into the attribute is data", inBrowser, async (t) => {
  const page = await open(t, await draw(MAP, ["room"]));
  const found = await page.evaluate(() => {
    const el = window.svg.querySelector('[data-excaliplant-key="room"][data-excaliplant-content]');
    const markup = "<img src=x onerror=window.pwned=1>";
    const values = [
      "",
      "{",
      "null",
      "5",
      '{"nodes":5,"edges":[5]}',
      `{"nodes":${"[".repeat(100_000)}${"]".repeat(100_000)}}`,
      `{"nodes":[["__proto__","${markup}","error"],["__proto__"],["room"],["gw",null,"error"]]}`,
    ];
    return values.map((value) => {
      el.setAttribute("data-excaliplant-content", value);
      window.svg.dispatchEvent(new CustomEvent("excaliplant:update"));
      const out = [];
      for (const id of ["__proto__", "constructor", "gw"])
        out.push(window.set(id, { state: "ok", text: markup }));
      window.kit.highlightPath(window.svg, { nodes: ["gw", "__proto__"] });
      const { room } = window.shown();
      for (const id of ["__proto__", "gw"]) window.reset(id);
      return [out, room, document.images.length, window.pwned];
    });
  });
  const nothing = [[false, false, true], null, 0, null];
  assert.deepEqual(JSON.parse(JSON.stringify(found)), [
    ...Array(6).fill(nothing),
    [
      [true, false, true],
      `Status: ok. <img src=x onerror=window.pwned=1>: <img src=x onerror=window.pwned=1>`,
      0,
      null,
    ],
  ]);
});

test("an unknown ID is answered without reading the SVG again", inBrowser, async (t) => {
  for (const liveStatus of [true, false]) {
    const page = await open(t, await draw(MAP, ["room"], { liveStatus }));
    const found = await page.evaluate(async () => {
      let reads = 0;
      const { parse } = JSON;
      JSON.parse = (...args) => (reads++, parse(...args));
      const turn = () => new Promise((resolve) => setTimeout(resolve));
      const counts = [];
      const ask = (id, status = { state: "ok" }) => {
        const answer = window.set(id, status);
        counts.push([answer, reads]);
        reads = 0;
      };
      for (let i = 0; i < 50; i++) ask(`nope${i}`);
      const first = counts.splice(0);
      // What the module draws itself is no news, a change by the page is.
      ask("gw");
      ask("nope");
      await turn();
      ask("nope");
      const own = counts.splice(0);
      const room = window.svg.querySelector(
        '[data-excaliplant-key="room"][data-excaliplant-content]',
      );
      const change = () =>
        room.setAttribute(
          "data-excaliplant-content",
          room.getAttribute("data-excaliplant-content").replace('"nas"', '"new"'),
        );
      change();
      ask("new");
      ask("nas");
      const { parentNode: place, nextSibling: after } = room;
      room.remove();
      await turn();
      ask("web");
      place.insertBefore(room, after);
      ask("web");
      return { first, own, changed: counts };
    });
    const reads = (list) => list.map(([, n]) => n > 0);
    assert.deepEqual(reads(found.first), [true, ...Array(49).fill(false)]);
    assert.ok(found.first.every(([answer]) => !answer));
    assert.deepEqual(reads(found.own), [false, false, false]);
    assert.deepEqual(
      found.changed.map(([answer]) => answer),
      liveStatus ? [true, false, false, true] : [false, false, false, false],
    );
  }
});

test("thousands of hidden elements stay quick", inBrowser, async (t) => {
  const count = 3000;
  const inside = Array.from({ length: count }, (_, i) => ({ id: `n${i}`, parent: "g" }));
  const data = {
    version: 1,
    nodes: [{ id: "a" }, { id: "g", label: "Group", group: true }, ...inside],
    edges: inside.map(({ id }) => ({ from: "a", to: id })),
  };
  const result = await draw(data, ["g"]);
  const page = await open(t, result);
  const found = await page.evaluate((count) => {
    const start = performance.now();
    for (let i = 0; i < count; i++) window.set(`n${i}`, { state: i % 2 ? "error" : "ok" });
    const label = window.shown().g;
    window.kit.highlightPath(window.svg, { nodes: ["a", `n${count - 1}`] });
    return { label, time: performance.now() - start };
  }, count);
  assert.equal(found.label, `Status: error. n1 (+${count / 2 - 1})`);
  assert.ok(found.time < 5000, `${Math.round(found.time)} ms`);
  t.diagnostic(`${Math.round(found.time)} ms`);
});
