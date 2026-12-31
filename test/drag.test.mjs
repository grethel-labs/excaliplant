// Moving nodes and groups with mouse, touch and keyboard, in a real browser,
// and the round trip of the reported positions through the renderer.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import { renderGraph } from "../src/index.mjs";

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = {
  skip: runBrowser
    ? false
    : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it in a real browser",
};

const MAP = {
  version: 1,
  direction: "LR",
  nodes: [
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta" },
    { id: "dc", label: "Server room", shape: "package" },
    { id: "web", label: "Web server", parent: "dc" },
    { id: "db", label: "Database", parent: "dc" },
  ],
  edges: [
    { from: "a", to: "b", endHead: "arrow", label: "uplink" },
    { from: "web", to: "db", endHead: "arrow" },
    { from: "b", to: "web", endHead: "arrow" },
  ],
};

/** The code blocks of a document. */
const examplesOf = (path) =>
  [
    ...readFileSync(new URL(path, import.meta.url), "utf8")
      .replaceAll("\r\n", "\n")
      .matchAll(/^```js\n(.*?)^```/gms),
  ].map(([, code]) => code);
const DOCUMENTED = examplesOf("../docs/drag.md");
/** What docs/drag.md says a host does to keep the picture still. */
const STILL = DOCUMENTED.find((code) => code.includes("viewBox"));

let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const result = await esbuild.build({
    stdin: {
      contents: `export * from ${file("../src/browser/live.mjs")};
        export * from ${file("../src/browser/drag.mjs")};
        export * from ${file("../src/browser/connect.mjs")};
        export * from ${file("../src/browser/groups.mjs")};
        export * from ${file("../src/browser/hooks.mjs")};
        export * from ${file("../src/browser/path.mjs")};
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

/** Pictures to look at: set EXCALIPLANT_DRAG_PICTURES to a directory. */
async function picture(page, name) {
  const dir = process.env.EXCALIPLANT_DRAG_PICTURES;
  if (dir) await writeFile(join(dir, `${name}.png`), await page.screenshot());
}

/**
 * A page with a mounted diagram and a host that stores what is reported. With
 * `host: true` it renders again with the stored positions, and `window.settled()`
 * waits for that.
 */
async function openPage(
  t,
  {
    theme = "base",
    data = MAP,
    hooks = false,
    options,
    enable = true,
    host = false,
    still = host,
    viewBox,
    touch = false,
    viewport = { width: 900, height: 500 },
    body = "<main></main>",
    errorsExpected = false,
    render: renderOptions = {},
  } = {},
) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  t.after(() => {
    if (!errorsExpected) assert.deepEqual(errors, []);
  });
  const full = {
    ...data,
    nodes: data.nodes.map((n) => ({ ...n, ...(hooks && { hook: n.id }) })),
  };
  let layout = null;
  let last;
  const draw = async (positions, collapsed) => {
    last = await renderGraph(full, {
      theme,
      ...renderOptions,
      positions,
      ...(collapsed && { collapsed }),
      ...(layout && { previousLayout: layout }),
    });
    layout = last.layout;
    return last.excalidraw;
  };
  await page.exposeFunction("renderDoc", draw);
  const doc = await draw({});
  await page.setContent(
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<body style="margin:0;background:${/dark/.test(theme) ? "#121212" : "#fff"}">${body}</body>`,
  );
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    ({ doc, enable, options, host, viewBox, still }) => {
      window.events = [];
      window.stored = {};
      window.work = Promise.resolve();
      window.settled = () => window.work;
      document.addEventListener("excaliplant:move", (e) => {
        window.events.push(structuredClone(e.detail));
        if (!host) return;
        window.stored = { ...window.stored, ...e.detail.positions };
        window.work = window.diagram.update(window.renderDoc(window.stored));
      });
      const main = document.querySelector("main");
      window.diagram = window.kit.mountDiagram(main.shadowRoot ?? main, doc);
      window.svg = window.diagram.svg;
      window.all = (id) =>
        [...window.svg.querySelectorAll("[data-excaliplant-key]")].filter(
          (el) => el.getAttribute("data-excaliplant-key") === id,
        );
      window.parts = (id) => window.all(id).filter((el) => !el.matches("[data-excaliplant-mark]"));
      window.rect = (id) => {
        // The drawn shape without the jitter of the pen: the box of the first
        // primitive says where it is.
        const boxes = window.parts(id).map((el) => el.getBoundingClientRect());
        const left = Math.min(...boxes.map((b) => b.left));
        const top = Math.min(...boxes.map((b) => b.top));
        const right = Math.max(...boxes.map((b) => b.right));
        const bottom = Math.max(...boxes.map((b) => b.bottom));
        return { left, top, right, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
      };
      /** Where the reported position of an element is on the screen. */
      window.corner = (id) => {
        const el = window.parts(id).find((one) => one.dataset.excaliplantPosition);
        const [x, y] = el.dataset.excaliplantPosition.split(" ").map(Number);
        const p = new DOMPoint(x, y).matrixTransform(el.getScreenCTM());
        return { x: p.x, y: p.y };
      };
      window.edge = (from, to) =>
        [...window.svg.querySelectorAll('[data-excaliplant-kind="edge"]')].filter(
          (el) => el.dataset.excaliplantFrom === from && el.dataset.excaliplantTo === to,
        );
      window.control = (id) =>
        window
          .parts(id)
          .flatMap((el) => [
            ...(el.parentElement.localName === "a" ? [el.parentElement] : []),
            el,
            ...el.querySelectorAll("a, [tabindex]"),
          ])
          .find((el) => el.matches('[tabindex="0"]') || el.localName === "a");
      window.said = () =>
        document.querySelector("[data-excaliplant-drag-status]")?.textContent ?? null;
      if (viewBox) window.svg.setAttribute("viewBox", viewBox);
      if (still) eval(still);
      if (enable) window.stop = window.kit.enableDrag(window.svg, options);
    },
    {
      doc,
      enable,
      options,
      host,
      viewBox,
      still: still && `const { diagram } = window;\n${STILL}`,
    },
  );
  const at = (id) => page.evaluate((key) => window.rect(key), id);
  const corner = (id) => page.evaluate((key) => window.corner(key), id);
  const events = () => page.evaluate(() => window.events);
  const html = () => page.evaluate(() => window.svg.outerHTML);
  const settle = () => page.evaluate(() => window.settled());
  const grab = async (id) => {
    const r = await at(id);
    const p = { x: r.x, y: r.y };
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    return p;
  };
  const dragBy = async (id, dx, dy, steps = 6) => {
    const p = await grab(id);
    await page.mouse.move(p.x + dx, p.y + dy, { steps });
    await page.mouse.up();
  };
  const focus = (id) => page.evaluate((key) => window.control(key).focus(), id);
  return {
    page,
    context,
    at,
    corner,
    events,
    html,
    settle,
    grab,
    dragBy,
    focus,
    result: () => last,
  };
}

/** Real touch input, which goes through the gesture recognizer and can scroll. */
async function touchScreen(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const settle = () => page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  return {
    async tap(p) {
      await send("touchStart", [{ x: p.x, y: p.y }]);
      await send("touchEnd", []);
      await settle();
    },
    async swipe(from, to) {
      await send("touchStart", [{ x: from.x, y: from.y }]);
      for (let i = 1; i <= 8; i++) {
        await send("touchMove", [
          { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 },
        ]);
      }
      await send("touchEnd", []);
      await settle();
    },
  };
}

const near = (actual, expected, message, by = 0.6) =>
  assert.ok(
    Math.abs(actual.x - expected.x) <= by && Math.abs(actual.y - expected.y) <= by,
    `${message}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`,
  );

/** The same SVG. A difference is shown without the font. @param {string} actual @param {string} expected @param {string} [message] */
function unchanged(actual, expected, message = "unchanged") {
  if (actual === expected) return;
  let i = 0;
  while (actual[i] === expected[i]) i++;
  const part = (text) => text.slice(Math.max(0, i - 80), i + 120);
  assert.fail(`${message}:\n${part(actual)}\ninstead of\n${part(expected)}`);
}

test("a mouse drag shows the node under the pointer and sends one event", inBrowser, async (t) => {
  const { page, corner, events, grab, html } = await openPage(t);
  const start = await corner("a");
  const clean = await html();
  const p = await grab("a");
  unchanged(await html(), clean, "a press alone changes nothing");
  await page.mouse.move(p.x + 40, p.y + 90, { steps: 5 });
  near(await corner("a"), { x: start.x + 40, y: start.y + 90 }, "it follows the pointer");
  assert.deepEqual(await events(), []);
  assert.equal(await page.evaluate(() => window.svg.getAttribute("cursor")), "grabbing");
  await picture(page, "during-light");
  await page.mouse.up();
  const [event, ...more] = await events();
  assert.deepEqual(more, []);
  assert.equal(event.id, "a");
  assert.equal(event.kind, "node");
  assert.deepEqual(event.position, { x: event.previous.x + 40, y: event.previous.y + 90 });
  assert.deepEqual(event.positions, { a: event.position });
  near(await corner("a"), { x: start.x + 40, y: start.y + 90 }, "it stays where it was dropped");
  assert.equal(
    await page.evaluate(() => document.querySelectorAll("[data-excaliplant-drag-mark]").length),
    0,
  );
});

test(
  "a reported position puts the node where it was dropped, drag after drag",
  inBrowser,
  async (t) => {
    const { corner, at, dragBy, settle, events, result } = await openPage(t, {
      host: true,
      body: '<main style="padding:180px"></main>',
      viewport: { width: 1200, height: 800 },
    });
    // Inside the diagram: nothing around it changes, so screen positions compare.
    for (const [id, dx, dy] of [
      ["a", 30, 40],
      ["a", 25, 12],
      ["web", 14, 9],
      ["a", -20, 17],
    ]) {
      const rest = id === "a" ? "db" : "a";
      const [start, other] = [await corner(id), await corner(rest)];
      await dragBy(id, dx, dy);
      const dropped = await corner(id);
      near(dropped, { x: start.x + dx, y: start.y + dy }, `${id} while waiting`);
      await settle();
      near(await corner(id), dropped, `${id} after the update`, 0.05);
      near(await corner(rest), other, `${rest} stays`, 0.05);
    }
    const all = await events();
    assert.equal(all.length, 4);
    assert.deepEqual(all[1].previous, all[0].position);
    assert.deepEqual(all[3].previous, all[1].position);
    assert.ok((await at("a")).left > 0);
    assert.deepEqual(
      result().diagnostics.map((d) => d.message),
      [],
    );
  },
);

test("growth at the top and left keeps the position on the screen", inBrowser, async (t) => {
  const { page, corner, dragBy, settle, events } = await openPage(t, {
    host: true,
    body: '<style>svg { overflow: visible }</style><main style="padding:250px"></main>',
    viewport: { width: 1300, height: 900 },
  });
  const place = () =>
    page.evaluate(() => window.parts("db")[0].parentNode.getAttribute("transform"));
  const seen = [await place()];
  for (let round = 0; round < 3; round++) {
    const [start, other] = [await corner("a"), await corner("db")];
    await dragBy("a", -60, -45);
    await settle();
    near(await corner("a"), { x: start.x - 60, y: start.y - 45 }, `round ${round}`);
    near(await corner("db"), other, "the rest", 0.05);
    seen.push(await place());
  }
  assert.equal(new Set(seen).size, 4, `the picture grows each time: ${seen}`);
  const all = await events();
  const [first, last] = [all[0], all[2]];
  assert.ok(Math.abs(last.position.x - (first.previous.x - 180)) < 0.05);
  assert.ok(Math.abs(last.position.y - (first.previous.y - 135)) < 0.05);
  assert.ok(last.position.x < 0, "positions can be negative");
});

test(
  "scaled, scrolled, turned and cropped diagrams report the same positions",
  inBrowser,
  async (t) => {
    const setups = {
      "CSS scale": "main { transform: scale(1.5) translate(20px, 30px); transform-origin: 0 0 }",
      "CSS rotation": "main { transform: translate(200px, 120px) rotate(20deg) }",
      scrolled: "main { overflow: scroll; width: 500px; height: 260px }",
      "CSS size": "main svg { width: 420px; height: auto }",
      viewBox: "main svg { width: 800px; height: 480px }",
    };
    for (const [name, css] of Object.entries(setups)) {
      await t.test(name, async (t) => {
        const { page, corner, events, settle } = await openPage(t, {
          host: true,
          body: `<style>${css}</style><main></main>`,
          viewBox: name === "viewBox" ? "30 20 400 240" : undefined,
        });
        await page.evaluate((name) => {
          const [main] = document.getElementsByTagName("main");
          if (name === "scrolled") main.scrollTo(30, 40);
        }, name);
        for (const [dx, dy] of [
          [33, 28],
          [17, 21],
        ]) {
          const start = await corner("a");
          const grip = await page.evaluate(() => {
            const el = window.parts("a").find((one) => one.dataset.excaliplantPosition);
            const [x, y] = el.dataset.excaliplantPosition.split(" ").map(Number);
            const p = new DOMPoint(x + 12, y + 12).matrixTransform(el.getScreenCTM());
            return { x: p.x, y: p.y };
          });
          await page.mouse.move(grip.x, grip.y);
          await page.mouse.down();
          await page.mouse.move(grip.x + dx, grip.y + dy, { steps: 4 });
          near(await corner("a"), { x: start.x + dx, y: start.y + dy }, "during");
          await page.mouse.up();
          await settle();
          near(await corner("a"), { x: start.x + dx, y: start.y + dy }, "after");
        }
        assert.equal((await events()).length, 2);
      });
    }
  },
);

test("scrolling during a drag keeps the node under the pointer", inBrowser, async (t) => {
  const { page, corner, grab, events } = await openPage(t, {
    body: '<main></main><div style="height:2000px"></div>',
  });
  const p = await grab("a");
  const start = await corner("a");
  await page.mouse.move(p.x + 20, p.y + 30, { steps: 3 });
  await page.evaluate(
    () =>
      new Promise((done) => {
        addEventListener("scroll", () => requestAnimationFrame(done), { once: true });
        scrollTo(0, 25);
      }),
  );
  near(await corner("a"), { x: start.x + 20, y: start.y + 30 }, "after scrolling");
  await page.mouse.up();
  const [event] = await events();
  assert.ok(Math.abs(event.position.y - event.previous.y - 55) < 0.1);
});

test("a diagram in a shadow root works", inBrowser, async (t) => {
  const { page, corner, dragBy, settle, events, focus } = await openPage(t, {
    host: true,
    body: '<main><template shadowrootmode="open"></template></main><script>document.querySelector("main").shadowRoot||document.querySelector("main").attachShadow({mode:"open"})</script>',
  });
  // CustomEvents without `composed` stay inside: listen on the SVG.
  await page.evaluate(() => {
    window.svg.addEventListener("excaliplant:move", (e) => {
      window.events.push(structuredClone(e.detail));
      window.stored = { ...window.stored, ...e.detail.positions };
      window.work = window.diagram.update(window.renderDoc(window.stored));
    });
  });
  const start = await corner("a");
  await dragBy("a", 20, 30);
  await settle();
  near(await corner("a"), { x: start.x + 20, y: start.y + 30 }, "mouse");
  await focus("a");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await settle();
  near(await corner("a"), { x: start.x + 20, y: start.y + 40 }, "keyboard");
  assert.equal((await events()).length, 2);
});

test(
  "a group moves with its content, and nested positions are reported with it",
  inBrowser,
  async (t) => {
    const { page, corner, at, events, dragBy, settle } = await openPage(t, {
      host: true,
      body: '<main style="padding:120px"></main>',
      viewport: { width: 1200, height: 800 },
    });
    await dragBy("web", 12, 15);
    await settle();
    const before = {
      dc: await corner("dc"),
      web: await corner("web"),
      db: await corner("db"),
      a: await corner("a"),
    };
    const r = await at("dc");
    const grip = { x: r.left + 7, y: r.bottom - 7 };
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x + 35, grip.y + 60, { steps: 5 });
    const moved = async (message) => {
      for (const id of ["dc", "web", "db"])
        near(await corner(id), { x: before[id].x + 35, y: before[id].y + 60 }, `${id} ${message}`);
      near(await corner("a"), before.a, `a ${message}`);
    };
    await moved("during");
    await picture(page, "group");
    await page.mouse.up();
    await moved("waiting");
    await settle();
    await moved("after the update");
    const event = (await events())[1];
    assert.equal(event.kind, "group");
    assert.deepEqual(Object.keys(event.positions).sort(), ["dc", "web"]);
    assert.deepEqual(event.positions.dc, event.position);
  },
);

test("the ends of edges follow, with label and arrowhead", inBrowser, async (t) => {
  const { page, grab } = await openPage(t);
  const p = await grab("a");
  await page.mouse.move(p.x + 10, p.y + 100, { steps: 4 });
  const out = await page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const line = box(window.svg.querySelector("[data-excaliplant-drag-edge]"));
    const [a, b] = [window.rect("a"), window.rect("b")];
    return {
      previews: window.svg.querySelectorAll("[data-excaliplant-drag-edge]").length,
      hidden: window.edge("a", "b")[0].getAttribute("visibility"),
      labelMoved: Boolean(window.edge("a", "b").at(-1).getAttribute("transform")),
      left: line.left - a.right,
      right: b.left - line.right,
      bottom: a.y - line.bottom,
      heads: window.svg.querySelectorAll("[data-excaliplant-drag-edge] [transform]").length,
    };
  });
  assert.equal(out.previews, 1, "only the attached edge");
  assert.equal(out.hidden, "hidden");
  assert.ok(out.labelMoved);
  assert.ok(Math.abs(out.left) < 12 && Math.abs(out.right) < 12, JSON.stringify(out));
  assert.ok(Math.abs(out.bottom) < 12);
  assert.ok(out.heads > 0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("touch: a drag moves, a tap is a click, the background scrolls", inBrowser, async (t) => {
  const { page, at, corner, events } = await openPage(t, {
    touch: true,
    hooks: true,
    viewport: { width: 700, height: 400 },
    body: '<main></main><div style="height:2000px"></div>',
  });
  const touch = await touchScreen(page);
  await page.evaluate(() => {
    window.hooks = [];
    window.svg.addEventListener("excaliplant:hook", (e) => window.hooks.push(e.detail));
    window.clicks = 0;
    addEventListener("click", () => window.clicks++, true);
  });
  const [a, start] = [await at("a"), await corner("a")];
  await touch.swipe(a, { x: a.x + 30, y: a.y + 70 });
  assert.equal(await page.evaluate(() => scrollY), 0, "a drag does not scroll");
  assert.equal((await events()).length, 1);
  near(await corner("a"), { x: start.x + 30, y: start.y + 70 }, "touch");
  assert.equal(await page.evaluate(() => window.clicks), 0, "no click after a drag");
  await touch.tap(await at("b"));
  assert.equal(await page.evaluate(() => window.clicks), 1, "one click for a tap");
  assert.ok(await page.evaluate(() => window.hooks.length > 0), "the hook sees the tap");
  assert.equal((await events()).length, 1);
  const background = await page.evaluate(() => {
    const r = window.svg.getBoundingClientRect();
    return { x: r.right - 6, y: r.bottom - 6 };
  });
  await touch.swipe(background, { x: background.x, y: background.y - 80 });
  assert.ok((await page.evaluate(() => scrollY)) > 20, "the background scrolls the page");
});

test("arrow keys move, Enter drops, Escape cancels", inBrowser, async (t) => {
  const { page, corner, events, focus, settle, html } = await openPage(t, { host: true });
  const start = await corner("a");
  const clean = await html();
  await focus("a");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  near(await corner("a"), { x: start.x + 10, y: start.y + 50 }, "one step and a large one");
  assert.match(await page.evaluate(() => window.said()), /Alpha at .*Enter.*Escape/);
  await page.keyboard.press("Escape");
  unchanged(await html(), clean);
  assert.match(await page.evaluate(() => window.said()), /cancelled/);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await events(), []);
  await page.keyboard.press("Enter");
  await settle();
  near(await corner("a"), { x: start.x + 10, y: start.y + 10 }, "dropped");
  assert.equal((await events()).length, 1);
  assert.match(await page.evaluate(() => window.said()), /Alpha moved to/);
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("data-excaliplant-key")),
    "a",
    "focus stays for the next move",
  );
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Tab");
  await page.evaluate(() => new Promise((done) => setTimeout(done, 20)));
  assert.equal(await page.evaluate(() => scrollY), 0);
  near(await corner("a"), { x: start.x + 10, y: start.y + 10 }, "leaving it cancels");
  assert.equal((await events()).length, 1);
});

test("Enter that drops does not press a hook, and Enter alone does", inBrowser, async (t) => {
  const { page, events, focus } = await openPage(t, { hooks: true });
  await page.evaluate(() => {
    window.hooks = [];
    window.svg.addEventListener("excaliplant:hook", (e) => window.hooks.push(e.detail.type));
  });
  await focus("a");
  await page.evaluate(() => (window.hooks.length = 0));
  for (const key of ["Enter", " "]) {
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press(key);
  }
  assert.equal((await events()).length, 2);
  const types = await page.evaluate(() => [...window.hooks]);
  assert.ok(!types.some((type) => /click|press|activ/.test(type)), types.join());
  await page.keyboard.press("Enter");
  assert.ok((await page.evaluate(() => window.hooks.length)) > types.length);
});

test("a click still reaches hooks and links, a drag does not click", inBrowser, async (t) => {
  const data = {
    ...MAP,
    nodes: MAP.nodes.map((n) => (n.id === "b" ? { ...n, link: "https://example.org/" } : n)),
  };
  const { page, at, dragBy, events } = await openPage(t, { data, hooks: true });
  await page.evaluate(() => {
    window.hooks = 0;
    window.links = 0;
    window.svg.addEventListener("excaliplant:hook", (e) => {
      if (/click/.test(JSON.stringify(e.detail))) window.hooks++;
    });
    document.addEventListener("click", (e) => {
      if (e.composedPath().some((el) => el.localName === "a")) window.links++;
      e.preventDefault();
    });
  });
  const count = () => page.evaluate(() => [window.hooks, window.links]);
  const [a, whole] = [await at("a"), await at("b")];
  // Beside the label, which is not in the link.
  const b = { x: whole.left + 8, y: whole.top + 8 };
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  const [hooks, links] = await count();
  assert.ok(hooks > 0);
  assert.equal(links, 1);
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(b.x + 2, b.y + 2);
  await page.mouse.up();
  assert.equal((await count())[1], 2, "a hand that shakes still clicks");
  assert.deepEqual(await events(), []);
  const after = await count();
  await dragBy("b", 30, 60);
  // It ends where it began: still no click.
  await dragBy("b", 0, 0);
  assert.equal((await events()).length, 1);
  const p = await at("b");
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 30, p.y);
  await page.mouse.move(p.x, p.y);
  const clicks = await count();
  await page.mouse.up();
  assert.deepEqual(await count(), clicks);
  assert.equal((await events()).length, 1, "nothing moved, no event");
  assert.ok(clicks[0] > after[0], "only the click without movement");
});

test(
  "a listener may end, replace or update, and the click stays swallowed",
  inBrowser,
  async (t) => {
    for (const what of ["stop", "again", "destroy"]) {
      const { page, dragBy, events } = await openPage(t);
      await page.evaluate((what) => {
        window.clicks = 0;
        document.addEventListener("click", () => window.clicks++);
        window.svg.addEventListener("excaliplant:move", () => {
          if (what === "stop") window.stop();
          if (what === "again") window.kit.enableDrag(window.svg);
          if (what === "destroy") setTimeout(() => window.diagram.destroy());
        });
      }, what);
      await dragBy("a", 20, 50);
      assert.equal((await events()).length, 1, what);
      assert.equal(await page.evaluate(() => window.clicks), 0, what);
      await page.evaluate(() => new Promise((done) => setTimeout(done, 20)));
      const left = await page.evaluate(
        () =>
          document.querySelectorAll("[data-excaliplant-drag-layer], [visibility=hidden]").length +
          window.parts("a").filter((el) => el.hasAttribute("transform")).length,
      );
      assert.equal(left, 0, what);
    }
  },
);

test("Escape, blur and cleanup leave the SVG exactly as it was", inBrowser, async (t) => {
  const { page, html, grab, events } = await openPage(t, { hooks: true });
  const enabled = await html();
  const moved = async () => {
    const p = await grab("web");
    await page.mouse.move(p.x + 20, p.y + 60, { steps: 3 });
    assert.notEqual(await html(), enabled);
  };
  const settledHtml = async () => {
    await page.mouse.up();
    await page.mouse.move(890, 490);
    return html();
  };
  await moved();
  await page.keyboard.press("Escape");
  unchanged(await settledHtml(), enabled, "Escape");
  await moved();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  unchanged(await settledHtml(), enabled, "blur");
  await moved();
  await page.evaluate(() => window.stop());
  const stopped = await settledHtml();
  assert.deepEqual(await events(), []);
  const fresh = await page.evaluate(async () => {
    const box = document.createElement("div");
    document.body.append(box);
    const other = window.kit.mountDiagram(box, await window.renderDoc({}));
    const text = other.svg.outerHTML;
    other.destroy();
    return text;
  });
  unchanged(stopped, fresh, "cleanup");
  assert.equal(await page.evaluate(() => window.said()), null, "the status element is gone");
});

test(
  "preventDefault puts the element back, and so does a host that does nothing",
  inBrowser,
  async (t) => {
    const { page, corner, dragBy, html } = await openPage(t, { options: { hold: 1500 } });
    const start = await corner("a");
    const clean = await html();
    await dragBy("a", 30, 60);
    near(await corner("a"), { x: start.x + 30, y: start.y + 60 }, "it waits for the host");
    // A second drag starts from where it is shown.
    await dragBy("a", 10, 0);
    assert.deepEqual(
      await page.evaluate(() => window.events[1].previous),
      await page.evaluate(() => window.events[0].position),
    );
    await page.evaluate(() => new Promise((done) => setTimeout(done, 1700)));
    near(await corner("a"), start, "after the wait");
    await page.mouse.move(890, 490);
    unchanged(await html(), clean);
    await page.evaluate(() =>
      window.svg.addEventListener("excaliplant:move", (e) => e.preventDefault()),
    );
    await dragBy("a", 30, 60);
    near(await corner("a"), start, "prevented");
    await page.mouse.move(890, 490);
    unchanged(await html(), clean);
    assert.match(await page.evaluate(() => window.said()), /cannot be moved there/);
  },
);

test("the diagram never jumps back while the host renders", inBrowser, async (t) => {
  const { page, corner, dragBy, settle } = await openPage(t, { host: true });
  const start = await corner("a");
  await page.evaluate(() => {
    window.seen = [];
    const watch = () => {
      window.seen.push(window.corner("a").x);
      window.watching = requestAnimationFrame(watch);
    };
    window.record = watch;
  });
  await dragBy("a", 40, 60);
  await page.evaluate(() => window.record());
  // A second drop while the first one may still be rendering.
  await dragBy("a", 25, 0);
  await settle();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 60)));
  const seen = await page.evaluate(() => window.seen);
  assert.ok(Math.min(...seen) >= start.x + 39, `never back: ${Math.min(...seen)}, ${start.x}`);
  near(await corner("a"), { x: start.x + 65, y: start.y + 60 }, "end");
});

test(
  "an update that knows nothing of the drop does not move the node back",
  inBrowser,
  async (t) => {
    const { page, corner, dragBy } = await openPage(t, { still: true });
    const start = await corner("a");
    await dragBy("a", 30, 60);
    await page.evaluate(async () => window.diagram.update(window.renderDoc({ db: null })));
    near(await corner("a"), { x: start.x + 30, y: start.y + 60 }, "unrelated update");
    // The host decides on another place.
    await page.evaluate(async () => {
      const { x, y } = window.events[0].previous;
      await window.diagram.update(window.renderDoc({ a: { x: x + 5, y: y + 80 } }));
    });
    near(await corner("a"), { x: start.x + 5, y: start.y + 80 }, "the host has the last word");
  },
);

test("an update during a drag keeps the drag, and a removed node ends it", inBrowser, async (t) => {
  const { page, corner, grab, events } = await openPage(t);
  const start = await corner("a");
  const p = await grab("a");
  await page.mouse.move(p.x + 20, p.y + 50, { steps: 3 });
  await page.evaluate(async () => {
    const { x, y } = { x: 300, y: 200 };
    await window.diagram.update(window.renderDoc({ b: { x, y } }));
  });
  near(await corner("a"), { x: start.x + 20, y: start.y + 50 }, "after the update");
  await page.mouse.move(p.x + 30, p.y + 55, { steps: 2 });
  near(await corner("a"), { x: start.x + 30, y: start.y + 55 }, "and further");
  await page.evaluate(() => {
    const doc = { type: "excalidraw", elements: [] };
    return window.diagram.update(doc);
  });
  assert.match(await page.evaluate(() => window.said()), /gone/);
  await page.mouse.up();
  assert.deepEqual(await events(), []);
  assert.equal(
    await page.evaluate(() => document.querySelectorAll("[data-excaliplant-drag-layer]").length),
    0,
  );
});

test("grid: the corner snaps, and keys go from line to line", inBrowser, async (t) => {
  const { page, dragBy, events, focus } = await openPage(t, { options: { grid: 20 } });
  await dragBy("a", 33, 47);
  await focus("a");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await focus("db");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  const [first, second, third] = await events();
  assert.equal(Math.abs(first.position.x % 20), 0);
  assert.equal(Math.abs(first.position.y % 20), 0);
  assert.deepEqual(second.position, { x: first.position.x + 20, y: first.position.y });
  assert.equal(Math.abs(third.position.x % 20), 0);
  assert.ok(third.previous.x - third.position.x <= 20 && third.position.x < third.previous.x);
  assert.equal(third.position.y, third.previous.y);
});

test("canMove filters, and a fixed node takes its group along", inBrowser, async (t) => {
  const { page, dragBy, events, html } = await openPage(t, { enable: false });
  const clean = await html();
  await page.evaluate(() => {
    window.asked = new Map();
    window.stop = window.kit.enableDrag(window.svg, {
      canMove: (id, kind) => (window.asked.set(id, kind), kind === "group"),
    });
  });
  assert.deepEqual(await page.evaluate(() => Object.fromEntries(window.asked)), {
    a: "node",
    b: "node",
    dc: "group",
    web: "node",
    db: "node",
  });
  await dragBy("a", 30, 30);
  assert.deepEqual(await events(), []);
  await dragBy("web", 30, 30);
  assert.deepEqual(
    (await events()).map((e) => e.id),
    ["dc"],
  );
  assert.equal(await page.evaluate(() => window.parts("a")[0].hasAttribute("tabindex")), false);
  await page.evaluate(() => window.stop());
  await page.mouse.move(890, 490);
  unchanged(await html(), clean);
});

test("a canMove that throws refuses and is reported once", inBrowser, async (t) => {
  const { page, dragBy, events } = await openPage(t, { enable: false, errorsExpected: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => {
    window.kit.enableDrag(window.svg, {
      canMove: () => {
        throw new Error("host is wrong");
      },
    });
  });
  await dragBy("a", 30, 30);
  assert.deepEqual(await events(), []);
  assert.deepEqual(errors, ["host is wrong"]);
});

test("status symbols, badges and a highlighted path follow", inBrowser, async (t) => {
  const data = {
    ...MAP,
    nodes: MAP.nodes.map((n) =>
      n.id === "a" ? { ...n, status: { state: "ok" }, badges: ["v2"] } : n,
    ),
  };
  const { page, grab, html, at } = await openPage(t, {
    data,
    theme: "dark",
    render: { liveStatus: true },
  });
  await page.evaluate(() => {
    window.kit.highlightPath(window.svg, { nodes: ["a", "b"], states: { a: "ok", b: "failed" } });
    // Twice, because the first time adds attributes in another order.
    for (const state of ["error", "ok", "error"]) window.kit.setStatus(window.svg, "a", { state });
  });
  const clean = await html();
  const places = () =>
    page.evaluate(() => {
      const pick = (selector) =>
        [...window.svg.querySelectorAll(selector)]
          .map((el) => {
            const { x, y, width } = el.getBoundingClientRect();
            return { x, y, width };
          })
          .filter(({ width }) => width > 0);
      return {
        live: pick('[data-excaliplant-live-status][data-excaliplant-key="a"]'),
        marks: pick('[data-excaliplant-mark="badge"][data-excaliplant-key="a"]'),
        path: pick('[data-excaliplant-path-node="a"]'),
        other: pick('[data-excaliplant-path-node="b"]'),
      };
    });
  const before = await places();
  assert.ok(before.live.length && before.marks.length && before.path.length);
  const p = await grab("a");
  await page.mouse.move(p.x + 25, p.y + 110, { steps: 4 });
  const during = await places();
  for (const kind of ["live", "marks", "path"])
    before[kind].forEach((was, i) =>
      near(during[kind][i], { x: was.x + 25, y: was.y + 110 }, `${kind} ${i}`),
    );
  const line = await page.evaluate(
    () =>
      [...window.svg.querySelectorAll("[data-excaliplant-drag-edge] > path")].filter(
        (el) => el.getAttribute("visibility") !== "hidden" && el.getAttribute("stroke") !== "none",
      ).length,
  );
  assert.ok(line >= 3, `the line, its head and its highlight: ${line}`);
  before.other.forEach((was, i) => near(during.other[i], was, `other ${i}`));
  await picture(page, "path-status-dark");
  // A symbol that arrives now belongs to the moved node too.
  await page.evaluate(() => window.kit.setStatus(window.svg, "a", { state: "ok" }));
  const late = (await places()).live[0];
  near(late, { x: before.live[0].x + 25, y: before.live[0].y + 110 }, "late", 3);
  await page.evaluate(() => window.kit.setStatus(window.svg, "a", { state: "error" }));
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.mouse.move(890, 490);
  unchanged(await html(), clean);
  assert.ok((await at("a")).left >= 0);
});

test("a child dropped before its group was drawn does not jump back", inBrowser, async (t) => {
  const { page, at, corner, dragBy } = await openPage(t, { still: true });
  const start = await corner("web");
  const r = await at("dc");
  await page.mouse.move(r.left + 7, r.bottom - 7);
  await page.mouse.down();
  await page.mouse.move(r.left + 67, r.bottom + 43, { steps: 4 });
  await page.mouse.up();
  await dragBy("web", 0, 70);
  const dropped = { x: start.x + 60, y: start.y + 120 };
  near(await corner("web"), dropped, "before the host has drawn anything");
  const update = (count) =>
    page.evaluate(async (count) => {
      const all = window.events.slice(0, count).map(({ positions }) => positions);
      await window.diagram.update(window.renderDoc(Object.assign({}, ...all)));
    }, count);
  await update(1);
  near(await corner("web"), dropped, "after the update with the group only");
  await update(2);
  near(await corner("web"), dropped, "after both");
});

test("other mouse buttons do not end a drag, and the left one drops", inBrowser, async (t) => {
  const { page, corner, grab, events } = await openPage(t);
  await page.evaluate(() => {
    window.menus = 0;
    window.clicks = 0;
    addEventListener("contextmenu", (e) => (window.menus += e.defaultPrevented ? 0 : 1));
    addEventListener("click", () => window.clicks++);
  });
  const start = await corner("a");
  const p = await grab("a");
  await page.mouse.move(p.x + 20, p.y + 40, { steps: 3 });
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  assert.deepEqual(await events(), [], "still dragging");
  await page.mouse.move(p.x + 30, p.y + 60, { steps: 3 });
  near(await corner("a"), { x: start.x + 30, y: start.y + 60 }, "it goes on");
  await page.mouse.down({ button: "right" });
  await page.mouse.up();
  assert.equal((await events()).length, 1, "dropped while the right button is down");
  await page.mouse.move(p.x + 60, p.y + 90, { steps: 3 });
  await page.mouse.up({ button: "right" });
  near(await corner("a"), { x: start.x + 30, y: start.y + 60 }, "it stays there");
  assert.equal((await events()).length, 1);
  assert.equal(await page.evaluate(() => window.menus), 0);
  assert.equal(await page.evaluate(() => window.clicks), 0);
});

/** A host that collapses groups and moves elements, with the features enabled in either order. */
async function collapsible(t, { dragFirst = false, ...options } = {}) {
  const kit = await openPage(t, { enable: false, render: { collapsible: true }, ...options });
  await kit.page.evaluate((dragFirst) => {
    window.toggles = [];
    window.collapsed = new Set();
    window.redraw = () => {
      window.work = window.diagram.update(window.renderDoc(window.stored, [...window.collapsed]));
      return window.work;
    };
    window.svg.addEventListener("excaliplant:toggle-group", ({ detail }) => {
      window.toggles.push(`${detail.collapsed ? "-" : "+"}${detail.id}`);
      if (detail.collapsed) window.collapsed.add(detail.id);
      else window.collapsed.delete(detail.id);
      window.redraw();
    });
    window.svg.addEventListener("excaliplant:move", ({ detail }) => {
      window.stored = { ...window.stored, ...detail.positions };
      window.redraw();
    });
    const features = [window.kit.enableGroups, window.kit.enableDrag];
    for (const enable of dragFirst ? features.reverse() : features) enable(window.svg);
    window.toggle = (id) =>
      window.all(id).find((el) => el.matches('[data-excaliplant-mark="toggle"][tabindex]'));
  }, dragFirst);
  const control = (id) =>
    kit.page.evaluate((id) => {
      const { x, y, width, height } = window.toggle(id).getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, id);
  const toggles = () => kit.page.evaluate(() => window.toggles);
  return { ...kit, control, toggles };
}

test("the control of a group has the press and the keys for itself", inBrowser, async (t) => {
  for (const dragFirst of [false, true]) {
    const { page, events, settle, control, toggles } = await collapsible(t, { dragFirst });
    const c = await control("dc");
    assert.deepEqual(
      await page.evaluate(() => [
        window.toggle("dc").getAttribute("cursor"),
        window.toggle("dc").getAttribute("role"),
      ]),
      ["pointer", "button"],
    );
    // Beside the small control it reacts too.
    for (const off of [0, 9]) {
      await page.mouse.move(c.x - off, c.y);
      await page.mouse.down();
      await page.mouse.move(c.x + 60, c.y + 60, { steps: 4 });
      assert.equal(await page.evaluate(() => window.said() || null), null, "nothing moves");
      await page.mouse.up();
    }
    assert.deepEqual([await events(), await toggles()], [[], []]);
    await page.mouse.click(c.x, c.y);
    await settle();
    await page.evaluate(() => window.toggle("dc").focus());
    for (const key of ["ArrowDown", "ArrowRight"]) await page.keyboard.press(key);
    await page.keyboard.press("Enter");
    await settle();
    await page.keyboard.press(" ");
    await settle();
    assert.deepEqual([await events(), await toggles()], [[], ["-dc", "+dc", "-dc"]]);
    assert.equal(await page.evaluate(() => document.activeElement === window.toggle("dc")), true);
    // The collapsed group itself has a tab stop too, and moves with its control.
    const before = await control("dc");
    await page.evaluate(() =>
      window
        .parts("dc")
        .find((el) => el.matches('[tabindex="0"]'))
        .focus(),
    );
    await page.keyboard.press("ArrowDown");
    const during = await control("dc");
    near(during, { x: before.x, y: before.y + 10 }, "the control goes along");
    await page.keyboard.press("Enter");
    await settle();
    assert.deepEqual(
      (await events()).map(({ id, kind }) => [id, kind]),
      [["dc", "group"]],
    );
  }
});

test("touch: the control of a group never starts a drag", inBrowser, async (t) => {
  for (const dragFirst of [false, true]) {
    const { page, events, settle, control, toggles } = await collapsible(t, {
      dragFirst,
      touch: true,
    });
    const touch = await touchScreen(page);
    const c = await control("dc");
    await touch.swipe(c, { x: c.x + 60, y: c.y + 60 });
    assert.deepEqual([await events(), await toggles()], [[], []]);
    await touch.tap(c);
    await settle();
    assert.deepEqual([await events(), await toggles()], [[], ["-dc"]]);
  }
});

test("a collapsed group takes the positions of its content along", inBrowser, async (t) => {
  const data = {
    ...MAP,
    nodes: [
      ...MAP.nodes,
      { id: "rack", label: "Rack", shape: "package", parent: "dc" },
      { id: "nas", label: "NAS", parent: "rack" },
    ],
  };
  const { page, corner, events, settle, control, dragBy } = await collapsible(t, { data });
  const press = async (id) => {
    const c = await control(id);
    await page.mouse.click(c.x, c.y);
    await settle();
  };
  const place = (id) =>
    page.evaluate((id) => {
      const el = window.parts(id).find((one) => one.dataset.excaliplantPosition);
      const [x, y] = el.dataset.excaliplantPosition.split(" ").map(Number);
      return { x, y };
    }, id);
  const inside = async () => {
    const dc = await place("dc");
    const out = [];
    for (const id of ["web", "rack", "nas"]) {
      const at = await place(id);
      out.push([id, Math.round(at.x - dc.x), Math.round(at.y - dc.y)]);
    }
    return out;
  };
  for (const [id, dy] of [
    ["web", 40],
    ["nas", 50],
  ]) {
    await dragBy(id, 10, dy);
    await settle();
  }
  const before = await inside();
  // The inner group first, then the outer one with it.
  await press("rack");
  await press("dc");
  // Twice, the second time before the host has drawn the first.
  await dragBy("dc", 60, 90);
  await dragBy("dc", 40, 60);
  await settle();
  const last = (await events()).at(-1);
  assert.deepEqual(Object.keys(last.positions).sort(), ["dc", "nas", "web"]);
  const shown = await corner("dc");
  await press("dc");
  await press("rack");
  assert.deepEqual(await inside(), before);
  const dc = await place("dc");
  assert.deepEqual(dc, last.position);
  assert.ok(shown);

  // A visible group takes along what a collapsed one inside hides.
  await press("rack");
  const box = await place("rack");
  await page.evaluate(() =>
    window
      .parts("dc")
      .find((el) => el.matches('[tabindex="0"]'))
      .focus(),
  );
  for (const key of ["ArrowDown", "ArrowRight", "Enter"]) await page.keyboard.press(key);
  await settle();
  const moved = await place("rack");
  assert.deepEqual([moved.x - box.x, moved.y - box.y].map(Math.round), [10, 10]);
  await press("rack");
  assert.deepEqual(await inside(), before);
});

test("the animation of a highlighted path goes on during a drag", inBrowser, async (t) => {
  const { page, grab } = await openPage(t);
  await page.evaluate(() =>
    window.kit.highlightPath(window.svg, { nodes: ["a", "b"] }, { flow: true }),
  );
  const p = await grab("a");
  await page.mouse.move(p.x + 10, p.y + 20, { steps: 2 });
  await page.evaluate(() => {
    const [first] = document
      .getAnimations()
      .filter(({ effect }) => effect.target.closest("[data-excaliplant-drag-edge]"));
    window.flowing = first;
    first.currentTime = 700;
    window.before = window.flowing.effect.target.getAttribute("d");
  });
  await page.mouse.move(p.x + 40, p.y + 60, { steps: 4 });
  const out = await page.evaluate(() => {
    const line = window.flowing.effect.target;
    return {
      connected: line.isConnected,
      time: window.flowing.currentTime,
      changed: line.getAttribute("d") !== window.before,
    };
  });
  assert.ok(out.connected && out.changed && out.time >= 700, JSON.stringify(out));
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("a host may zoom during a drag", inBrowser, async (t) => {
  const { page, grab, events } = await openPage(t);
  const p = await grab("a");
  const grip = () =>
    page.evaluate((p) => {
      // Where the pointer is on the element, in its own coordinates.
      const el = window.parts("a")[0];
      const at = new DOMPoint(p.x + 20, p.y + 30).matrixTransform(el.getScreenCTM().inverse());
      return { x: at.x, y: at.y };
    }, p);
  await page.mouse.move(p.x + 20, p.y + 30, { steps: 3 });
  const before = await grip();
  await page.evaluate(async () => {
    window.svg.setAttribute("viewBox", "-60 -40 500 300");
    await new Promise((done) => setTimeout(done));
  });
  near(await grip(), before, "without a movement of the pointer");
  await page.mouse.up();
  assert.equal((await events()).length, 1);
});

test("a node refused at the start of a drag takes its group along", inBrowser, async (t) => {
  const { page, dragBy, events } = await openPage(t, { enable: false });
  await page.evaluate(() => {
    window.locked = false;
    window.stop = window.kit.enableDrag(window.svg, {
      canMove: (id, kind) => !window.locked || kind === "group",
    });
    window.locked = true;
  });
  await dragBy("web", 20, 30);
  await dragBy("a", 20, 30);
  const all = await events();
  assert.deepEqual(
    all.map((e) => e.id),
    ["dc"],
  );
  assert.deepEqual(all[0].position, { x: all[0].previous.x + 20, y: all[0].previous.y + 30 });
});

test("what is dragged lies above everything, and keeps the focus", inBrowser, async (t) => {
  const { page, focus, html, at } = await openPage(t, { hooks: true });
  const [b, web] = [await at("b"), await at("web")];
  await focus("a");
  const clean = await html();
  const colorAt = async (p) => {
    const shot = await page.screenshot({ clip: { x: p.x, y: p.y, width: 1, height: 1 } });
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data].join();
    }, shot.toString("base64"));
  };
  // The outline of the later node, which the filled one has to cover.
  await page.evaluate(() => {
    for (const path of window.parts("b")[0].querySelectorAll("path"))
      if (path.getAttribute("fill") !== "none") {
        path.fillBefore = path.getAttribute("fill");
        path.setAttribute("fill", "#ff0000");
      }
  });
  const inside = { x: b.left + 6, y: b.top + 6 };
  assert.equal(await colorAt(inside), "255,0,0,255");
  const a = await at("a");
  const steps = Math.round((b.left - a.left) / 10);
  for (let i = 0; i < steps; i++) await page.keyboard.press("ArrowRight");
  assert.notEqual(await colorAt(inside), "255,0,0,255", "the dragged node covers it");
  const out = await page.evaluate(() => {
    const layer = window.svg.querySelector("[data-excaliplant-drag-layer]");
    const copies = [...layer.firstElementChild.querySelectorAll("*")];
    return {
      copies: copies.length,
      named: copies.filter((el) =>
        [...el.attributes].some(({ name }) => /^(id|role|tabindex|href|aria-|data-)/.test(name)),
      ).length,
      hidden: window.parts("a").every((el) => getComputedStyle(el).opacity === "0"),
      focus: document.activeElement.getAttribute("data-excaliplant-key"),
    };
  });
  assert.ok(out.copies > 0);
  assert.equal(out.named, 0);
  assert.ok(out.hidden);
  assert.equal(out.focus, "a");
  // An update draws the copies again.
  await page.evaluate(() => window.diagram.update(window.renderDoc({ db: null })));
  assert.notEqual(await colorAt(inside), "255,0,0,255", "also after an update");
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    for (const path of window.parts("b")[0].querySelectorAll("path"))
      if (path.fillBefore) path.setAttribute("fill", path.fillBefore);
  });
  unchanged(await html(), clean);
  assert.ok(web.left > 0);
});

test("the documented hosts survive renders that end out of order", inBrowser, async (t) => {
  const { page } = await openPage(t, { enable: false });
  const readme = examplesOf("../docs/README.template.md").find((code) =>
    code.includes("excaliplant:move"),
  );
  const main = DOCUMENTED.find((code) => code.includes("mountDiagram("));
  for (const [name, code] of Object.entries({ main, readme })) {
    const out = await page.evaluate(
      async ({ code, readme }) => {
        document.body.innerHTML = '<div id="map"></div>';
        const asked = [];
        const wait = (ms) => new Promise((done) => setTimeout(done, ms));
        // The first move takes long, the second one is fast.
        const delays = [0, 250, 20, 20];
        const render = async (_, options = {}) => {
          const call = asked.length;
          asked.push(structuredClone(options));
          const excalidraw = await window.renderDoc(options.positions ?? {});
          await wait(delays[call]);
          return { excalidraw, layout: `layout ${call}` };
        };
        const first = await render(null);
        const start = readme
          ? "const result = first; const source = null;" +
            'const diagram = kit.mountDiagram(document.querySelector("#map"), first);'
          : "";
        if (!readme) asked.length = 0;
        const body = code.replace(/^import .*$/gm, "");
        const Run = Object.getPrototypeOf(async () => {}).constructor;
        const names = ["kit", "first", "render", "renderGraph", "mountDiagram", "enableDrag"];
        const { kit } = window;
        const run = new Run(
          ...(readme ? names : names.filter((n) => n !== "first")),
          `${start}${body}; return { diagram, state: () => ({ positions, layout }) };`,
        );
        const values = { kit, first, render, renderGraph: render, ...kit };
        const { diagram, state } = await run(
          ...(readme ? names : names.filter((n) => n !== "first")).map((n) => values[n]),
        );
        const place = (id) =>
          diagram.svg
            .querySelector(`[data-excaliplant-key="${id}"][data-excaliplant-position]`)
            .getAttribute("data-excaliplant-position");
        const move = async (id, key) => {
          const el = diagram.svg.querySelector(`[data-excaliplant-key="${id}"][tabindex]`);
          for (const k of [key, "Enter"])
            el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
          await wait(60);
        };
        const before = { a: place("a"), b: place("b") };
        await move("a", "ArrowDown");
        await move("b", "ArrowUp");
        await wait(400);
        const after = { a: place("a"), b: place("b") };
        const then = state();
        await move("a", "ArrowDown");
        await wait(100);
        const last = asked.at(-1);
        diagram.destroy();
        return { before, after, then, last };
      },
      { code, readme: name === "readme" },
    );
    const at = ({ x, y }) => `${x} ${y}`;
    assert.notEqual(out.after.a, out.before.a, name);
    assert.notEqual(out.after.b, out.before.b, name);
    assert.equal(out.after.a, at(out.then.positions.a), name);
    assert.equal(out.after.b, at(out.then.positions.b), name);
    assert.equal(out.then.layout, "layout 2", `${name}: the layout of what is shown`);
    assert.equal(out.last.previousLayout, "layout 2", name);
  }
});

test(
  "destroy() ends a drag, and a diagram without places has nothing to move",
  inBrowser,
  async (t) => {
    const { page, grab, events } = await openPage(t);
    const p = await grab("a");
    await page.mouse.move(p.x + 20, p.y + 40, { steps: 3 });
    await page.evaluate(() => window.diagram.destroy());
    await page.mouse.up();
    assert.deepEqual(await events(), []);
    assert.equal(await page.evaluate(() => window.said()), null);
    const out = await page.evaluate(() => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.innerHTML =
        '<g><g data-excaliplant-kind="node" data-excaliplant-key="x"><rect width="80" height="40"/></g></g>';
      document.body.append(svg);
      const before = svg.outerHTML;
      window.kit.enableDrag(svg);
      const errors = [];
      for (const [target, options] of [
        [document.body],
        [svg, { grid: 0 }],
        [svg, { grid: NaN }],
        [svg, { grid: "8" }],
        [svg, { canMove: true }],
        [svg, { hold: -1 }],
        [svg, { hold: Infinity }],
        [svg, 5],
      ]) {
        try {
          window.kit.enableDrag(target, options);
        } catch (error) {
          errors.push(error.name);
        }
      }
      return { same: svg.outerHTML === before, errors };
    });
    assert.ok(out.same);
    assert.deepEqual(out.errors, Array(8).fill("TypeError"));
  },
);

test("switching between connect and drag leaves nothing behind", inBrowser, async (t) => {
  const { page, dragBy, events, html, at } = await openPage(t, { enable: false, hooks: true });
  const clean = await html();
  const out = [];
  await page.evaluate(() => {
    window.pairs = 0;
    window.svg.addEventListener("excaliplant:connect", () => window.pairs++);
    window.svg.addEventListener("excaliplant:move", (e) => e.preventDefault());
  });
  for (const mode of ["enableDrag", "enableConnect", "enableDrag"]) {
    await page.evaluate((mode) => (window.stop = window.kit[mode](window.svg)), mode);
    const [a, b] = [await at("a"), await at("b")];
    await dragBy("a", b.x - a.x, b.y - a.y);
    await page.evaluate(() => window.stop());
    await page.mouse.move(890, 490);
    out.push(await page.evaluate(() => [window.events.length, window.pairs]));
    unchanged(await html(), clean, mode);
  }
  assert.deepEqual(out, [
    [1, 0],
    [1, 1],
    [2, 1],
  ]);
  assert.equal((await events()).length, 2);
});

test("a host that pans on mouse or pointer presses leaves nodes alone", inBrowser, async (t) => {
  const { page, dragBy, at } = await openPage(t);
  await page.evaluate(() => {
    window.pans = [];
    window.svg.addEventListener("pointerdown", (e) => {
      if (!e.defaultPrevented) window.pans.push("pointer");
    });
    window.svg.addEventListener("mousedown", () => window.pans.push("mouse"));
  });
  await dragBy("a", 20, 40);
  assert.deepEqual(await page.evaluate(() => window.pans), []);
  await page.mouse.move(2, 2);
  await page.mouse.down();
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.pans), ["pointer", "mouse"]);
  assert.ok(await at("a"));
});

test("cleanup keeps the focus on a node until it leaves", inBrowser, async (t) => {
  const { page, html } = await openPage(t, { enable: false });
  const clean = await html();
  const out = await page.evaluate(() => {
    const focused = [];
    const node = () => window.svg.querySelector('[data-excaliplant-key="a"][tabindex]');
    let held;
    for (const mode of ["enableDrag", "enableDrag", "enableConnect", "enableDrag"]) {
      const stop = window.kit[mode](window.svg);
      held ??= node();
      if (!focused.length) held.focus();
      stop();
      focused.push([document.activeElement === held, held.getAttribute("tabindex")]);
    }
    held.blur();
    return focused;
  });
  assert.deepEqual(out, Array(4).fill([true, "0"]));
  unchanged(await html(), clean);
});

test("1000 nodes move smoothly", inBrowser, async (t) => {
  const nodes = [];
  const edges = [];
  for (let g = 0; g < 40; g++) {
    nodes.push({ id: `g${g}`, label: `Group ${g}`, shape: "package" });
    for (let n = 0; n < 25; n++) {
      nodes.push({ id: `n${g}-${n}`, label: `Node ${n}`, parent: `g${g}` });
      if (n) edges.push({ from: `n${g}-${n - 1}`, to: `n${g}-${n}`, endHead: "arrow" });
    }
    if (g) edges.push({ from: `n${g - 1}-0`, to: `n${g}-0`, endHead: "arrow" });
  }
  // A group with 100 elements.
  nodes.push({ id: "big", label: "Big", shape: "package" });
  for (let n = 0; n < 99; n++) nodes.push({ id: `b${n}`, label: `Node ${n}`, parent: "big" });
  const { page, events } = await openPage(t, { data: { version: 1, nodes, edges } });
  const measure = (id) =>
    page.evaluate((id) => {
      const { svg } = window;
      const r = window.corner(id);
      const send = (target, type, x, y) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            isPrimary: true,
            pointerId: 7,
            pointerType: "mouse",
            button: type === "pointermove" ? -1 : 0,
            buttons: type === "pointerup" ? 0 : 1,
            clientX: x,
            clientY: y,
          }),
        );
      const time = (run) => {
        const start = performance.now();
        run();
        return performance.now() - start;
      };
      scrollBy(r.x - 200, r.y - 200);
      const { x, y } = window.corner(id);
      const down = time(() => send(svg, "pointerdown", x + 5, y + 5));
      const first = time(() => send(svg, "pointermove", x + 25, y + 5));
      const moves = [];
      for (let i = 0; i < 60; i++)
        moves.push(time(() => send(svg, "pointermove", x + 25 + i, y + 5 + i)));
      const up = time(() => send(svg, "pointerup", x + 84, y + 64));
      moves.sort((a, b) => a - b);
      return { down, first, median: moves[30], slowest: moves[59], up };
    }, id);
  for (const id of ["n20-10", "g20", "big"]) {
    const out = await measure(id);
    t.diagnostic(
      `${id}: ${Object.entries(out)
        .map(([key, ms]) => `${key} ${ms.toFixed(2)} ms`)
        .join(", ")}`,
    );
    assert.ok(out.median < 16, `${id}: ${out.median} ms per move`);
  }
  assert.deepEqual(
    (await events()).map((e) => e.id),
    ["n20-10", "g20", "big"],
  );
});

test("a tap on a link follows it", inBrowser, async (t) => {
  const data = {
    version: 1,
    nodes: [{ id: "a", label: "A long enough label", link: "https://example.org/there" }],
  };
  const { page, at, context } = await openPage(t, { data, touch: true });
  await context.route("https://example.org/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>arrived</p>" }),
  );
  const r = await at("a");
  const touch = await touchScreen(page);
  await touch.tap({ x: r.left + 6, y: r.top + 6 }).catch(() => {
    // The page goes away while the tap settles.
  });
  await page.waitForURL("https://example.org/there", { timeout: 5000 });
});
