// Graphs that need more call stack than the JavaScript engine has: a second
// attempt with simpler settings, and an error of the library if that fails too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ELK from "elkjs/lib/elk.bundled.js";
import { ExcaliplantError, render, renderGraph } from "../src/index.mjs";
import { clearLayoutCache, layoutCacheStats, runElk } from "../src/diagrams/graph/elk_runner.mjs";
import { problemsOf } from "./graph_geometry.mjs";

const PLACEMENT = "elk.layered.nodePlacement.strategy";
const CYCLES = "elk.layered.cycleBreaking.strategy";
const SIMPLER = { [PLACEMENT]: "LINEAR_SEGMENTS", [CYCLES]: "GREEDY" };

const SOURCE = `@startuml
package Shop {
  component "Cart" as cart
  component "Orders" as orders
}
component "Payments" as payments
cart --> orders : places
orders --> payments
payments --> cart : confirms
@enduml`;

const overflow = () => new RangeError("Maximum call stack size exceeded");
const internalError = (message) => Object.assign(new Error(message), { name: "InternalError" });

/**
 * Run with an ELK whose attempts can fail. `failures` has an error or null for
 * each attempt; later attempts work.
 * @returns {Promise<Record<string, string>[]>} Layout options of all attempts.
 */
async function withFailures(failures, run) {
  const { layout } = ELK.prototype;
  const attempts = [];
  ELK.prototype.layout = function (graph, ...rest) {
    const error = failures[attempts.length];
    attempts.push({ ...graph.layoutOptions });
    if (!error) return layout.call(this, graph, ...rest);
    // ELK may have changed its input before it failed.
    for (const key of Object.keys(graph)) delete graph[key];
    return Promise.reject(error);
  };
  clearLayoutCache();
  try {
    await run();
  } finally {
    ELK.prototype.layout = layout;
    clearLayoutCache();
  }
  return attempts;
}

const densityWarnings = (result) =>
  result.diagnostics.filter((d) => /too dense for the regular layout/.test(d.message));

for (const [engine, error] of [
  ["V8", overflow()],
  ["JavaScriptCore", new RangeError("Maximum call stack size exceeded.")],
  ["SpiderMonkey", internalError("too much recursion")],
])
  test(`a stack overflow of ${engine} leads to a second attempt and a diagnostic`, async () => {
    let result;
    const attempts = await withFailures([error], async () => (result = await render(SOURCE)));
    assert.equal(attempts.length, 2);
    assert.notEqual(attempts[0][PLACEMENT], SIMPLER[PLACEMENT]);
    assert.deepEqual(attempts[1], { ...attempts[0], ...SIMPLER });
    assert.deepEqual(problemsOf(result.layout), []);
    assert.deepEqual(Object.keys(result.layout.nodes).sort(), ["cart", "orders", "payments"]);
    assert.equal(densityWarnings(result).length, 1);
    assert.match(densityWarnings(result)[0].message, /\(3 nodes, 3 edges\)/);
    assert.equal(densityWarnings(result)[0].severity, "warning");
  });

test("diagrams that fit get no second attempt and no diagnostic", async () => {
  let result;
  const attempts = await withFailures([], async () => (result = await render(SOURCE)));
  assert.equal(attempts.length, 1);
  assert.deepEqual(result.diagnostics, []);
});

test("the simpler layout is cached together with its diagnostic", async () => {
  await withFailures([overflow()], async () => {
    const first = await render(SOURCE);
    const again = await render(SOURCE);
    assert.equal(layoutCacheStats().elkRuns, 2);
    assert.equal(layoutCacheStats().hits, 1);
    assert.deepEqual(again.scene, first.scene);
    assert.deepEqual(again.diagnostics, first.diagnostics);
    assert.equal(densityWarnings(again).length, 1);
  });
  await withFailures([overflow()], async () => {
    const result = await render(SOURCE, { layoutCache: false });
    assert.equal(densityWarnings(result).length, 1);
    assert.equal(layoutCacheStats().entries, 0);
  });
});

test("a second overflow is an error of the library with the size and a hint", async () => {
  const cause = overflow();
  const attempts = await withFailures([overflow(), cause], () =>
    assert.rejects(render(SOURCE), (err) => {
      assert.ok(err instanceof ExcaliplantError);
      assert.equal(err.code, "LAYOUT_TOO_COMPLEX");
      assert.equal(err.cause, cause);
      assert.match(err.message, /too many nodes and connections for the layout engine/);
      assert.match(err.message, /\(3 nodes, 3 edges\)/);
      assert.match(err.message, /Split it into several diagrams/);
      return true;
    }),
  );
  assert.equal(attempts.length, 2);
});

test("other errors of the layout engine are not hidden", async () => {
  for (const error of [
    new RangeError("Invalid array length"),
    new TypeError("Maximum call stack size exceeded"),
    internalError("allocation size overflow"),
    "a string",
  ]) {
    const same = (err) => err === error;
    assert.equal(
      (await withFailures([error], () => assert.rejects(render(SOURCE), same))).length,
      1,
    );
    await withFailures([overflow(), error], () => assert.rejects(render(SOURCE), same));
  }
});

test("wrapping that overflows keeps the regular layout as before", async () => {
  const chain = `@startuml\n${Array.from({ length: 12 }, (_, i) => `[n${i}] --> [n${i + 1}]`).join("\n")}\n@enduml`;
  let plain;
  await withFailures([], async () => (plain = await render(chain, { aspectRatio: 0.01 })));
  let result;
  const attempts = await withFailures([null, overflow()], async () => {
    result = await render(chain, { aspectRatio: 0.01 });
  });
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[1][PLACEMENT], SIMPLER[PLACEMENT]);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.scene, plain.scene);
  // And a simpler layout is not wrapped.
  const simpler = await withFailures([overflow()], () => render(chain, { aspectRatio: 1 }));
  assert.equal(simpler.length, 2);
});

test("with rows, the diagnostic is about the layout that is used", async () => {
  const fan = Array.from(
    { length: 16 },
    (_, i) => `package P${i} {\n[S${i}]\n}\n[Switch] --> [S${i}]`,
  ).join("\n");
  const draw = async (failures) => {
    let result;
    const source = `@startuml\n${fan}\n@enduml`;
    const attempts = await withFailures(failures, async () => (result = await render(source)));
    assert.deepEqual(problemsOf(result.layout), []);
    assert.ok(new Set(Object.values(result.layout.nodes).map((n) => n.y)).size > 2, "rows");
    return { runs: attempts.length, warnings: densityWarnings(result).length };
  };
  const { runs, warnings } = await draw([]);
  assert.ok(runs > 1);
  assert.equal(warnings, 0);
  // Only the layout without rows overflowed, and nobody sees that one.
  assert.equal((await draw([overflow()])).warnings, 0);
  assert.equal((await draw([...Array(runs - 1).fill(null), overflow()])).warnings, 1);
});

test("without a listener runElk() passes the overflow on, also after a cached simpler layout", async () => {
  const graph = () => ({
    id: "root",
    layoutOptions: { "elk.algorithm": "layered" },
    children: [{ id: "a", width: 10, height: 10 }],
    edges: [],
  });
  await withFailures([overflow(), null, overflow()], async () => {
    await runElk(graph(), { onSimplified: () => {} });
    await assert.rejects(runElk(graph()), { name: "RangeError" });
    // The same graph takes its old place in the cache.
    const { entries, bytes } = layoutCacheStats();
    await runElk(graph());
    assert.equal(layoutCacheStats().entries, entries);
    assert.ok(layoutCacheStats().bytes < 2 * bytes);
  });
});

test("stored positions and an earlier layout report the simpler settings once", async () => {
  const data = {
    version: 1,
    nodes: ["a", "b", "c", "d", "e"].map((id) => ({ id })),
    edges: [
      { from: "a", to: "b" },
      { from: "c", to: "d" },
      { from: "d", to: "e" },
    ],
  };
  const known = { version: 1, nodes: data.nodes.slice(0, 2), edges: data.edges.slice(0, 1) };
  await withFailures([overflow()], async () => {
    const moved = await renderGraph(data, { positions: { a: { x: 900, y: 900 } } });
    assert.equal(densityWarnings(moved).length, 1);
    assert.equal(moved.diagnostics.length, 1);
  });
  const { layout } = await renderGraph(known);
  // Only the three new nodes go through ELK.
  await withFailures([overflow()], async () => {
    const more = await renderGraph(data, { previousLayout: layout });
    assert.equal(layoutCacheStats().elkRuns, 2);
    assert.equal(densityWarnings(more).length, 1);
    assert.match(densityWarnings(more)[0].message, /\(5 nodes, 3 edges\)/);
    assert.deepEqual(more.layout.nodes.a, layout.nodes.a);
  });
});

const ROOT = new URL("../", import.meta.url);

test("the command line shows the text of the error", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "excaliplant-dense-"));
  try {
    const preload = path.join(dir, "preload.mjs");
    const elk = JSON.stringify(new URL("node_modules/elkjs/lib/elk.bundled.js", ROOT).href);
    writeFileSync(
      preload,
      `import ELK from ${elk};
ELK.prototype.layout = () => Promise.reject(new RangeError("Maximum call stack size exceeded"));`,
    );
    const input = path.join(dir, "dense.puml");
    writeFileSync(input, SOURCE);
    const cli = fileURLToPath(new URL("bin/excaliplant.mjs", ROOT));
    const run = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(preload).href, cli, input, "-o", path.join(dir, "dense.svg")],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.match(
      run.stderr,
      /^excaliplant: The diagram has too many nodes and connections for the layout engine \(3 nodes, 3 edges\)\. Split it/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dense diagram is drawn even with a small call stack", () => {
  // The real engine. A small stack makes it overflow without the minutes that a
  // diagram for the full stack can take. Whether it does depends on the engine, so
  // the regular layout is right as well.
  const script = `
    import { render } from ${JSON.stringify(new URL("src/index.mjs", ROOT).href)};
    import { problemsOf } from ${JSON.stringify(new URL("test/graph_geometry.mjs", ROOT).href)};
    const nodes = 45;
    const lines = [];
    for (let i = 0; i < nodes; i++) lines.push('component "Service ' + i + '" as s' + i);
    for (let i = 0, n = 7; i < 110; i++) {
      const from = (n = (n * 1103 + 12345) % 65536) % nodes;
      const to = (n = (n * 1103 + 12345) % 65536) % nodes;
      if (from !== to) lines.push("s" + from + " --> s" + to + (i % 2 ? " : label " + i : ""));
    }
    const source = "@startuml\\n" + lines.join("\\n") + "\\n@enduml";
    const result = await render(source, { kind: "component" });
    console.log(JSON.stringify({
      nodes: Object.keys(result.layout.nodes).length,
      problems: problemsOf(result.layout),
      diagnostics: result.diagnostics.map((d) => d.message),
    }));`;
  const out = execFileSync(
    process.execPath,
    ["--stack-size=250", "--input-type=module", "-e", script],
    { encoding: "utf8" },
  );
  const { nodes, problems, diagnostics } = JSON.parse(out);
  assert.equal(nodes, 45);
  assert.deepEqual(problems, []);
  for (const message of diagnostics) assert.match(message, /too dense for the regular layout/);
  assert.ok(diagnostics.length <= 1);
});
