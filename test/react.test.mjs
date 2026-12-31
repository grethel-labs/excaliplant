// The React component: server rendering, types, what it imports, and in a real
// browser its behaviour with React 18 and 19.
//
// React 19 is a development dependency of the package. React 18 has a project of
// its own in test/react18 (npm cannot install both into one): install it with
// `npm ci --prefix test/react18`. Its tests skip without it, and fail without it
// where the browser tests are asked for.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import * as esbuild from "esbuild";
import { sameInput } from "../src/browser/same_input.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const file = (name) => path.join(root, name);
const modules18 = file("test/react18/node_modules");
const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = {
  skip: runBrowser
    ? false
    : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it in a real browser",
};
const has18 = existsSync(path.join(modules18, "react-dom"));
const VERSIONS = [
  { version: 19, modules: file("node_modules"), alias: {} },
  {
    version: 18,
    modules: modules18,
    alias: {
      react: path.join(modules18, "react"),
      "react-dom": path.join(modules18, "react-dom"),
    },
    skip:
      has18 || process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1"
        ? false
        : "React 18 is not installed: npm ci --prefix test/react18",
  },
];

/** A directory inside the repository, so that packages resolve from it. */
function scratch(t, name) {
  mkdirSync(file("test/output"), { recursive: true });
  const dir = mkdtempSync(file(`test/output/${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The complete example of docs/react.md. */
const EXAMPLE = readFileSync(file("docs/react.md"), "utf8")
  .replaceAll("\r\n", "\n")
  .match(/^```jsx\n(import.*?)^```/ms)[1];

test("new but equal plain data is the same input", () => {
  const value = () => ({
    nodes: [{ id: "a", position: { x: 1, y: NaN } }],
    when: new Date(5),
    none: null,
  });
  assert.ok(sameInput(value(), value()));
  assert.ok(sameInput({ a: 1, b: 2 }, { b: 2, a: 1 }), "key order");
  assert.ok(sameInput({ a: 1, b: undefined }, { a: 1 }), "undefined is missing");
  assert.ok(sameInput(Object.assign(Object.create(null), { a: 1 }), { a: 1 }));
  const resolver = () => "";
  assert.ok(sameInput({ include: resolver }, { include: resolver }));
  for (const [a, b] of [
    [{ include: () => "" }, { include: () => "" }],
    [{ a: 1 }, { a: "1" }],
    [{ a: null }, {}],
    [{ a: 1 }, { b: 1 }],
    [
      [1, 2],
      [2, 1],
    ],
    [[], {}],
    [new Date(5), new Date(6)],
    [new Set([1]), new Set([2])],
    [new Map(), new Map()],
    [undefined, {}],
  ]) {
    assert.ok(!sameInput(a, b), `${JSON.stringify(a)} ${JSON.stringify(b)}`);
  }
});

test("only the React entry imports React, and the renderer is a chunk of its own", async () => {
  const entries = ["hooks", "live", "status", "path", "connect", "groups", "drag"];
  const others = await esbuild.build({
    entryPoints: [file("src/index.mjs"), ...entries.map((name) => file(`src/browser/${name}.mjs`))],
    bundle: true,
    platform: "browser",
    format: "esm",
    splitting: true,
    outdir: file("test/output/never-written"),
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const inputs = Object.keys(others.metafile.inputs);
  assert.ok(!inputs.some((name) => /node_modules\/(react|react-dom|scheduler)\//.test(name)));

  const { metafile } = await esbuild.build({
    entryPoints: [file("src/browser/react.mjs")],
    bundle: true,
    platform: "browser",
    format: "esm",
    splitting: true,
    external: ["react"],
    outdir: file("test/output/never-written"),
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const outputs = Object.entries(metafile.outputs);
  const [entry] = outputs.find(([, output]) => output.entryPoint?.endsWith("browser/react.mjs"));
  const loaded = new Set([entry]);
  for (const name of loaded) {
    for (const { kind, path: next, external } of metafile.outputs[name].imports) {
      if (kind === "import-statement" && !external) loaded.add(next);
    }
  }
  const at = [...loaded].flatMap((name) => Object.keys(metafile.outputs[name].inputs));
  assert.ok(at.some((name) => name.endsWith("src/browser/live.mjs")));
  assert.ok(
    !at.some((name) => /src\/(api|index)\.mjs|src\/diagrams\/|elkjs/.test(name)),
    at.join(),
  );
});

for (const { version, alias, modules, skip = false } of VERSIONS) {
  test(`React ${version}: the server renders the empty container`, { skip }, async (t) => {
    const dir = scratch(t, `react${version}-server`);
    const out = path.join(dir, "server.mjs");
    await esbuild.build({
      stdin: {
        contents: `import { createElement, createRef, StrictMode, version } from "react";
          import { renderToString } from "react-dom/server";
          import { Excaliplant } from "@grethel-labs/excaliplant/react";
          if (Excaliplant.displayName !== "Excaliplant") throw new Error("displayName");
          console.error = console.warn = (...args) => { throw new Error(args.join(" ")); };
          const element = createElement(Excaliplant, {
            ref: createRef(), source: "A -> B", id: "map", className: "wide",
            style: { height: 100 }, role: "figure", "aria-label": "Map", "data-x": "1",
            mode: "drag", statuses: {}, onError() {}, onRender() {}, label: "Network",
          });
          process.stdout.write(JSON.stringify({
            version, html: renderToString(createElement(StrictMode, null, element)),
          }));`,
        resolveDir: root,
      },
      bundle: true,
      platform: "node",
      // Loaded when something is rendered, which the server does not do.
      external: ["@resvg/resvg-js"],
      format: "esm",
      banner: {
        js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
      },
      alias,
      outfile: out,
      logLevel: "silent",
    });
    const result = JSON.parse(execFileSync(process.execPath, [out], { encoding: "utf8" }));
    assert.equal(result.version.split(".")[0], String(version));
    assert.equal(
      result.html,
      '<div id="map" class="wide" style="height:100px" role="figure" aria-label="Map" data-x="1"></div>',
    );
  });

  test(`React ${version}: the types work in a strict project`, { skip }, (t) => {
    const dir = scratch(t, `react${version}-types`);
    const pkg = path.join(dir, "node_modules", "@grethel-labs", "excaliplant");
    mkdirSync(pkg, { recursive: true });
    cpSync(file("package.json"), path.join(pkg, "package.json"));
    const tsc = file("node_modules/typescript/bin/tsc");
    execFileSync(
      process.execPath,
      [tsc, "-p", "tsconfig.types.json", "--outDir", path.join(pkg, "types")],
      { cwd: root, stdio: "pipe" },
    );
    for (const name of ["@types/react", "@types/prop-types", "csstype"]) {
      const from = path.join(modules, name);
      if (existsSync(from)) cpSync(from, path.join(dir, "node_modules", name), { recursive: true });
    }
    writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
    writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          jsx: "react-jsx",
          module: "nodenext",
          target: "es2022",
          lib: ["es2022", "dom"],
          // The types of `toPng()` name `Buffer`.
          types: ["node"],
          skipLibCheck: false,
          exactOptionalPropertyTypes: false,
        },
        include: ["main.tsx"],
      }),
    );
    writeFileSync(path.join(dir, "main.tsx"), TYPED);
    try {
      execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { cwd: dir, stdio: "pipe" });
    } catch (error) {
      assert.fail(String(error.stdout));
    }
  });
}

/** Uses every prop, and lists what must not compile. */
const TYPED = `import { useRef } from "react";
import {
  Excaliplant,
  type ExcaliplantProps,
  type ExcaliplantRef,
} from "@grethel-labs/excaliplant/react";

export function Typed({ source }: { source: string }) {
  const map = useRef<ExcaliplantRef>(null);
  const svg: SVGSVGElement | undefined = map.current?.diagram?.svg;
  const element: HTMLDivElement | null | undefined = map.current?.element;
  const props: ExcaliplantProps = { source };
  return (
    <>
      <Excaliplant ref={map} {...props} />
      <Excaliplant
        ref={(value) => void value?.diagram?.svg}
        key="a"
        className="map"
        style={{ height: 1 }}
        aria-label="Map"
        data-test="1"
        onClick={(event) => event.clientX}
        graph={{ version: 1, nodes: [{ id: "a" }] }}
        options={{ theme: "dark", seed: 1 }}
        positions={{ a: { x: 1, y: 2 } }}
        collapsed={["g"]}
        collapsible
        defaultLayout={null}
        statuses={{ a: { state: "ok", text: "Fine" }, b: null }}
        highlight={{ nodes: ["a"], states: { a: "failed" } }}
        highlightOptions={{ flow: true }}
        mode="connect"
        connectOptions={{ canConnect: (from, to) => from !== to, allowSelf: false }}
        dragOptions={{ grid: 10, canMove: (id, kind) => kind === "node" && id !== "" }}
        groupsOptions={{ label: (group) => group.title }}
        mountOptions={{ padding: 4 }}
        label="Map"
        onRender={(result, diagram) => diagram.svg}
        onError={(error: unknown) => error}
        onHook={(detail) => detail.classes.length}
        onMove={(detail, event) => {
          detail.positions[detail.id].x.toFixed();
          event.preventDefault();
        }}
        onConnect={({ from, to }) => from + to}
        onToggleGroup={({ id, collapsed }) => (collapsed ? id : "")}
      />
      <Excaliplant source={source} options={{ block: "one", include: () => null }} />
      <Excaliplant result={null} />
      <Excaliplant graph={null} mode="drag" />
      <Excaliplant source={null} />
      {/* @ts-expect-error one of source, graph and result */}
      <Excaliplant source={source} graph={{ version: 1, nodes: [] }} />
      {/* @ts-expect-error nothing to show */}
      <Excaliplant mode="drag" />
      {/* @ts-expect-error drag and connect cannot both be on */}
      <Excaliplant source={source} mode="both" />
      {/* @ts-expect-error positions are a prop, not an option */}
      <Excaliplant source={source} options={{ positions: {} }} />
      {/* @ts-expect-error a finished result has its positions already */}
      <Excaliplant result={null} positions={{}} />
      {/* @ts-expect-error the component renders its own content */}
      <Excaliplant source={source}>text</Excaliplant>
      {String(svg)}
      {String(element)}
    </>
  );
}
`;

// What follows runs in a browser.

const MAP = {
  version: 1,
  title: "Office",
  direction: "LR",
  nodes: [
    { id: "a", label: "Alpha", hook: "a" },
    { id: "b", label: "Beta", status: "warning" },
    { id: "g", label: "Room", shape: "package" },
    { id: "c", label: "Gamma", parent: "g" },
  ],
  edges: [{ from: "a", to: "b" }],
};
MAP.nodes[1].status = { state: "warning", text: "Low" };

/** Lets a test hold a render and see what it got. */
const GATE = `import * as real from ${JSON.stringify(file("src/index.mjs"))};
  const gate = (window.gate = { hold: false, calls: [] });
  const run = (name) => async (input, options) => {
    const call = { input, options };
    gate.calls.push(call);
    if (gate.hold) await new Promise((release) => (call.release = release));
    return (call.result = await real[name](input, options));
  };
  export const render = run("render");
  export const renderGraph = run("renderGraph");
  export { real };`;

/** Mounts the component and collects what it reports. */
const KIT = `import { createElement, createRef, StrictMode } from "react";
  import { createRoot, hydrateRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { Excaliplant } from "@grethel-labs/excaliplant/react";
  import { NetworkMap } from "example";
  import { real } from "gate";
  export { real };
  export function harness({ strict = true } = {}) {
    const host = document.body.appendChild(document.createElement("div"));
    const reactRoot = createRoot(host);
    const ref = createRef();
    const seen = { renders: [], errors: [], events: [] };
    let props = {};
    const wrap = (element) => (strict ? createElement(StrictMode, null, element) : element);
    const set = (next) => {
      props = { ...props, ...next };
      flushSync(() => reactRoot.render(wrap(createElement(Excaliplant, {
        ref,
        onRender: (result) => seen.renders.push(result),
        onError: (error) => seen.errors.push(error),
        ...props,
      }))));
    };
    return {
      set, ref, seen, host,
      reset(next) { props = {}; set(next); },
      unmount: () => flushSync(() => reactRoot.unmount()),
    };
  }
  export function example() {
    const host = document.body.appendChild(document.createElement("div"));
    createRoot(host).render(createElement(StrictMode, null, createElement(NetworkMap)));
  }
  export function hydrate(html, props) {
    const host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = html;
    const recovered = [];
    const reactRoot = hydrateRoot(
      host,
      createElement(StrictMode, null, createElement(Excaliplant, props)),
      { onRecoverableError: (error) => recovered.push(String(error)) },
    );
    return { host, recovered, unmount: () => reactRoot.unmount() };
  }`;

/** Counts the listeners on the page and on SVG elements. */
const COUNT = `(() => {
  const open = new Map();
  const { addEventListener, removeEventListener } = EventTarget.prototype;
  const key = (type, capture) => type + (capture === true || capture?.capture ? " capture" : "");
  const of = (target) => {
    if (!open.has(target)) open.set(target, new Map());
    return open.get(target);
  };
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    const set = of(this).get(key(type, options)) ?? new Set();
    of(this).set(key(type, options), set.add(listener));
    return addEventListener.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    of(this).get(key(type, options))?.delete(listener);
    return removeEventListener.call(this, type, listener, options);
  };
  window.listeners = (target) =>
    [...of(target)].reduce((sum, [, set]) => sum + set.size, 0);
  window.added = (target, type) => of(target).get(type)?.size ?? 0;
})();`;

async function bundle(alias) {
  const gate = {
    name: "gate",
    setup(build) {
      build.onResolve({ filter: /(^gate$|index\.mjs$)/ }, ({ path: name, importer }) =>
        name === "gate" || /react_diagram\.mjs$/.test(importer)
          ? { path: "gate", namespace: "gate" }
          : null,
      );
      build.onLoad({ filter: /.*/, namespace: "gate" }, () => ({
        contents: GATE,
        resolveDir: root,
        loader: "js",
      }));
      build.onResolve({ filter: /^example$/ }, () => ({ path: "example", namespace: "example" }));
      build.onLoad({ filter: /.*/, namespace: "example" }, () => ({
        contents: EXAMPLE,
        resolveDir: root,
        loader: "jsx",
      }));
    },
  };
  const result = await esbuild.build({
    stdin: { contents: KIT, resolveDir: root },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "kit",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [gate],
    alias,
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0].text;
}

/** The blocks of docs/react.md that show a worker and its component. */
async function workerApp(alias) {
  const blocks = [
    ...readFileSync(file("docs/react.md"), "utf8")
      .replaceAll("\r\n", "\n")
      .matchAll(/^```jsx?\n(.*?)^```/gms),
  ].map(([, code]) => code);
  const worker = blocks.find((code) => code.startsWith("// worker.js"));
  const component = blocks.find((code) => code.startsWith("// WorkerMap.jsx"));
  const options = {
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    alias,
    write: false,
    logLevel: "silent",
  };
  const app = `import { createElement, StrictMode } from "react";
    import { createRoot } from "react-dom/client";
    import { WorkerMap } from "component";
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    window.show = (data) =>
      root.render(createElement(StrictMode, null, createElement(WorkerMap, { data })));`;
  const fromDocs = {
    name: "docs",
    setup(build) {
      build.onResolve({ filter: /^component$/ }, () => ({ path: "c", namespace: "docs" }));
      build.onLoad({ filter: /.*/, namespace: "docs" }, () => ({
        contents: component,
        resolveDir: root,
        loader: "jsx",
      }));
    },
  };
  const [main, thread] = await Promise.all([
    esbuild.build({ ...options, stdin: { contents: app, resolveDir: root }, plugins: [fromDocs] }),
    esbuild.build({ ...options, stdin: { contents: worker, resolveDir: root } }),
  ]);
  return { "app.js": main.outputFiles[0].text, "worker.js": thread.outputFiles[0].text };
}

for (const { version, alias, skip = false } of VERSIONS) {
  describe(`React ${version} in a browser`, { skip: inBrowser.skip || skip }, () => {
    let browser;
    let script;

    before(async () => {
      script = await bundle(alias);
      const { chromium } = await import("playwright-core");
      const args = ["--no-sandbox"];
      browser = process.env.SITE_SMOKE_BROWSER
        ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
        : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    });
    after(() => browser?.close());

    /** A page with the kit. It fails on errors and on warnings of React. */
    /** `before` runs on the page before React is loaded. */
    async function open(t, { before = "" } = {}) {
      const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
      t.after(() => page.close());
      const problems = [];
      page.on("pageerror", (error) => problems.push(String(error)));
      page.on("console", (message) => {
        const known = /Download the React DevTools/.test(message.text());
        if (["error", "warning"].includes(message.type()) && !known) problems.push(message.text());
      });
      t.after(() => assert.deepEqual(problems, []));
      await page.setContent("<body></body>");
      await page.addScriptTag({ content: COUNT + before });
      await page.addScriptTag({ content: script });
      await page.evaluate((map) => {
        window.MAP = map;
        window.copy = () => structuredClone(window.MAP);
        window.until = async (done) => {
          for (let i = 0; i < 1000; i++) {
            if (done()) return;
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          throw new Error(`never: ${done}`);
        };
        /** Time for a render that should not happen. */
        window.idle = () => new Promise((resolve) => setTimeout(resolve, 150));
        window.keys = (svg) => [
          ...new Set(
            [...svg.querySelectorAll('[data-excaliplant-kind="node"]')].map(
              (el) => el.dataset.excaliplantKey,
            ),
          ),
        ];
        window.place = (svg, id) =>
          svg
            .querySelector(`[data-excaliplant-key="${id}"][data-excaliplant-position]`)
            .getAttribute("data-excaliplant-position");
        window.leftovers = () =>
          document.querySelectorAll(
            "svg, [data-excaliplant-drag-status], [data-excaliplant-connect-status]",
          ).length;
      }, MAP);
      return page;
    }

    test("StrictMode gives one SVG, one render and no leftovers", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const outside = () => [window.listeners(window), window.listeners(document)];
        const before = outside();
        const unmounted = map.ref.current;
        map.set({ graph: window.MAP, mode: "drag", collapsible: true, id: "map" });
        const early = map.ref.current.diagram;
        await window.until(() => map.seen.renders.length);
        await window.idle();
        const { svg } = map.ref.current.diagram;
        const state = {
          unmounted,
          early,
          svgs: document.querySelectorAll("svg").length,
          inside: map.ref.current.element.contains(svg) && map.ref.current.element.id,
          renders: map.seen.renders.length,
          calls: window.gate.calls.length,
          errors: map.seen.errors.length,
          role: svg.getAttribute("role"),
          name: svg.getAttribute("aria-label"),
          status: document.querySelectorAll("[data-excaliplant-drag-status]").length,
        };
        map.set({ mode: "connect" });
        map.set({ mode: "drag" });
        map.set({ mode: "connect", highlight: { nodes: ["a"] } });
        const ref = map.ref.current;
        map.unmount();
        return {
          ...state,
          after: ref.diagram,
          left: window.leftovers(),
          onSvg: window.listeners(svg),
          before,
          outside: outside(),
        };
      });
      const { before, outside, ...state } = out;
      assert.deepEqual(state, {
        unmounted: null,
        early: null,
        svgs: 1,
        inside: "map",
        renders: 1,
        calls: 1,
        errors: 0,
        role: "group",
        name: "Office",
        status: 1,
        after: null,
        left: 0,
        // setStatus() keeps one listener on the SVG, which goes with it.
        onSvg: 0,
      });
      assert.deepEqual(outside, before, "listeners on window and document");
    });

    test("PlantUML source, a new source, and a label", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        map.set({ source: "@startuml\ncomponent A\ncomponent B\nA --> B\n@enduml" });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        const first = window.keys(svg);
        const name = svg.getAttribute("aria-label");
        map.set({ source: "@startuml\ncomponent A\ncomponent C\nA --> C\n@enduml", label: "Net" });
        await window.until(() => map.seen.renders.length === 2);
        return {
          first,
          name,
          second: window.keys(svg),
          same: map.ref.current.diagram.svg === svg && svg.isConnected,
          label: svg.getAttribute("aria-label"),
          kind: map.seen.renders[1].kind,
          diagnostics: map.seen.renders[1].diagnostics,
        };
      });
      assert.deepEqual(out, {
        first: ["A", "B"],
        name: "Diagram",
        second: ["A", "C"],
        same: true,
        label: "Net",
        kind: "component",
        diagnostics: [],
      });
    });

    test("one render at a time shows the last state on the shown layout", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const { gate } = window;
        const graph = (...ids) => ({ version: 1, nodes: ids.map((id) => ({ id })) });
        map.set({ graph: graph("a"), defaultLayout: null });
        await window.until(() => map.seen.renders.length === 1);
        gate.hold = true;
        map.set({ graph: graph("a", "b") });
        await window.until(() => gate.calls.length === 2);
        map.set({ graph: graph("a", "b", "c") });
        map.set({ graph: graph("x", "a", "b", "d") });
        await window.idle();
        const inFlight = gate.calls.length;
        gate.calls[1].release();
        await window.until(() => gate.calls.length === 3);
        const { svg } = map.ref.current.diagram;
        const between = window.keys(svg);
        const places = [window.place(svg, "a"), window.place(svg, "b")];
        gate.calls[2].release();
        await window.until(() => map.seen.renders.length === 3);
        return {
          inFlight,
          calls: gate.calls.length,
          between,
          last: window.keys(svg).sort(),
          layouts: [
            gate.calls[1].options.previousLayout === gate.calls[0].result.layout,
            gate.calls[2].options.previousLayout === gate.calls[1].result.layout,
          ],
          kept: [window.place(svg, "a"), window.place(svg, "b")].join() === places.join(),
          svgs: document.querySelectorAll("svg").length,
        };
      });
      assert.deepEqual(out, {
        inFlight: 2,
        calls: 3,
        between: ["a", "b"],
        last: ["a", "b", "d", "x"],
        layouts: [true, true],
        kept: true,
        svgs: 1,
      });
    });

    test("unmounting during a render leaves nothing behind", async (t) => {
      const page = await open(t);
      for (const shown of [false, true]) {
        const out = await page.evaluate(async (shown) => {
          const map = window.kit.harness();
          const { gate } = window;
          gate.hold = false;
          gate.calls.length = 0;
          const outside = [window.listeners(window), window.listeners(document)];
          map.set({ graph: window.copy(), mode: "drag" });
          if (shown) await window.until(() => map.seen.renders.length === 1);
          gate.hold = true;
          if (shown) map.set({ positions: { a: { x: 1, y: 1 } } });
          await window.until(() => gate.calls.at(-1)?.release);
          const { release } = gate.calls.at(-1);
          const call = gate.calls.at(-1);
          map.unmount();
          release();
          await window.until(() => call.result);
          await window.idle();
          return {
            left: window.leftovers(),
            renders: map.seen.renders.length,
            errors: map.seen.errors.length,
            same: [window.listeners(window), window.listeners(document)].join() === outside.join(),
          };
        }, shown);
        assert.deepEqual(out, { left: 0, renders: shown ? 1 : 0, errors: 0, same: true });
      }
    });

    test("new callbacks and equal props do not render again", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const props = () => ({
          graph: window.copy(),
          options: { theme: "base" },
          positions: { a: { x: 0, y: 0 } },
          collapsed: [],
          statuses: { a: { state: "ok" } },
          highlight: { nodes: ["a", "b"] },
          highlightOptions: { dim: 0.5 },
          connectOptions: { canConnect: () => true },
          mode: "connect",
          collapsible: true,
          onRender: () => map.seen.renders.push("new callback"),
          onHook: () => {},
          onMove: () => {},
          onError: (error) => map.seen.errors.push(error),
        });
        map.set(props());
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        const listening = window.listeners(svg);
        let paths = 0;
        svg.addEventListener("excaliplant:path", () => paths++);
        for (let i = 0; i < 3; i++) map.set(props());
        await window.idle();
        const equal = [window.gate.calls.length, map.seen.renders.length, paths];
        const bound = window.listeners(svg) - listening;
        const counts = [];
        for (const change of [
          { positions: { a: { x: 40, y: 0 } } },
          { collapsed: ["g"] },
          { options: { theme: "dark" } },
          { graph: { ...window.copy(), title: "Other" } },
        ]) {
          map.set(change);
          await window.until(() => map.seen.renders.length === 2 + counts.length);
          counts.push(window.gate.calls.length);
        }
        map.set({ mode: null, label: "x", statuses: {}, highlight: null });
        await window.idle();
        return { equal, bound, counts, calls: window.gate.calls.length, errors: map.seen.errors };
      });
      assert.deepEqual(out, {
        equal: [1, 1, 0],
        // Only the listener of this test.
        bound: 1,
        counts: [2, 3, 4, 5],
        calls: 5,
        errors: [],
      });
    });

    test("statuses and the path change without a render", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        map.set({ graph: window.MAP, statuses: {} });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        const status = (id) => {
          const live = svg.querySelector(
            `[data-excaliplant-live-status][data-excaliplant-key="${id}"]`,
          );
          if (live) return `live ${live.getAttribute("data-excaliplant-live-status")}`;
          const own = svg.querySelector(
            `[data-excaliplant-mark="status"][data-excaliplant-key="${id}"]:not([display])`,
          );
          return own ? "scene" : "none";
        };
        const both = () => [status("a"), status("b")];
        const states = [both()];
        map.set({ statuses: { a: { state: "error" }, b: { state: "ok" }, nobody: null } });
        states.push(both());
        map.set({ statuses: { a: { state: "busy" }, b: null } });
        states.push(both());
        const calls = window.gate.calls.length;
        // A render keeps them, also the one of a node with a status of its own.
        map.set({ positions: { a: { x: 0, y: 200 } } });
        await window.until(() => map.seen.renders.length === 2);
        states.push(both());
        map.set({ statuses: { a: { state: "busy" } } });
        states.push(both());
        map.set({ statuses: {} });
        states.push(both());

        const dimmed = () => svg.querySelectorAll('[data-excaliplant-path="dim"]').length;
        const stepped = () =>
          [
            ...new Set(
              [...svg.querySelectorAll('[data-excaliplant-path="step"]')].map(
                (el) =>
                  (
                    el.closest("[data-excaliplant-key]") ??
                    el.querySelector("[data-excaliplant-key]")
                  ).dataset.excaliplantKey,
              ),
            ),
          ].sort();
        const paths = [];
        map.set({ highlight: { nodes: ["a", "b"] } });
        paths.push([dimmed() > 0, stepped()]);
        map.set({ highlight: { nodes: ["c"] } });
        paths.push([dimmed() > 0, stepped()]);
        map.set({ highlight: { nodes: "wrong" } });
        paths.push([dimmed() > 0, stepped(), map.seen.errors.map((e) => e.name)]);
        map.set({ positions: { a: { x: 0, y: 300 } } });
        await window.until(() => map.seen.renders.length === 3);
        paths.push([dimmed() > 0, stepped()]);
        map.set({ highlight: null });
        paths.push([dimmed(), stepped()]);
        map.set({ statuses: { a: { state: "nonsense" }, b: { state: "off" } } });
        return {
          states,
          calls,
          paths,
          last: both(),
          errors: map.seen.errors.map((e) => e.name),
          total: window.gate.calls.length,
        };
      });
      assert.deepEqual(out, {
        states: [
          ["none", "scene"],
          ["live error", "live ok"],
          ["live busy", "none"],
          ["live busy", "none"],
          ["live busy", "scene"],
          ["none", "scene"],
        ],
        calls: 1,
        paths: [
          [true, ["a", "a->b#1", "b"]],
          [true, ["c"]],
          [true, ["c"], ["TypeError"]],
          [true, ["c"]],
          [0, []],
        ],
        last: ["none", "live off"],
        // The wrong highlight is reported again after the render.
        errors: ["TypeError", "TypeError", "TypeError"],
        total: 3,
      });
    });

    test("statuses that appear later render once more", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        map.set({ graph: window.MAP });
        await window.until(() => map.seen.renders.length === 1);
        map.set({ statuses: { a: { state: "ok" } } });
        await window.until(() => map.seen.renders.length === 2);
        await window.idle();
        const { svg } = map.ref.current.diagram;
        return {
          calls: window.gate.calls.length,
          shown: svg.querySelectorAll('[data-excaliplant-live-status="ok"]').length,
        };
      });
      assert.deepEqual(out, { calls: 2, shown: 1 });
    });

    test("moving: the event, refusing, canMove and focus", async (t) => {
      const page = await open(t);
      await page.evaluate(async () => {
        const map = (window.map = window.kit.harness());
        window.refuse = false;
        window.stored = {};
        const props = () => ({
          graph: window.MAP,
          mode: "drag",
          positions: window.stored,
          dragOptions: { canMove: (id) => id !== "b" },
          onMove: (detail, event) => {
            map.seen.events.push([detail.id, event.type]);
            if (window.refuse) return event.preventDefault();
            window.stored = { ...window.stored, ...detail.positions };
            map.set(props());
          },
        });
        map.set(props());
        await window.until(() => map.seen.renders.length === 1);
        window.svg = map.ref.current.diagram.svg;
        window.control = (id) =>
          window.svg.querySelector(`[data-excaliplant-key="${id}"][tabindex]`);
        window.control("a").focus();
        window.bound = window.added(window.svg, "keydown");
      });
      const before = await page.evaluate(() => window.place(window.svg, "a"));
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.until(() => window.map.seen.renders.length === 2));
      const moved = await page.evaluate(() => ({
        place: window.place(window.svg, "a"),
        focus: document.activeElement === window.control("a"),
        bound: window.added(window.svg, "keydown") - window.bound,
        // canMove() refuses it, so it has no tab stop of the drag.
        refused: window.control("b"),
      }));
      assert.notEqual(moved.place, before);
      assert.deepEqual(
        { ...moved, place: null },
        { place: null, focus: true, bound: 0, refused: null },
      );

      await page.evaluate(() => (window.refuse = true));
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const refused = await page.evaluate(async () => {
        await window.idle();
        return {
          place: window.place(window.svg, "a"),
          said: document.querySelector("[data-excaliplant-drag-status]").textContent,
          events: window.map.seen.events,
          calls: window.gate.calls.length,
        };
      });
      assert.equal(refused.place, moved.place);
      assert.match(refused.said, /cannot be moved there/);
      assert.deepEqual(refused.events, [
        ["a", "excaliplant:move"],
        ["a", "excaliplant:move"],
      ]);
      assert.equal(refused.calls, 2);

      // A new grid binds again, and focus stays.
      const rebound = await page.evaluate(async () => {
        window.map.set({ dragOptions: { grid: 50 } });
        await window.idle();
        return {
          focus: document.activeElement === window.control("a"),
          status: document.querySelectorAll("[data-excaliplant-drag-status]").length,
          text: document.querySelector("[data-excaliplant-drag-status]")?.textContent,
          bound: window.added(window.svg, "keydown") - window.bound,
          errors: window.map.seen.errors.length,
        };
      });
      // The status element of the old binding is gone. The new one has said nothing.
      assert.deepEqual(rebound, { focus: true, status: 1, text: "", bound: 0, errors: 0 });
      const wrong = await page.evaluate(async () => {
        window.map.set({ dragOptions: { grid: -1 } });
        window.map.set({ dragOptions: { grid: -1 } });
        return window.map.seen.errors.map((e) => e.name);
      });
      assert.deepEqual(wrong, ["TypeError"]);
    });

    test("connecting, groups and hooks report through their props", async (t) => {
      const page = await open(t);
      await page.evaluate(async () => {
        const map = (window.map = window.kit.harness());
        map.set({
          graph: window.MAP,
          collapsible: true,
          collapsed: [],
          groupsOptions: { label: (group) => `Group ${group.title}` },
          onHook: (detail) => map.seen.events.push(["hook", detail.id, detail.type]),
          onToggleGroup: (detail) => map.seen.events.push(["toggle", detail]),
          onConnect: (detail, event) => {
            map.seen.events.push(["connect", detail]);
            if (window.refuse) event.preventDefault();
          },
        });
        await window.until(() => map.seen.renders.length === 1);
        window.svg = map.ref.current.diagram.svg;
        window.control = (id) =>
          window.svg.querySelector(`[data-excaliplant-key="${id}"][tabindex]`);
        window.svg.querySelector('[data-excaliplant-mark="toggle"][tabindex]').focus();
      });
      const name = await page.evaluate(() => document.activeElement.getAttribute("aria-label"));
      assert.equal(name, "Group Room");
      await page.keyboard.press("Enter");
      const collapsed = await page.evaluate(async () => {
        window.map.set({ collapsed: ["g"] });
        await window.until(() => window.map.seen.renders.length === 2);
        return {
          nodes: window.keys(window.svg).sort(),
          focus: document.activeElement.getAttribute("aria-expanded"),
        };
      });
      assert.deepEqual(collapsed, { nodes: ["a", "b"], focus: "false" });

      // The label lies on the shape and belongs to the same hook.
      const hooked = page.locator('[data-excaliplant-key="a"][data-excaliplant-hook]').first();
      await hooked.click({ force: true });
      await page.evaluate(() => window.map.set({ mode: "connect" }));
      await page.evaluate(() => window.control("b").focus());
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.control("a").focus());
      await page.keyboard.press("Enter");
      await page.evaluate(() => (window.refuse = true));
      await page.evaluate(() => window.control("b").focus());
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.control("a").focus());
      await page.keyboard.press("Enter");
      const out = await page.evaluate(() => ({
        events: window.map.seen.events.filter(
          ([kind, , type]) => kind !== "hook" || type === "click",
        ),
        said: document.querySelector("[data-excaliplant-connect-status]").textContent,
      }));
      assert.deepEqual(out.events, [
        ["toggle", { id: "g", collapsed: true }],
        ["hook", "a", "click"],
        ["connect", { from: "b", to: "a" }],
        ["connect", { from: "b", to: "a" }],
      ]);
      assert.match(out.said, /cannot be connected/);
      const left = await page.evaluate(() => {
        window.map.set({ mode: null, collapsible: false });
        return [
          document.querySelectorAll("[data-excaliplant-connect-status]").length,
          document.querySelectorAll("[data-excaliplant-connect-layer]").length,
          window.svg.querySelectorAll("[aria-expanded]").length,
        ];
      });
      assert.deepEqual(left, [0, 0, 0]);
    });

    test("errors keep the last diagram, and the next good input recovers", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const bad = () => ({ version: 1, nodes: [{ id: "a" }], edges: [{ from: "a", to: "no" }] });
        // An error before the first diagram.
        map.set({ graph: bad() });
        await window.until(() => map.seen.errors.length === 1);
        const empty = map.host.querySelectorAll("svg").length;
        map.set({ graph: window.MAP });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        const markup = svg.outerHTML;
        map.set({ graph: bad() });
        await window.until(() => map.seen.errors.length === 2);
        map.set({ graph: bad() });
        await window.idle();
        const kept = svg.isConnected && svg.outerHTML === markup;
        const calls = window.gate.calls.length;
        map.set({ source: "A -> B" });
        await window.until(() => map.seen.errors.length === 3);
        map.set({ graph: undefined, source: undefined, result: { elements: 5 } });
        await window.until(() => map.seen.errors.length === 4);
        map.set({ result: undefined, graph: { version: 1, nodes: [{ id: "z" }] } });
        await window.until(() => map.seen.renders.length === 2);
        return {
          empty,
          kept,
          calls,
          errors: map.seen.errors.map((e) => e.name),
          keys: window.keys(svg),
          shownLayout:
            window.gate.calls.at(-1).options.previousLayout === window.gate.calls[1].result.layout,
        };
      });
      assert.deepEqual(out, {
        empty: 0,
        kept: true,
        calls: 3,
        errors: ["GraphDataError", "GraphDataError", "TypeError", "TypeError"],
        keys: ["z"],
        shownLayout: true,
      });
    });

    test("without onError, and from a callback, errors reach reportError()", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const reported = [];
        window.reportError = (error) => reported.push(error.message);
        const map = window.kit.harness();
        map.set({ graph: { version: 2 }, onError: undefined });
        await window.until(() => reported.length === 1);
        map.set({
          graph: window.MAP,
          onRender: () => {
            throw new Error("from onRender");
          },
          onError: () => {
            throw new Error("from onError");
          },
        });
        await window.until(() => reported.length === 2);
        map.set({ graph: { version: 3 } });
        await window.until(() => reported.length === 3);
        map.set({ graph: { ...window.copy(), title: "Again" } });
        await window.until(() => reported.length === 4);
        return { reported, svgs: document.querySelectorAll("svg").length };
      });
      assert.match(out.reported[0], /version/);
      assert.equal(out.reported[1], "from onRender");
      assert.equal(out.reported[2], "from onError");
      assert.equal(out.reported[3], "from onRender");
      assert.equal(out.svgs, 1);
    });

    test("a finished result is shown without rendering", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const { renderGraph } = window.kit.real;
        const first = await renderGraph(window.MAP);
        const second = await renderGraph({ version: 1, nodes: [{ id: "z" }] });
        map.set({ result: null });
        await window.idle();
        const empty = document.querySelectorAll("svg").length;
        map.set({ result: first.excalidraw, mode: "drag" });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        let updates = 0;
        svg.addEventListener("excaliplant:update", () => updates++);
        map.set({ result: { excalidraw: first.excalidraw } });
        map.set({ result: null });
        await window.idle();
        const unchanged = [updates, map.seen.renders.length, window.keys(svg).length];
        map.set({ result: second });
        await window.until(() => map.seen.renders.length === 2);
        return {
          empty,
          unchanged,
          keys: window.keys(svg),
          given: map.seen.renders[1] === second,
          calls: window.gate.calls.length,
        };
      });
      assert.deepEqual(out, {
        empty: 0,
        unchanged: [0, 1, 3],
        keys: ["z"],
        given: true,
        calls: 0,
      });
    });

    test("hydration matches the server, then the diagram appears", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const html = '<div id="map" class="wide"></div>';
        const map = window.kit.hydrate(html, { id: "map", className: "wide", source: "A -> B" });
        await window.until(() => map.host.querySelector("svg"));
        await window.idle();
        const svgs = map.host.querySelectorAll("svg").length;
        map.unmount();
        return { svgs, recovered: map.recovered, left: window.leftovers() };
      });
      assert.deepEqual(out, { svgs: 1, recovered: [], left: 0 });
    });

    test("changes of the mode keep the focus, also on a node without a hook", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        map.set({ graph: window.MAP, mode: "drag" });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        const node = svg.querySelector('[data-excaliplant-key="b"][tabindex]');
        node.focus();
        const focused = [];
        for (const change of [
          { dragOptions: { grid: 20 } },
          { dragOptions: { grid: 20, hold: 100 } },
          { mode: "connect" },
          { mode: null },
          { mode: "drag" },
          { mode: null },
        ]) {
          map.set(change);
          await window.idle();
          focused.push(document.activeElement === node);
        }
        const kept = node.getAttribute("tabindex");
        node.blur();
        return {
          focused,
          kept,
          gone: ["tabindex", "role", "aria-label"].filter((name) => node.hasAttribute(name)),
        };
      });
      assert.deepEqual(out, { focused: Array(6).fill(true), kept: "0", gone: [] });
    });

    test("a new function in options does not render, and the next render calls it", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const source = (name) => `@startuml\n!include ${name}\n@enduml`;
        const props = (part) => ({
          source: source("a"),
          options: { include: () => `component ${part}` },
          // A host that sets state after every render.
          onRender: (result) => {
            map.seen.renders.push(result);
            if (map.seen.renders.length < 30) map.set(props(part));
          },
        });
        map.set(props("One"));
        await window.until(() => map.seen.renders.length >= 1);
        await window.idle();
        const once = [window.gate.calls.length, map.seen.renders.length];
        const { svg } = map.ref.current.diagram;
        const first = window.keys(svg);
        map.set({ options: { include: () => "component Two" } });
        await window.idle();
        const same = window.gate.calls.length;
        map.set({ source: source("b"), onRender: (result) => map.seen.renders.push(result) });
        await window.until(() => map.seen.renders.length === 2);
        return { once, first, same, second: window.keys(svg), errors: map.seen.errors.length };
      });
      assert.deepEqual(out, {
        once: [1, 1],
        first: ["One"],
        same: 1,
        second: ["Two"],
        errors: 0,
      });
    });

    test("renders for input that cannot be compared are reported once", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const warnings = [];
        console.warn = (text) => warnings.push(text);
        const map = window.kit.harness();
        let renders = 0;
        let count = 1;
        // A new instance each time, and state set after every render.
        const props = () => ({
          graph: { version: 1, nodes: [{ id: "a" }] },
          options: { own: new Set() },
          onRender: () => {
            if (++renders < count) map.set(props());
          },
        });
        // Input that really changes is no reason to warn, however often.
        count = 15;
        const changing = () => ({
          ...props(),
          graph: { version: 1, title: String(renders), nodes: [{ id: "a" }] },
          onRender: () => {
            if (++renders < count) map.set(changing());
          },
        });
        map.set(changing());
        await window.until(() => renders === 15);
        const changed = warnings.length;
        renders = 0;
        count = 30;
        map.set(props());
        await window.until(() => renders === 30);
        return { changed, warnings };
      });
      assert.equal(out.changed, 0);
      assert.equal(out.warnings.length, 1);
      assert.match(out.warnings[0], /10 times in a row/);
    });

    test("a wrong prop is reported after onRender, so that its message stays", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        let message = null;
        const order = [];
        const handlers = {
          onRender: () => {
            order.push("render");
            message = null;
          },
          onError: (error) => {
            order.push("error");
            message = error.message;
          },
        };
        const messages = [];
        map.set({ ...handlers, graph: window.MAP, highlight: { nodes: "wrong" } });
        await window.until(() => order.includes("render"));
        await window.idle();
        messages.push(message);
        map.set({ positions: { a: { x: 0, y: 100 } } });
        await window.until(() => order.filter((what) => what === "render").length === 2);
        messages.push(message);
        map.set({ highlight: null, mode: "both", positions: { a: { x: 0, y: 200 } } });
        await window.until(() => order.filter((what) => what === "render").length === 3);
        messages.push(message);
        order.length = 0;
        map.set({ mode: null, positions: {} });
        await window.until(() => order.includes("render"));
        await window.idle();
        messages.push(message);
        return { messages, order };
      });
      assert.match(out.messages[0], /nodes/);
      assert.match(out.messages[1], /nodes/);
      assert.match(out.messages[2], /mode/);
      assert.equal(out.messages[3], null);
      assert.deepEqual(out.order, ["render"]);
    });

    test("onError may change the props or unmount at once", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const errors = [];
        map.set({
          graph: window.MAP,
          statuses: { a: { state: "wrong" }, b: { state: "ok" } },
          onError: (error) => {
            errors.push(error.name);
            map.set({ statuses: {} });
          },
        });
        await window.until(() => errors.length);
        await window.idle();
        const { svg } = map.ref.current.diagram;
        const live = svg.querySelectorAll("[data-excaliplant-live-status]").length;

        const other = window.kit.harness();
        const order = [];
        other.set({
          graph: window.MAP,
          highlight: { nodes: "wrong" },
          onRender: () => order.push("render"),
          onError: () => {
            order.push("error");
            other.unmount();
          },
        });
        await window.until(() => order.includes("error"));
        await window.idle();
        return { live, errors, order, left: other.host.childNodes.length };
      });
      assert.deepEqual(out, {
        live: 0,
        errors: ["TypeError"],
        order: ["render", "error"],
        left: 0,
      });
    });

    test("input that throws when it is read goes to onError", async (t) => {
      // The development build of React 19 reads changed props itself to time them.
      const page = await open(t, { before: "console.timeStamp = undefined;" });
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const boom = (what) => ({
          enumerable: true,
          get() {
            throw new Error(what);
          },
        });
        const hostile = (what, key, rest = {}) => Object.defineProperty(rest, key, boom(what));
        const trap = () =>
          new Proxy(
            {},
            {
              getPrototypeOf() {
                throw new Error("proxy");
              },
            },
          );
        map.set({ graph: window.MAP });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        const messages = () => map.seen.errors.map((error) => error.message);
        for (const change of [
          { graph: hostile("graph", "nodes", { version: 1 }) },
          { graph: trap() },
          { graph: window.MAP, options: hostile("options", "theme") },
          { options: {}, statuses: hostile("statuses", "a") },
          { statuses: {}, highlight: hostile("highlight", "nodes") },
          { highlight: null, mode: "drag", dragOptions: hostile("grid", "grid") },
          { dragOptions: {}, mountOptions: trap() },
        ]) {
          map.set(change);
          await window.idle();
        }
        const found = [...new Set(messages())];
        const alive = svg.isConnected && map.host.querySelector("svg") === svg;
        const before = map.seen.renders.length;
        map.set({ mountOptions: {}, graph: { version: 1, nodes: [{ id: "z" }] } });
        await window.until(() => map.seen.renders.length > before);
        return { found, alive, keys: window.keys(svg) };
      });
      assert.deepEqual(out, {
        found: ["graph", "proxy", "options", "statuses", "highlight", "grid"],
        alive: true,
        keys: ["z"],
      });
    });

    test("props of the wrong type go to onError", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        map.set({ graph: window.MAP, statuses: {} });
        await window.until(() => map.seen.renders.length === 1);
        const found = [];
        for (const change of [
          { mode: "drag", dragOptions: { canMove: 5 } },
          { dragOptions: {}, statuses: new Map([["a", { state: "ok" }]]) },
          { statuses: {} },
          { statuses: [{ state: "ok" }] },
          { statuses: {}, mode: "connect", connectOptions: { canConnect: 5 } },
          { connectOptions: {}, groupsOptions: { label: 5 } },
        ]) {
          const before = map.seen.errors.length;
          map.set(change);
          map.set(change);
          await window.idle();
          found.push(map.seen.errors.slice(before).map((error) => error.message));
        }
        return found;
      });
      assert.deepEqual(out, [
        ["dragOptions.canMove is a function"],
        ["statuses is an object with statuses by ID"],
        [],
        ["statuses is an object with statuses by ID"],
        ["connectOptions.canConnect is a function"],
        ["groupsOptions.label is a function"],
      ]);
    });

    test("a wrong input is reported once", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness({ strict: false });
        const graph = () => ({ version: 1, nodes: [{ id: "a" }] });
        for (let i = 0; i < 4; i++) map.set({ source: "A -> B", graph: graph() });
        await window.idle();
        return { errors: map.seen.errors.length, calls: window.gate.calls.length };
      });
      assert.deepEqual(out, { errors: 1, calls: 0 });
    });

    test("null keeps the diagram and drops the render under way", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const map = window.kit.harness();
        const { gate } = window;
        const graph = (id) => ({ version: 1, nodes: [{ id }] });
        map.set({ graph: null });
        await window.idle();
        const empty = [gate.calls.length, document.querySelectorAll("svg").length];
        map.set({ graph: graph("a") });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        map.set({ graph: null });
        map.set({ graph: graph("a") });
        await window.idle();
        const back = gate.calls.length;
        gate.hold = true;
        map.set({ graph: graph("b") });
        await window.until(() => gate.calls.at(-1)?.release);
        map.set({ graph: null });
        gate.calls.at(-1).release();
        await window.idle();
        const dropped = [window.keys(svg), map.seen.renders.length];
        gate.hold = false;
        map.set({ graph: graph("b") });
        await window.until(() => map.seen.renders.length === 2);
        return { empty, back, dropped, last: window.keys(svg), errors: map.seen.errors.length };
      });
      assert.deepEqual(out, {
        empty: [0, 0],
        back: 1,
        dropped: [["a"], 1],
        last: ["b"],
        errors: 0,
      });
    });

    test("a change of the mode right after a drop waits for its render", async (t) => {
      const page = await open(t);
      await page.evaluate(async () => {
        const map = (window.map = window.kit.harness());
        let positions = {};
        map.set({
          graph: window.MAP,
          mode: "drag",
          dragOptions: { hold: 60000 },
          onMove: (detail) => {
            positions = { ...positions, ...detail.positions };
            window.gate.hold = true;
            map.set({ positions });
          },
        });
        await window.until(() => map.seen.renders.length === 1);
        window.svg = map.ref.current.diagram.svg;
        window.control = (id) =>
          window.svg.querySelector(`[data-excaliplant-key="${id}"][tabindex]`);
        window.control("b").focus();
        window.state = () => [
          window.svg.querySelectorAll("[data-excaliplant-drag-layer]").length > 0,
          document.querySelectorAll("[data-excaliplant-drag-status]").length,
          document.querySelectorAll("[data-excaliplant-connect-status]").length,
        ];
      });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const out = await page.evaluate(async () => {
        const { map, gate } = window;
        await window.until(() => gate.calls.at(-1)?.release);
        const dropped = window.state();
        map.set({ dragOptions: { hold: 60000, grid: 50 } });
        const grid = window.state();
        map.set({ mode: "connect" });
        const mode = window.state();
        gate.calls.at(-1).release();
        await window.until(() => map.seen.renders.length === 2);
        return { dropped, grid, mode, drawn: window.state(), errors: map.seen.errors.length };
      });
      assert.deepEqual(out, {
        dropped: [true, 1, 0],
        grid: [true, 1, 0],
        mode: [true, 1, 0],
        drawn: [false, 0, 1],
        errors: 0,
      });

      // A host that does not render: the change waits as long as the element does.
      await page.evaluate(() => {
        window.gate.hold = false;
        window.map.set({ mode: "drag", dragOptions: { hold: 300 }, onMove: () => {} });
        window.control("b").focus();
      });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const late = await page.evaluate(async () => {
        window.map.set({ mode: "connect" });
        const waiting = window.state();
        await window.until(() => window.state()[2] === 1);
        return { waiting, bound: window.state() };
      });
      assert.deepEqual(late, { waiting: [true, 1, 0], bound: [false, 0, 1] });
    });

    test("defaultLayout is the layout of the first render only", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const stored = (await window.kit.real.renderGraph(window.MAP)).layout;
        const map = window.kit.harness();
        map.set({ graph: window.MAP, defaultLayout: stored });
        await window.until(() => map.seen.renders.length === 1);
        map.set({ graph: { ...window.copy(), title: "Next" } });
        await window.until(() => map.seen.renders.length === 2);
        const [first, second] = window.gate.calls;
        return [
          first.options.previousLayout === stored,
          second.options.previousLayout === first.result.layout,
        ];
      });
      assert.deepEqual(out, [true, true]);
    });

    test("mountOptions draw the SVG, and others try again after an error", async (t) => {
      const page = await open(t);
      const out = await page.evaluate(async () => {
        const background = (map) => map.host.querySelector("svg > rect")?.getAttribute("fill");
        const red = window.kit.harness();
        red.set({ graph: window.MAP, mountOptions: { background: "#ff0000" } });
        await window.until(() => red.seen.renders.length === 1);

        const none = window.kit.harness();
        none.set({ graph: window.MAP, mountOptions: null });
        await window.until(() => none.seen.renders.length + none.seen.errors.length === 1);

        const map = window.kit.harness();
        map.set({ graph: window.MAP, mountOptions: { fontUrl: "javascript:void 0" } });
        await window.until(() => map.seen.errors.length === 1);
        const failed = map.host.querySelectorAll("svg").length;
        map.set({ mountOptions: { background: "#00ff00" } });
        await window.until(() => map.seen.renders.length === 1);
        return {
          red: background(red),
          none: none.seen.errors.length,
          failed,
          code: map.seen.errors[0].code,
          fixed: background(map),
        };
      });
      assert.deepEqual(out, {
        red: "#ff0000",
        none: 0,
        failed: 0,
        code: "INVALID_FONT_URL",
        fixed: "#00ff00",
      });
    });

    test("canConnect refuses a pair", async (t) => {
      const page = await open(t);
      await page.evaluate(async () => {
        const map = (window.map = window.kit.harness());
        map.set({
          graph: window.MAP,
          mode: "connect",
          connectOptions: { canConnect: () => false },
          onConnect: (detail) => map.seen.events.push(detail),
        });
        await window.until(() => map.seen.renders.length === 1);
        const { svg } = map.ref.current.diagram;
        window.control = (id) => svg.querySelector(`[data-excaliplant-key="${id}"][tabindex]`);
        window.control("b").focus();
      });
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.control("c").focus());
      await page.keyboard.press("Enter");
      const out = await page.evaluate(() => ({
        events: window.map.seen.events,
        said: document.querySelector("[data-excaliplant-connect-status]").textContent,
      }));
      assert.deepEqual(out.events, []);
      assert.match(out.said, /cannot be connected/);
    });

    test("the worker of docs/react.md renders on after a bad graph", async (t) => {
      const context = await browser.newContext();
      t.after(() => context.close());
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      const files = await workerApp(alias);
      await page.route("https://example.test/**", (route) => {
        const name = new URL(route.request().url()).pathname.slice(1);
        const script = Object.hasOwn(files, name);
        return route.fulfill({
          contentType: script ? "text/javascript" : "text/html",
          body: script
            ? files[name]
            : '<!doctype html><body><script type="module" src="/app.js"></script></body>',
        });
      });
      await page.goto("https://example.test/");
      await page.waitForFunction(() => window.show);
      const nodes = () =>
        page.evaluate(() => [
          ...new Set(
            [...document.querySelectorAll('[data-excaliplant-kind="node"]')].map(
              (el) => el.dataset.excaliplantKey,
            ),
          ),
        ]);
      const until = (text) =>
        page.locator(`[data-excaliplant-key="${text}"]`).first().waitFor({ timeout: 10_000 });
      await page.evaluate(() => window.show({ version: 1, nodes: [{ id: "one" }] }));
      await until("one");
      await page.evaluate(() => window.show({ version: 1, nodes: 5 }));
      await page.waitForFunction(() => document.querySelector('[role="alert"]').textContent);
      assert.match(await page.getByRole("alert").textContent(), /GraphDataError/);
      assert.deepEqual(await nodes(), ["one"]);
      await page.evaluate(() => window.show({ version: 1, nodes: [{ id: "one" }, { id: "two" }] }));
      await until("two");
      assert.equal(await page.getByRole("alert").textContent(), "");
      assert.deepEqual(errors, []);
    });

    test("the example of docs/react.md works", async (t) => {
      const page = await open(t);
      await page.evaluate(() => window.kit.example());
      const svg = page.locator("svg");
      await svg.waitFor();
      assert.equal(await svg.getAttribute("aria-label"), "Office network");
      const control = (id) => page.locator(`[data-excaliplant-key="${id}"][tabindex]`).first();
      const place = () =>
        page.evaluate(() => window.place(document.querySelector("svg"), "internet"));
      const picture = async (name) => {
        const dir = process.env.EXCALIPLANT_REACT_PICTURES;
        if (dir) await writeFile(path.join(dir, `${name}-${version}.png`), await page.screenshot());
      };
      await picture("example");
      const before = await place();
      await control("internet").focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (before) => window.place(document.querySelector("svg"), "internet") !== before,
        before,
      );
      await page.getByRole("button", { name: "Reset layout" }).click();
      await page.waitForFunction(
        (before) => {
          const svg = document.querySelector("svg");
          return svg !== null && window.place(svg, "internet") === before;
        },
        before,
        { timeout: 5000 },
      );
      await page.getByRole("button", { name: "Connect devices" }).click();
      await control("nas").focus();
      await page.keyboard.press("Enter");
      await control("printer").focus();
      await page.keyboard.press("Enter");
      await page
        .locator('[data-excaliplant-from="nas"][data-excaliplant-to="printer"]')
        .first()
        .waitFor();
      await page.getByRole("button", { name: "Move devices" }).click();
      await control("router").focus();
      await page.keyboard.press("Enter");
      await page.getByText("Selected: router").waitFor();
      await page.locator('[data-excaliplant-mark="toggle"][tabindex]').focus();
      await page.keyboard.press("Enter");
      await page.locator('[data-excaliplant-toggle="collapsed"]').first().waitFor();
      assert.equal(await page.getByRole("alert").textContent(), "");
      await picture("example-used");
    });
  });
}
