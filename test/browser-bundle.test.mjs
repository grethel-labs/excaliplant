// The package bundles for the browser with a plain bundler: no plugin, no alias,
// no Node built-ins, no native module. esbuild is the reference bundler here; the
// same `browser` condition is what Vite, webpack and Rollup read.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { checkFontUrl } from "../src/render/font_face.mjs";
import { excalidrawToSvg } from "../src/render/svg.mjs";
import { render } from "../src/index.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLASS_DIAGRAM = "@startuml\nclass A {\n  +x : int\n}\nclass B\nA --> B : uses\n@enduml";

/** Consumer project in a temp dir that installs the package as a symlinked dependency. */
function makeConsumer(entrySource) {
  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-consumer-"));
  mkdirSync(path.join(dir, "node_modules", "@grethel-labs"), { recursive: true });
  symlinkSync(root, path.join(dir, "node_modules", "@grethel-labs", "excaliplant"), "dir");
  writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(dir, "main.mjs"), entrySource);
  return dir;
}

async function bundleConsumer(entrySource, extra = {}) {
  const dir = makeConsumer(entrySource);
  try {
    const result = await esbuild.build({
      entryPoints: [path.join(dir, "main.mjs")],
      bundle: true,
      platform: "browser", // no plugins, no alias, no externals
      format: "iife",
      globalName: "consumer",
      write: false,
      metafile: true,
      logLevel: "silent",
      ...extra,
    });
    return { code: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const consumerSource = `
import { render } from "@grethel-labs/excaliplant";
import { excalidrawToSvg } from "@grethel-labs/excaliplant/svg";
import { svgToPng } from "@grethel-labs/excaliplant/png";
export async function run(source, options) {
  const result = await render(source);
  const svg = await result.toSvg(options);
  let png = null;
  try { await result.toPng(); } catch (error) { png = { name: error.name, code: error.code, message: error.message }; }
  let direct = null;
  try { svgToPng(svg); } catch (error) { direct = error.code; }
  return { svg, png, direct, again: excalidrawToSvg(result.toJSON(), options) === svg };
}
`;

test("a plain esbuild browser bundle has no Node built-ins and no native module", async () => {
  const { code, inputs } = await bundleConsumer(consumerSource);
  assert.ok(inputs.some((f) => f.endsWith("src/render/font_browser.mjs")));
  assert.ok(inputs.some((f) => f.endsWith("src/render/png_browser.mjs")));
  assert.ok(!inputs.some((f) => /src\/render\/(font|png)\.mjs$/.test(f)), "Node variants stay out");
  assert.ok(!inputs.some((f) => /resvg/.test(f)), "resvg is not bundled");
  assert.doesNotMatch(code, /node:(fs|url|crypto|module|path)|\.node["']|require\(["']fs/);
  assert.ok(code.length < 6_000_000, `bundle size ${code.length}`);
});

test("the browser bundle renders a class diagram with ELK in a sandbox without Node", async () => {
  const { code } = await bundleConsumer(consumerSource);
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    TextEncoder,
    TextDecoder,
    URL,
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox.self = vm.runInContext("globalThis", sandbox);
  assert.equal(
    vm.runInContext("typeof process + typeof Buffer + typeof require", sandbox),
    "undefinedundefinedundefined",
  );
  new vm.Script(code, { filename: "bundle.js" }).runInContext(sandbox);
  const out = await sandbox.consumer.run(CLASS_DIAGRAM);
  assert.match(out.svg, /^<svg /);
  assert.match(out.svg, /@font-face\{font-family:"Excalifont";src:url\(data:font\/woff2;base64,/);
  assert.equal(out.again, true);
  // Same bytes as in Node: the browser font is the Node font.
  assert.equal(out.svg, await (await render(CLASS_DIAGRAM)).toSvg());
  for (const code of [out.png.code, out.direct]) assert.equal(code, "PNG_UNAVAILABLE");
  assert.equal(out.png.name, "ExcaliplantError");
  assert.match(out.png.message, /PNG output is not available in this build/);
});

test("Node keeps the file-based font and the native rasteriser", async () => {
  const result = await render(CLASS_DIAGRAM);
  const png = await result.toPng({ width: 300 });
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test("fontUrl replaces the embedded font with a validated URL", async () => {
  const result = await render(CLASS_DIAGRAM);
  const url = "https://cdn.example.test/fonts/Excalifont-Regular.woff2";
  const svg = await result.toSvg({ fontUrl: url });
  assert.ok(
    svg.includes(
      `<style>@font-face{font-family:"Excalifont";src:url("${url}") format("woff2");font-display:swap;}text{`,
    ),
  );
  assert.doesNotMatch(svg, /base64/);
  assert.ok(svg.length < 200_000 && svg.length < (await result.toSvg()).length);
  assert.doesNotMatch(await result.toSvg({ fontUrl: url, embedFont: false }), /@font-face/);
  for (const ok of ["/f.woff2", "./f.woff2", "f.woff2", "../a/f.woff2", "blob:https://a.test/1"]) {
    assert.equal(checkFontUrl(ok), ok);
  }
  assert.equal(checkFontUrl("data:font/woff2;base64,AAAA"), "data:font/woff2;base64,AAAA");
});

test("package.json selects the browser variants for font and PNG", () => {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.imports["#font"].browser, "./src/render/font_browser.mjs");
  assert.equal(manifest.imports["#png"].browser, "./src/render/png_browser.mjs");
  assert.equal(manifest.exports["./png"].browser, "./src/render/png_browser.mjs");
  assert.ok(manifest.files.includes("src/"));
});

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);

test(
  "the plain browser bundle renders a class diagram with ELK in a real browser",
  {
    skip: runBrowser
      ? false
      : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it in a real browser",
  },
  async (t) => {
    const { code } = await bundleConsumer(consumerSource);
    const { chromium } = await import("playwright-core");
    const args = ["--no-sandbox"];
    const browser = process.env.SITE_SMOKE_BROWSER
      ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
      : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.route("https://example.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" }),
    );
    await page.goto("https://example.test/");
    await page.addScriptTag({ content: code });
    const out = await page.evaluate((source) => window.consumer.run(source), CLASS_DIAGRAM);
    await page.evaluate((svg) => (document.querySelector("main").innerHTML = svg), out.svg);
    assert.equal(await page.locator("main svg text").count(), 6);
    assert.equal(out.png.code, "PNG_UNAVAILABLE");
    assert.deepEqual(errors, []);
    // The embedded font is the one the page uses.
    await page.evaluate(() => document.fonts.ready);
    assert.equal(
      await page.evaluate(() => [...document.fonts].map((f) => f.status).join()),
      "loaded",
    );
  },
);
