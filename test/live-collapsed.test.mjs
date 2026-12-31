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
import { randomDiagram, sourceOf } from "./graph_geometry.mjs";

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
const edge = (id, from, to) => ({ id, from, to });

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
      edges: [edge("web-db", "web", "db"), edge("db-nas", "db", "nas")],
    },
    "gw->room#merged": {
      own: false,
      nodes: [],
      edges: [edge("gw-web", "gw", "web"), edge("gw-nas", "gw", "nas")],
    },
    "nas-cloud": { own: false, nodes: [], edges: [edge("nas-cloud", "nas", "cloud")] },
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
  assert.equal((await svg(collapsed, true)).match(/data-excaliplant-content="/g).length, 3);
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

test("a path has the same length and the same gaps with any groups collapsed", async () => {
  for (let seed = 0; seed < 25; seed++) {
    const diagram = randomDiagram(seed);
    const { r, groups, nodes } = diagram;
    if (!groups.length) continue;
    const source = sourceOf(diagram);
    const open = await render(source);
    const collapsed = groups.filter(() => r.chance(0.6)).map((g) => g.id);
    const closed = await render(source, { collapsed });
    const index = indexScene(closed);
    for (let i = 0; i < 20; i++) {
      const [from, to] = [r.pick(nodes).id, r.pick(nodes).id];
      const [a, b] = [findPath(open, from, to), findPath(closed, from, to)];
      const where = `seed ${seed}, ${from} to ${to}`;
      assert.equal(b?.nodes.length, a?.nodes.length, where);
      const steps = Array.from({ length: 5 }, () => r.pick(nodes).id);
      for (const path of [b ?? {}, { nodes: steps }]) {
        const [x, y] = [resolve(open, path), resolve(closed, path)];
        assert.deepEqual(y.missing, x.missing, where);
        for (const id of Object.keys(y.nodes)) assert.ok(index.vertices.has(id), where);
        for (const id of Object.keys(y.edges))
          assert.ok(
            index.edges.some((e) => e.id === id),
            where,
          );
      }
    }
  }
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
    ...Array(5).fill(nothing),
    [
      [true, false, true],
      `Status: ok. <img src=x onerror=window.pwned=1>: <img src=x onerror=window.pwned=1>`,
      0,
      null,
    ],
  ]);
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
