// The controls of groups with mouse, touch and keyboard, in a real browser.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import { render, renderGraph } from "../src/index.mjs";

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = {
  skip: runBrowser
    ? false
    : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it in a real browser",
};

const MAP = {
  version: 1,
  nodes: [
    { id: "a", label: "Alpha" },
    {
      id: "dc",
      label: "Server\nroom",
      shape: "package",
      hook: "room",
      link: "https://example.com/",
    },
    { id: "rack", label: "Rack", shape: "node", parent: "dc" },
    { id: "web", label: "Web server", parent: "rack", hook: "web" },
    { id: "db", label: "Database", parent: "rack" },
    { id: "plain", label: "Plain", shape: "node" },
    { id: "x", label: "X", parent: "plain" },
  ],
  edges: [
    { from: "a", to: "web", endHead: "arrow" },
    { from: "a", to: "db", endHead: "arrow" },
    { from: "x", to: "a", endHead: "arrow" },
  ],
};

let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const names = ["live", "connect", "groups", "hooks", "path", "status"];
  const result = await esbuild.build({
    stdin: {
      contents: names.map((n) => `export * from ${file(`../src/browser/${n}.mjs`)};`).join("\n"),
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

/**
 * A page with a mounted diagram whose host renders again on every toggle. The
 * test sees what was sent as `window.log`.
 */
async function open(t, { data = MAP, setup = "", shadow = false, ...context } = {}) {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, ...context });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  let layout;
  const draw = async (collapsed) => {
    const result = await renderGraph(data, {
      collapsible: true,
      collapsed,
      previousLayout: layout,
      strict: true,
    });
    assert.deepEqual(result.diagnostics, []);
    layout = JSON.parse(JSON.stringify(result.layout));
    return result.toJSON();
  };
  await page.exposeFunction("draw", draw);
  await page.setContent(
    '<body style="margin:0"><button id="first">First</button><main></main></body>',
  );
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    ([scene, setup, shadow]) => {
      const main = document.querySelector("main");
      const box = shadow ? main.attachShadow({ mode: "closed" }) : main;
      window.box = box;
      window.log = [];
      window.collapsed = new Set();
      window.diagram = window.kit.mountDiagram(box, scene, { embedFont: false });
      const { svg } = window.diagram;
      window.svg = svg;
      const note = (name) => (event) => window.log.push([name, event.detail]);
      svg.addEventListener("excaliplant:hook", (e) => {
        if (e.detail.type === "click") window.log.push(["hook", e.detail.id]);
      });
      svg.addEventListener("excaliplant:connect", note("connect"));
      document.addEventListener("click", (e) => e.defaultPrevented || window.log.push(["click"]));
      window.done = Promise.resolve();
      (shadow ? box : main).addEventListener("excaliplant:toggle-group", (event) => {
        window.log.push(["toggle", event.detail, event.cancelable, event.target === svg || shadow]);
        const { id, collapsed } = event.detail;
        window.collapsed[collapsed ? "add" : "delete"](id);
        window.done = window
          .draw([...window.collapsed])
          .then((next) => window.diagram.update(next));
      });
      window.control = (id) =>
        svg.querySelector(`[data-excaliplant-toggle-name][data-excaliplant-key="${id}"]`);
      window.state = (id) => {
        const el = window.control(id);
        const names = ["role", "tabindex", "aria-expanded", "aria-label", "cursor"];
        return el && names.map((n) => el.getAttribute(n));
      };
      window.focused = () => {
        const el = (shadow ? box : document).activeElement;
        return el?.getAttribute("data-excaliplant-mark") === "toggle"
          ? el.getAttribute("data-excaliplant-key")
          : (el?.id ?? el?.tagName ?? null);
      };
      window.middle = (id) => {
        const { left, top, width, height } = window.control(id).getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2, left, top, width, height };
      };
      new Function(setup || "window.stop = kit.enableGroups(svg)")();
    },
    [await draw([]), setup, shadow],
  );
  /** Wait for the update and return what was sent since the last call. */
  const sent = () =>
    page.evaluate(async () => {
      await window.done;
      return window.log.splice(0);
    });
  return { page, errors, sent, at: (id) => page.evaluate((id) => window.middle(id), id) };
}

const toggled = (id, collapsed) => ["toggle", { id, collapsed }, true, true];
const stateOf = (page, id) => page.evaluate((id) => window.state(id), id);
const focusOf = (page) => page.evaluate(() => window.focused());

test("a click on the control asks the host and nothing else reacts", inBrowser, async (t) => {
  const { page, errors, sent, at } = await open(t);
  assert.deepEqual(await stateOf(page, "dc"), ["button", "0", "true", "Server room", "pointer"]);
  const before = page.url();
  let p = await at("dc");
  await page.mouse.click(p.x, p.y);
  assert.deepEqual(await sent(), [toggled("dc", true)]);
  assert.deepEqual(await stateOf(page, "dc"), [
    "button",
    "0",
    "false",
    "Server room (3)",
    "pointer",
  ]);
  assert.equal(await stateOf(page, "rack"), null);
  assert.equal(await focusOf(page), "dc");
  p = await at("dc");
  // The number belongs to the control.
  await page.mouse.click(p.left + p.width - 3, p.y);
  assert.deepEqual(await sent(), [toggled("dc", false)]);
  assert.deepEqual(await stateOf(page, "dc"), ["button", "0", "true", "Server room", "pointer"]);
  assert.equal(page.url(), before);
  // The hook of the group still works beside the control.
  const web = await page.evaluate(() => {
    const el = window.svg.querySelector('[data-excaliplant-key="web"]');
    const { left, top } = el.getBoundingClientRect();
    return { x: left + 6, y: top + 6 };
  });
  await page.mouse.click(web.x, web.y);
  assert.deepEqual(await sent(), [["hook", "web"], ["click"]]);
  assert.deepEqual(errors, []);
});

test("the control works with Tab, Enter and Space and keeps the focus", inBrowser, async (t) => {
  const { page, sent, errors } = await open(t);
  await page.focus("#first");
  const seen = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    seen.push(await focusOf(page));
  }
  for (const id of ["dc", "rack", "plain"])
    assert.equal(seen.filter((x) => x === id).length, 1, id);
  // The SVG itself is no tab stop.
  assert.equal(await page.evaluate(() => window.svg.tabIndex), -1);
  await page.evaluate(() => window.control("dc").focus());
  await page.keyboard.press("Enter");
  assert.deepEqual(await sent(), [toggled("dc", true)]);
  assert.equal(await focusOf(page), "dc");
  assert.ok(await page.evaluate(() => window.control("dc").matches(":focus-visible")));
  await page.keyboard.press("Space");
  assert.deepEqual(await sent(), [toggled("dc", false)]);
  assert.equal(await focusOf(page), "dc");
  // A key that is held repeats nothing, and other keys do nothing.
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.press("a");
  assert.deepEqual(await sent(), [toggled("dc", true)]);
  assert.deepEqual(errors, []);
});

test("a finger hits the control beside its edge", inBrowser, async (t) => {
  const { page, sent, at } = await open(t, { hasTouch: true });
  const p = await at("plain");
  await page.touchscreen.tap(p.left - 6, p.y);
  assert.deepEqual(await sent(), [toggled("plain", true)]);
  // Not from the other end of the title.
  const q = await at("rack");
  await page.touchscreen.tap(q.left + q.width + 60, q.y);
  assert.ok(!(await sent()).some(([name]) => name === "toggle"));
});

for (const [name, first] of [
  ["before", "kit.enableConnect(svg, { allowSelf: true }); window.stop = kit.enableGroups(svg);"],
  ["after", "window.stop = kit.enableGroups(svg); kit.enableConnect(svg, { allowSelf: true });"],
]) {
  test(`the control does not connect, with enableConnect ${name}`, inBrowser, async (t) => {
    const { page, sent, at, errors } = await open(t, { setup: first });
    const layers = () =>
      page.evaluate(() => window.svg.querySelectorAll("[data-excaliplant-connect-mark]").length);
    let p = await at("plain");
    await page.mouse.click(p.x, p.y);
    assert.deepEqual(await sent(), [toggled("plain", true)]);
    assert.equal(await layers(), 0);
    // Pressed on the control and released elsewhere: neither a toggle nor a connection.
    p = await at("dc");
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 150, p.y + 120, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await sent(), []);
    assert.equal(await layers(), 0);
    await page.evaluate(() => window.control("dc").focus());
    await page.keyboard.press("Enter");
    assert.deepEqual(await sent(), [toggled("dc", true)]);
    assert.equal(await focusOf(page), "dc");
    assert.equal(await layers(), 0);
    // The group itself has a tab stop of its own and still connects.
    const stops = await page.evaluate(() =>
      [...window.svg.querySelectorAll('[data-excaliplant-key="plain"][tabindex="0"]')].map(
        (el) => el.getAttribute("data-excaliplant-mark") ?? "shape",
      ),
    );
    assert.deepEqual(stops.sort(), ["shape", "toggle"]);
    const { a, b } = await page.evaluate(() => {
      const middle = (id) => {
        const box = window.svg
          .querySelector(`[data-excaliplant-key="${id}"]`)
          .getBoundingClientRect();
        return { x: box.left + box.width - 8, y: box.top + box.height - 8 };
      };
      return { a: middle("a"), b: middle("plain") };
    });
    await page.mouse.click(a.x, a.y);
    await page.mouse.click(b.x, b.y);
    assert.deepEqual(await sent(), [["connect", { from: "a", to: "plain" }]]);
    assert.deepEqual(errors, []);
  });
}

test(
  "everything is removed at the end, and a second call replaces the first",
  inBrowser,
  async (t) => {
    const { page, sent, at } = await open(t, {
      setup: `
      window.names = () => [...svg.querySelectorAll("*")].flatMap((el) => el.getAttributeNames())
        .filter((name) => /^(role|tabindex|aria-|cursor)/.test(name)).sort().join();
      window.plain = window.names();
      kit.enableGroups(svg, { label: () => { throw new Error("mine"); } });
      window.stop = kit.enableGroups(svg, { label: ({ id, title, collapsed, hidden }) => [id, title, collapsed, hidden].join("/") });`,
    });
    assert.equal((await stateOf(page, "dc"))[3], "dc/Server room/false/0");
    const p = await at("dc");
    await page.mouse.click(p.x, p.y);
    assert.deepEqual(await sent(), [toggled("dc", true)]);
    await page.evaluate(() =>
      window
        .control("dc")
        .dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true })),
    );
    assert.deepEqual(await sent(), [toggled("dc", false)]);
    await page.evaluate(() => {
      window.stop();
      window.stop();
    });
    assert.equal(await page.evaluate(() => window.names() === window.plain), true);
    await page.mouse.click(p.x, p.y);
    assert.ok(!(await sent()).some(([name]) => name === "toggle"));
    // destroy() of the diagram ends it too.
    const left = await page.evaluate(() => {
      kit.enableGroups(window.svg);
      window.diagram.destroy();
      document.body.append(window.svg);
      return window.svg.querySelectorAll("[tabindex], [aria-expanded], [cursor]").length;
    });
    assert.equal(left, 0);
    assert.equal(await page.evaluate(() => Symbol.for("excaliplant.groups") in window.svg), false);
  },
);

test("it works in a closed shadow root and with a highlighted path", inBrowser, async (t) => {
  const { page, sent, at, errors } = await open(t, {
    shadow: true,
    setup:
      'window.stop = kit.enableGroups(svg); kit.highlightPath(svg, { nodes: ["a", "plain"] });',
  });
  const p = await at("dc");
  await page.mouse.click(p.x, p.y);
  assert.equal((await sent())[0][1].id, "dc");
  assert.equal(await focusOf(page), "dc");
  await page.keyboard.press("Enter");
  assert.deepEqual((await sent())[0][1], { id: "dc", collapsed: false });
  assert.equal(await page.evaluate(() => window.svg.querySelectorAll("[aria-expanded]").length), 3);
  assert.deepEqual(errors, []);
});

test("wrong arguments are refused", inBrowser, async (t) => {
  const { page } = await open(t);
  const problems = await page.evaluate(() =>
    [
      () => window.kit.enableGroups(document.body),
      () => window.kit.enableGroups(null),
      () => window.kit.enableGroups(window.svg, []),
      () => window.kit.enableGroups(window.svg, { label: "x" }),
    ].map((run) => {
      try {
        run();
        return null;
      } catch (error) {
        return error.name;
      }
    }),
  );
  assert.deepEqual(problems, ["TypeError", "TypeError", "TypeError", "TypeError"]);
});

test("a static page without a mounted diagram gets the event", inBrowser, async (t) => {
  const { page } = await open(t);
  const result = await render("@startuml\npackage P {\ncomponent A\n}\nA --> B\n@enduml", {
    collapsible: true,
    collapsed: ["P"],
  });
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  const detail = await page.evaluate((svg) => {
    document.body.innerHTML = svg;
    const el = document.querySelector("svg");
    window.kit.enableGroups(el);
    return new Promise((resolve) => {
      el.addEventListener("excaliplant:toggle-group", (e) => resolve(e.detail));
      el.querySelector("[aria-expanded]").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }, svg);
  assert.deepEqual(detail, { id: "P", collapsed: false });
});
