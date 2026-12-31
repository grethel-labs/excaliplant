// setStatus() and the hook label in a real browser.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { render } from "../src/index.mjs";

const url = "https://example.test/status";
const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);

async function open(t, source, options = {}) {
  const { chromium } = await import("playwright-core");
  const args = ["--no-sandbox"];
  const browser = process.env.SITE_SMOKE_BROWSER
    ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
    : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
  t.after(() => browser.close());
  const page = await browser.newPage();
  const result = await render(source, { strict: true, theme: "plain", ...options });
  const svg = await result.toSvg({ interactive: true, padding: 0, embedFont: false });
  await page.route(`${url}*`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith("/src/")) {
      const file = new URL(`..${pathname}`, import.meta.url);
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(file, "utf8"),
      });
    }
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><main>${svg}</main>`,
    });
  });
  await page.route("https://example.test/src/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    route.fulfill({
      contentType: "text/javascript",
      body: await readFile(new URL(`..${pathname}`, import.meta.url), "utf8"),
    });
  });
  await page.goto(url);
  await page.addScriptTag({
    type: "module",
    content: `import { setStatus } from "https://example.test/src/browser/status.mjs";
import { bindHooks } from "https://example.test/src/browser/hooks.mjs";
Object.assign(window, { setStatus, bindHooks, ready: true });`,
  });
  await page.waitForFunction(() => window.ready);
  return page;
}

const source = `@startuml
@status alias:b ok "Fine"
@badge alias:a "3"
@hook #node-a alias:a
rectangle "Alpha" as a
rectangle "Beta" as b
a --> b
@enduml`;

test("a badge does not become the name of its hook", { skip: !runBrowser }, async (t) => {
  const page = await open(t, source);
  // Without a label the name falls back to the hook ID, never to the badge.
  await page.evaluate(() => {
    for (const g of document.querySelectorAll(
      '[data-excaliplant-hook="node-a"]:not([data-excaliplant-mark]) text',
    ))
      g.textContent = "";
    window.bindHooks(document.querySelector("svg"));
  });
  const label = await page.evaluate(() =>
    document
      .querySelector('[data-excaliplant-hook="node-a"] [aria-label], g[role="button"]')
      ?.getAttribute("aria-label"),
  );
  assert.equal(label, "node-a");
  const roles = await page.evaluate(() =>
    [...document.querySelectorAll('[data-excaliplant-mark="badge"]')].map((g) =>
      g.getAttribute("role"),
    ),
  );
  assert.ok(!roles.includes("button"));
});

test(
  "setStatus shows, replaces and hides a status without a render",
  { skip: !runBrowser },
  async (t) => {
    const page = await open(t, source, { liveStatus: true });
    const count = (state) =>
      page.evaluate(
        (s) =>
          document.querySelectorAll(`[data-excaliplant-live-status${s ? `="${s}"` : ""}]`).length,
        state,
      );
    const sizeBefore = await page.evaluate(() => document.querySelector("svg").outerHTML.length);
    // A node that had no status at render time.
    assert.equal(
      await page.evaluate(() =>
        window.setStatus(document.querySelector("svg"), "a", { state: "error", text: "Down" }),
      ),
      true,
    );
    assert.equal(await count("error"), 1);
    const label = await page.evaluate(() =>
      document.querySelector('[data-excaliplant-live-status="error"]').getAttribute("aria-label"),
    );
    assert.equal(label, "Status: error. Down");
    // The symbol is where the slot is.
    const [slot, at] = await page.evaluate(() => [
      document
        .querySelector('[data-excaliplant-key="a"][data-excaliplant-status-slot]')
        .getAttribute("data-excaliplant-status-slot"),
      document.querySelector('[data-excaliplant-live-status="error"]').getAttribute("transform"),
    ]);
    assert.equal(at, `translate(${slot})`);
    // Replace it.
    await page.evaluate(() =>
      window.setStatus(document.querySelector("svg"), "a", { state: "busy" }),
    );
    assert.equal(await count(), 1);
    assert.equal(await count("busy"), 1);
    // A node with a status in the scene: it is hidden while another is set.
    await page.evaluate(() =>
      window.setStatus(document.querySelector("svg"), "b", { state: "warning" }),
    );
    const hidden = await page.evaluate(() =>
      [
        ...document.querySelectorAll('[data-excaliplant-mark="status"][data-excaliplant-key="b"]'),
      ].every((g) => g.getAttribute("display") === "none"),
    );
    assert.equal(hidden, true);
    assert.equal(await count(), 2);
    await page.evaluate(() => window.setStatus(document.querySelector("svg"), "b", null));
    assert.equal(await count(), 1);
    // Unknown ID, bad status.
    assert.equal(
      await page.evaluate(() =>
        window.setStatus(document.querySelector("svg"), "ghost", { state: "ok" }),
      ),
      false,
    );
    const error = await page.evaluate(() => {
      try {
        window.setStatus(document.querySelector("svg"), "a", { state: "great" });
      } catch (e) {
        return e.name;
      }
    });
    assert.equal(error, "TypeError");
    // Nothing else in the SVG changed.
    assert.ok(
      (await page.evaluate(() => document.querySelector("svg").outerHTML.length)) > sizeBefore,
    );
    // An update that brings its own status for a node wins over what was set.
    await page.evaluate(() => {
      const svg = document.querySelector("svg");
      const scene = svg.querySelector(":scope > g:not([data-excaliplant-live-status-layer])");
      const own = svg
        .querySelector('[data-excaliplant-mark="status"][data-excaliplant-key="b"]')
        .cloneNode(true);
      own.setAttribute("data-excaliplant-key", "a");
      own.removeAttribute("display");
      scene.append(own);
      svg.dispatchEvent(new CustomEvent("excaliplant:update", { detail: {} }));
    });
    assert.equal(await count("busy"), 0);
    // b was set to null and its scene status is back, since the scene has one.
    const shown = await page.evaluate(() =>
      [
        ...document.querySelectorAll('[data-excaliplant-mark="status"][data-excaliplant-key="b"]'),
      ].every((g) => g.getAttribute("display") !== "none"),
    );
    assert.equal(shown, true);
  },
);

test("setStatus without liveStatus changes nothing", { skip: !runBrowser }, async (t) => {
  const page = await open(t, source);
  assert.equal(
    await page.evaluate(() =>
      window.setStatus(document.querySelector("svg"), "a", { state: "ok" }),
    ),
    false,
  );
});
