// setStatus() and the hook name of a node with marks, in a real browser, with
// the bundled browser modules and mountDiagram().

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import { render } from "../src/index.mjs";

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = { skip: runBrowser ? false : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 to run it" };

let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const result = await esbuild.build({
    stdin: {
      contents: `export * from ${file("../src/browser/live.mjs")};
        export * from ${file("../src/browser/hooks.mjs")};
        export * from ${file("../src/browser/status.mjs")};`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "live",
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

async function open(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("https://example.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body><main></main></body>",
    }),
  );
  await page.goto("https://example.test/");
  await page.addScriptTag({ content: bundle });
  return page;
}

const source = (extra = "") => `@startuml
${extra}@status alias:b ok "Fine"
@badge alias:a "3"
@hook #node-a alias:a
@hook #node-a hover BackgroundColor #ffaaaa
rectangle "Alpha" as a
rectangle "Beta" as b
a --> b
@enduml`;

const scene = async (text, options = {}) =>
  (await render(text, { strict: true, theme: "plain", ...options })).toJSON();

test("a badge is neither the name nor the control of its node", inBrowser, async (t) => {
  const page = await open(t);
  const doc = await scene(source());
  // The marks come first in the scene, as another producer could write them.
  doc.elements.sort(
    (x, y) => Number(!!y.customData?.excaliplantMark) - Number(!!x.customData?.excaliplantMark),
  );
  const found = await page.evaluate((doc) => {
    const handle = live.mountDiagram(document.querySelector("main"), doc);
    const svg = handle.svg;
    const parts = [...svg.querySelectorAll('[data-excaliplant-hook="node-a"]')];
    const control = svg.querySelector('[role="button"]');
    return {
      firstIsMark: parts[0].hasAttribute("data-excaliplant-mark"),
      controlIsMark: control.hasAttribute("data-excaliplant-mark"),
      name: control.getAttribute("aria-label"),
    };
  }, doc);
  assert.equal(found.firstIsMark, true, "the test needs a mark as the first part");
  assert.equal(found.controlIsMark, false);
  assert.equal(found.name, "Alpha");
});

test("hovering a node does not recolour its marks", inBrowser, async (t) => {
  const page = await open(t);
  const doc = await scene(source());
  const result = await page.evaluate((doc) => {
    const { svg } = live.mountDiagram(document.querySelector("main"), doc);
    const variants = (selector) =>
      [...svg.querySelectorAll(selector)].map(
        (g) => g.querySelectorAll("[data-excaliplant-variant]").length,
      );
    return {
      node: variants('[data-excaliplant-hook="node-a"]:not([data-excaliplant-mark])'),
      marks: variants("[data-excaliplant-hook][data-excaliplant-mark]"),
    };
  }, doc);
  assert.ok(
    result.node.some((n) => n > 1),
    "node parts have a hover variant",
  );
  assert.ok(
    result.marks.length > 0 && result.marks.every((n) => n === 1),
    "marks have only the base",
  );
});

test("setStatus works on a mounted diagram and follows updates", inBrowser, async (t) => {
  const page = await open(t);
  const first = await scene(source(), { liveStatus: true });
  // The same diagram, with the status of node a in the scene itself.
  const second = await scene(source("@status alias:a busy\n"), {
    liveStatus: true,
  });
  const moved = await scene(source().replace("a --> b", "b --> a"), { liveStatus: true });
  const result = await page.evaluate(
    async ({ first, second, moved }) => {
      const handle = live.mountDiagram(document.querySelector("main"), first, { padding: 0 });
      const svg = handle.svg;
      const out = {};
      const overlay = (state) =>
        svg.querySelector(`[data-excaliplant-live-status${state ? `="${state}"` : ""}]`);
      const slot = (id) =>
        svg.querySelector(`[data-excaliplant-key="${id}"][data-excaliplant-status-slot]`);
      const at = (el) => el.getAttribute("transform");
      out.shown = live.setStatus(svg, "a", { state: "error", text: "Down" });
      out.label = overlay("error").getAttribute("aria-label");
      out.where = [
        at(overlay("error")),
        `translate(${slot("a").getAttribute("data-excaliplant-status-slot")})`,
      ];
      // The overlay is not in the way of the node under it.
      const box = overlay("error").getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      out.hitInOverlay = !!hit?.closest("[data-excaliplant-live-status-layer]");
      out.padding = svg.getAttribute("viewBox");
      // Nothing is cut: the symbol is inside the viewBox.
      const frame = svg.getBoundingClientRect();
      out.inside =
        box.left >= frame.left - 0.5 &&
        box.top >= frame.top - 0.5 &&
        box.right <= frame.right + 0.5 &&
        box.bottom <= frame.bottom + 0.5;
      // An update moves the nodes: the symbol follows its node.
      await handle.update(moved);
      out.followed = [
        at(overlay("error")),
        `translate(${slot("a").getAttribute("data-excaliplant-status-slot")})`,
      ];
      out.stillOne = svg.querySelectorAll("[data-excaliplant-live-status]").length;
      // An update with a status of its own for the node wins.
      await handle.update(second);
      out.afterOwn = svg.querySelectorAll("[data-excaliplant-live-status]").length;
      out.ownShown = [
        ...svg.querySelectorAll('[data-excaliplant-mark="status"][data-excaliplant-key="a"]'),
      ].some((g) => g.getAttribute("display") !== "none");
      // Hide a status the scene has.
      live.setStatus(svg, "b", null);
      out.hidden = [
        ...svg.querySelectorAll('[data-excaliplant-mark="status"][data-excaliplant-key="b"]'),
      ].every((g) => g.getAttribute("display") === "none");
      out.ghost = live.setStatus(svg, "ghost", { state: "ok" });
      try {
        live.setStatus(svg, "a", { state: "great" });
      } catch (error) {
        out.error = error.name;
      }
      return out;
    },
    { first, second, moved },
  );
  assert.equal(result.shown, true);
  assert.equal(result.label, "Status: error. Down");
  assert.equal(result.where[0], result.where[1]);
  assert.equal(result.hitInOverlay, false, "clicks and hover pass through the symbol");
  assert.equal(result.inside, true, `the symbol is inside the viewBox ${result.padding}`);
  assert.equal(result.followed[0], result.followed[1]);
  assert.notEqual(result.followed[0], result.where[0], "the node moved, the symbol with it");
  assert.equal(result.stillOne, 1);
  assert.equal(result.afterOwn, 0, "the status of the scene wins");
  assert.equal(result.ownShown, true);
  assert.equal(result.hidden, true);
  assert.equal(result.ghost, false);
  assert.equal(result.error, "TypeError");
});

test("resetStatus gives a node the status of the scene back", inBrowser, async (t) => {
  const page = await open(t);
  const doc = await scene(source(), { liveStatus: true });
  const out = await page.evaluate((doc) => {
    const { svg } = live.mountDiagram(document.querySelector("main"), doc);
    const shown = () => [
      svg.querySelectorAll("[data-excaliplant-live-status]").length,
      svg.querySelectorAll('[data-excaliplant-mark="status"][display="none"]').length > 0,
    ];
    const nothing = live.resetStatus(svg, "b");
    live.setStatus(svg, "a", { state: "error" });
    live.setStatus(svg, "b", null);
    const set = shown();
    const reset = [live.resetStatus(svg, "a"), live.resetStatus(svg, "b")];
    const after = shown();
    return { nothing, set, reset, after, again: live.resetStatus(svg, "a") };
  }, doc);
  assert.deepEqual(out, {
    nothing: false,
    set: [1, true],
    reset: [true, true],
    after: [0, false],
    again: false,
  });
});

test("setStatus without liveStatus changes nothing", inBrowser, async (t) => {
  const page = await open(t);
  const doc = await scene(source());
  const out = await page.evaluate((doc) => {
    const { svg } = live.mountDiagram(document.querySelector("main"), doc);
    const before = svg.outerHTML;
    return [live.setStatus(svg, "a", { state: "ok" }), svg.outerHTML === before];
  }, doc);
  assert.deepEqual(out, [false, true]);
});
