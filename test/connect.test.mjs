// Connecting two objects with mouse, touch and keyboard, in a real browser.

import assert from "node:assert/strict";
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
    { from: "a", to: "b", endHead: "arrow" },
    { from: "web", to: "db" },
  ],
};

let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const result = await esbuild.build({
    stdin: {
      contents: `export * from ${file("../src/browser/live.mjs")};
        export * from ${file("../src/browser/connect.mjs")};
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

/**
 * A page with a mounted diagram. `window.events` collects the details of the
 * connect events that reach the document.
 * @param {import("node:test").TestContext} t
 */
async function openPage(
  t,
  {
    theme = "base",
    data = MAP,
    hooks = false,
    options,
    enable = true,
    touch = false,
    viewport = { width: 900, height: 500 },
    body = "<main></main>",
    errorsExpected = false,
    liveStatus = false,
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
  const result = await renderGraph(
    { ...data, nodes: data.nodes.map((n) => ({ ...n, ...(hooks && { hook: n.id }) })) },
    { theme, liveStatus },
  );
  await page.setContent(
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<body style="margin:0;background:${/dark/.test(theme) ? "#121212" : "#fff"}">${body}</body>`,
  );
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    ({ doc, enable, options }) => {
      window.events = [];
      document.addEventListener("excaliplant:connect", (e) => window.events.push({ ...e.detail }));
      window.diagram = window.kit.mountDiagram(document.querySelector("main"), doc);
      window.svg = window.diagram.svg;
      window.parts = (id) =>
        [...window.svg.querySelectorAll("[data-excaliplant-key]")].filter(
          (el) =>
            el.getAttribute("data-excaliplant-key") === id &&
            el.getAttribute("data-excaliplant-kind") !== "edge" &&
            !el.hasAttribute("data-excaliplant-mark"),
        );
      window.rect = (id) => {
        const boxes = window.parts(id).map((el) => el.getBoundingClientRect());
        const left = Math.min(...boxes.map((b) => b.left));
        const top = Math.min(...boxes.map((b) => b.top));
        const right = Math.max(...boxes.map((b) => b.right));
        const bottom = Math.max(...boxes.map((b) => b.bottom));
        return { left, top, right, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
      };
      window.control = (id) =>
        window.parts(id).flatMap((el) => {
          const link = el.parentElement.localName === "a" ? [el.parentElement] : [];
          return [...link, el, ...el.querySelectorAll("a, [tabindex]")].filter(
            (one) => one.matches('[tabindex="0"]') || one.localName === "a",
          );
        });
      window.frames = () =>
        [...window.svg.querySelectorAll("[data-excaliplant-connect-mark]")]
          .map(
            (el) =>
              `${el.getAttribute("data-excaliplant-connect-mark")}:${el.getAttribute("data-excaliplant-connect-id")}`,
          )
          .sort();
      window.preview = () =>
        window.svg
          .querySelector("[data-excaliplant-connect-preview]")
          ?.getAttribute("data-excaliplant-connect-preview") ?? null;
      window.layers = () => window.svg.querySelectorAll("[data-excaliplant-connect-layer]").length;
      window.said = () =>
        document.querySelector("[data-excaliplant-connect-status]")?.textContent ?? null;
      if (enable) window.stop = window.kit.enableConnect(window.svg, options);
    },
    { doc: result.excalidraw, enable, options },
  );
  const at = (id) => page.evaluate((key) => window.rect(key), id);
  /** A point of the group that no node in it covers. */
  const inGroup = async (id) => {
    const r = await at(id);
    return { x: r.left + 8, y: r.bottom - 8 };
  };
  const events = () => page.evaluate(() => window.events);
  const state = () =>
    page.evaluate(() => ({
      events: window.events,
      frames: window.frames(),
      preview: window.preview(),
      layers: window.layers(),
      said: window.said(),
    }));
  const drag = async (from, to, steps = 8) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps });
    await page.mouse.up();
  };
  const clickOn = async (id) => {
    const p = await at(id);
    await page.mouse.click(p.x, p.y);
  };
  return { page, context, result, at, inGroup, events, state, drag, clickOn };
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
    async swipe(from, to, { end = "touchEnd" } = {}) {
      await send("touchStart", [{ x: from.x, y: from.y }]);
      for (let i = 1; i <= 8; i++) {
        await send("touchMove", [
          { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 },
        ]);
      }
      await send(end, []);
      await settle();
    },
  };
}

const AB = [{ from: "a", to: "b" }];

test("dragging from one node to another sends one event", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t);
  const [a, b] = [await at("a"), await at("b")];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  const during = await state();
  assert.deepEqual(during.events, [], "nothing before the button is released");
  assert.equal(during.preview, "valid");
  assert.ok(during.frames.includes("source:a") && during.frames.includes("target:b"));
  assert.ok(during.frames.includes("valid:web") && !during.frames.includes("valid:a"));
  await page.mouse.up();
  const done = await state();
  assert.deepEqual(done.events, AB);
  assert.equal(done.layers, 0, "no preview or marks are left");
  assert.match(done.said, /Alpha.*Beta.*requested/);
});

test("clicking the first and then the second sends one event", inBrowser, async (t) => {
  const { page, at, state, clickOn } = await openPage(t);
  await clickOn("a");
  const picked = await state();
  assert.deepEqual(picked.events, []);
  assert.ok(picked.frames.includes("source:a"));
  assert.match(picked.said, /Alpha/);
  const b = await at("b");
  await page.mouse.move(b.x, b.y, { steps: 4 });
  assert.equal((await state()).preview, "valid", "the preview follows the pointer");
  await clickOn("b");
  const done = await state();
  assert.deepEqual(done.events, AB);
  assert.equal(done.layers, 0);
});

test("Enter or Space picks the first and then the second", inBrowser, async (t) => {
  const { page, state } = await openPage(t);
  for (const key of ["Enter", "Space"]) {
    await page.evaluate(() => {
      window.events.length = 0;
      window.control("a")[0].focus();
    });
    await page.keyboard.press(key);
    assert.ok((await state()).frames.includes("source:a"), key);
    await page.evaluate(() => window.control("b")[0].focus());
    const over = await state();
    assert.equal(over.preview, "valid", `${key}: the preview goes to the focused node`);
    assert.ok(over.frames.includes("target:b"));
    await page.keyboard.press(key);
    const done = await state();
    assert.deepEqual(done.events, AB, key);
    assert.equal(done.frames.filter((f) => !f.startsWith("focus:")).length, 0);
  }
});

test("Tab reaches every node and group once, with a visible focus", inBrowser, async (t) => {
  const { page } = await openPage(t);
  const seen = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    seen.push(
      await page.evaluate(() => ({
        key: document.activeElement.getAttribute("data-excaliplant-key"),
        label: document.activeElement.getAttribute("aria-label"),
        role: document.activeElement.getAttribute("role"),
        focus: window.frames().filter((f) => f.startsWith("focus:")),
      })),
    );
  }
  assert.deepEqual(seen.map((s) => s.key).sort(), ["a", "b", "db", "dc", "web"]);
  assert.equal(
    await page.evaluate(() => window.svg.matches("[tabindex]") || window.svg.tabIndex >= 0),
    false,
    "the SVG itself is no tab stop",
  );
  for (const s of seen) {
    assert.equal(s.role, "button");
    assert.deepEqual(s.focus, [`focus:${s.key}`]);
  }
  assert.equal(seen.find((s) => s.key === "dc").label, "Server room");
});

test("touch: tap and tap, and drag, send one event each", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t, { touch: true });
  const touch = await touchScreen(page);
  const [a, b] = [await at("a"), await at("b")];
  await page.evaluate(() => {
    window.clicks = 0;
    addEventListener("click", () => window.clicks++, true);
  });
  await touch.tap(a);
  assert.ok((await state()).frames.includes("source:a"), "one tap picks, it is not counted twice");
  await touch.tap(b);
  assert.deepEqual((await state()).events, AB);
  await page.evaluate(() => (window.events.length = 0));
  await touch.swipe(a, b);
  const done = await state();
  assert.deepEqual(done.events, AB);
  assert.equal(done.layers, 0);
  assert.equal(await page.evaluate(() => window.clicks), 0, "no compatibility click on a node");
});

test("touch scrolls the page from the background but not from a node", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t, {
    touch: true,
    viewport: { width: 700, height: 400 },
    body: '<main></main><div style="height:2000px"></div>',
  });
  const touch = await touchScreen(page);
  const style = () => page.evaluate(() => window.svg.outerHTML);
  const before = await style();
  const a = await at("a");
  await touch.swipe(a, { x: a.x, y: a.y - 80 });
  assert.equal(await page.evaluate(() => scrollY), 0, "a drag from a node does not scroll");
  const background = await page.evaluate(() => {
    const r = window.svg.getBoundingClientRect();
    return { x: r.right - 6, y: r.bottom - 6 };
  });
  await touch.swipe(background, { x: background.x, y: background.y - 80 });
  assert.ok((await page.evaluate(() => scrollY)) > 20, "the background scrolls the page");
  assert.deepEqual((await state()).events, []);
  await page.evaluate(() => window.stop());
  await page.evaluate(() => scrollTo(0, 0));
  const again = await at("a");
  await touch.swipe(again, { x: again.x, y: again.y - 80 });
  assert.ok((await page.evaluate(() => scrollY)) > 20, "cleanup gives the gesture back");
  assert.equal((await style()).includes("touch-action"), before.includes("touch-action"));
});

test("touch: scrolling the background keeps the picked start", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t, {
    touch: true,
    viewport: { width: 700, height: 500 },
    body: '<div style="height:150px"></div><main></main><div style="height:2000px"></div>',
  });
  const touch = await touchScreen(page);
  await touch.tap(await at("a"));
  const background = await page.evaluate(() => {
    const r = window.svg.getBoundingClientRect();
    return { x: r.right - 6, y: r.bottom - 6 };
  });
  await touch.swipe(background, { x: background.x, y: background.y - 60 });
  assert.ok((await state()).frames.includes("source:a"));
  await touch.tap(await at("b"));
  assert.deepEqual((await state()).events, AB);
});

test("a cancelled touch removes the preview and sends nothing", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t, { touch: true });
  const touch = await touchScreen(page);
  await touch.swipe(await at("a"), await at("b"), { end: "touchCancel" });
  const out = await state();
  assert.deepEqual(out.events, []);
  assert.equal(out.layers, 0);
});

test("Escape, a background click, blur and lost capture cancel", inBrowser, async (t) => {
  const { page, at, state, clickOn } = await openPage(t);
  const [a, b] = [await at("a"), await at("b")];
  const cancelled = async (how) => {
    const out = await state();
    assert.deepEqual(out.events, [], how);
    assert.equal(out.layers, 0, `${how}: nothing is left`);
    assert.match(out.said, /cancel/i, how);
  };
  const half = async () => {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    assert.equal((await state()).preview, "valid");
  };

  await clickOn("a");
  await page.keyboard.press("Escape");
  await cancelled("Escape after a click");

  await half();
  await page.keyboard.press("Escape");
  await cancelled("Escape during a drag");
  await page.mouse.up();
  await cancelled("releasing after Escape picks nothing");

  await clickOn("a");
  await page.mouse.click(3, 3);
  await cancelled("a click on the background");

  await half();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await cancelled("window blur");
  await page.mouse.up();
  await cancelled("releasing after blur");

  await half();
  await page.evaluate(() => {
    for (let id = 1; id < 10; id++) {
      if (window.svg.hasPointerCapture(id)) window.svg.releasePointerCapture(id);
    }
  });
  await page.mouse.move(b.x + 2, b.y);
  await cancelled("lost capture");
  await page.mouse.up();
  await cancelled("releasing after lost capture");

  // And it still works afterwards.
  await half();
  await page.mouse.up();
  assert.deepEqual((await state()).events, AB);
});

test("dropping on the background or outside the diagram sends nothing", inBrowser, async (t) => {
  const { at, drag, state } = await openPage(t);
  const a = await at("a");
  // Between the nodes and the group, and beside the diagram.
  for (const end of [
    { x: a.x, y: a.bottom + 20 },
    { x: 890, y: 490 },
  ]) {
    await drag(a, end);
    const out = await state();
    assert.deepEqual(out.events, []);
    assert.equal(out.layers, 0);
  }
});

test("only the primary button and the primary pointer count", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t);
  const a = await at("a");
  for (const button of ["right", "middle"]) {
    await page.mouse.click(a.x, a.y, { button });
    assert.equal((await state()).layers, 0, button);
  }
  await page.evaluate((p) => {
    const init = { bubbles: true, clientX: p.x, clientY: p.y, button: 0, pointerId: 7 };
    const target = document.elementFromPoint(p.x, p.y);
    target.dispatchEvent(new PointerEvent("pointerdown", { ...init, isPrimary: false }));
    target.dispatchEvent(new PointerEvent("pointerup", { ...init, isPrimary: false }));
  }, a);
  assert.equal((await state()).layers, 0, "a second finger does not pick");
});

test("a small movement is a click, and so is a drag back to the start", inBrowser, async (t) => {
  const { page, at, drag, state } = await openPage(t);
  const [a, b] = [await at("a"), await at("b")];
  await drag(a, { x: a.x + 3, y: a.y + 2 }, 2);
  assert.ok((await state()).frames.includes("source:a"), "jitter picks");
  await drag(a, { x: a.x + 3, y: a.y + 2 }, 2);
  assert.equal((await state()).layers, 0, "a second click on the start unpicks it");
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.move(a.x, a.y, { steps: 4 });
  await page.mouse.up();
  const out = await state();
  assert.deepEqual(out.events, []);
  assert.ok(out.frames.includes("source:a"), "back at the start it is a click");
  await drag(b, b, 1);
  assert.deepEqual((await state()).events, AB, "and a click connects the picked node");
});

test("refused pairs send nothing and are marked without colour alone", inBrowser, async (t) => {
  const { page, at, drag, state, clickOn } = await openPage(t, { enable: false });
  await page.evaluate(() => {
    window.asked = [];
    window.stop = window.kit.enableConnect(window.svg, {
      canConnect(from, to) {
        window.asked.push(`${from}>${to}`);
        return to !== "b";
      },
    });
  });
  const [a, b] = [await at("a"), await at("b")];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.move(b.x + 5, b.y + 3, { steps: 20 });
  const over = await state();
  assert.equal(over.preview, "refused");
  assert.ok(over.frames.includes("refused:b"));
  assert.ok(!over.frames.includes("valid:b") && over.frames.includes("valid:web"));
  const asked = await page.evaluate(() => window.asked);
  assert.equal(asked.filter((x) => x === "a>b").length, 1, "asked once, not for every move");
  const dash = await page.evaluate(() => {
    const read = (mark) =>
      window.svg
        .querySelector(`[data-excaliplant-connect-mark="${mark}"] rect:last-of-type`)
        ?.getAttribute("stroke-dasharray") ?? "solid";
    return { refused: read("refused"), valid: read("valid"), source: read("source") };
  });
  assert.equal(new Set(Object.values(dash)).size, 3, JSON.stringify(dash));
  await page.mouse.up();
  const after = await state();
  assert.deepEqual(after.events, []);
  assert.ok(after.frames.includes("source:a"), "the start stays for another try");
  assert.match(after.said, /Alpha cannot be connected to Beta/);
  await clickOn("b");
  assert.deepEqual((await state()).events, []);
  await page.evaluate(() => window.control("b")[0].focus());
  await page.keyboard.press("Enter");
  assert.deepEqual((await state()).events, []);
  await drag(await at("web"), await at("db"));
  assert.deepEqual((await state()).events, [{ from: "web", to: "db" }]);
});

test("canConnect is asked again right before the event", inBrowser, async (t) => {
  const { page, state, clickOn } = await openPage(t, { enable: false });
  await page.evaluate(() => {
    window.open = true;
    window.stop = window.kit.enableConnect(window.svg, { canConnect: () => window.open });
  });
  await clickOn("a");
  await page.evaluate(() => (window.open = false));
  await clickOn("b");
  const out = await state();
  assert.deepEqual(out.events, []);
  assert.ok(out.frames.includes("refused:b"));
});

test("a canConnect that throws or answers later refuses", inBrowser, async (t) => {
  for (const kind of ["throws", "promise"]) {
    const { page, state, clickOn } = await openPage(t, { enable: false, errorsExpected: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.evaluate((kind) => {
      window.stop = window.kit.enableConnect(window.svg, {
        canConnect() {
          if (kind === "promise") return Promise.reject(new Error("later"));
          throw new Error("broken rule");
        },
      });
    }, kind);
    await clickOn("a");
    await clickOn("b");
    const out = await state();
    assert.deepEqual(out.events, [], kind);
    assert.ok(!out.frames.some((f) => f.startsWith("valid:")), kind);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    assert.ok(errors.length >= 1 && errors.length <= 2, `${kind}: reported, not for every node`);
    assert.match(errors[0], kind === "promise" ? /promise/ : /broken rule/);
  }
});

test("self-connections are off by default and can be allowed", inBrowser, async (t) => {
  const { page, at, drag, state, clickOn } = await openPage(t);
  await clickOn("a");
  await clickOn("a");
  let out = await state();
  assert.deepEqual(out.events, []);
  assert.equal(out.layers, 0, "the second click unpicks");
  const a = await at("a");
  await drag(a, { x: a.x + 30, y: a.y + 5 });
  assert.deepEqual((await state()).events, [], "a drag within the node is no connection");

  await page.evaluate(() => {
    window.stop = window.kit.enableConnect(window.svg, { allowSelf: true });
  });
  await clickOn("a");
  out = await state();
  assert.ok(out.frames.includes("valid:a"));
  await clickOn("a");
  assert.deepEqual((await state()).events, [{ from: "a", to: "a" }]);
  await page.evaluate(() => (window.events.length = 0));
  await drag(a, { x: a.x + 30, y: a.y + 5 });
  assert.deepEqual((await state()).events, [{ from: "a", to: "a" }]);
});

test("a listener that calls preventDefault keeps the start picked", inBrowser, async (t) => {
  const { page, state, clickOn } = await openPage(t);
  await page.evaluate(() =>
    window.svg.addEventListener("excaliplant:connect", (e) => {
      window.cancelable = e.cancelable;
      e.preventDefault();
    }),
  );
  await clickOn("a");
  await clickOn("b");
  const out = await state();
  assert.equal(await page.evaluate(() => window.cancelable), true);
  assert.deepEqual(out.events, AB, "the event was sent once");
  assert.ok(out.frames.includes("source:a") && out.frames.includes("refused:b"));
  assert.match(out.said, /cannot be connected/);
});

test("the innermost node wins, the group only where no node is", inBrowser, async (t) => {
  const { page, at, inGroup, drag, state } = await openPage(t);
  const web = await at("web");
  // Inside the frame of the node, away from its label.
  await drag(await at("a"), { x: web.left + 6, y: web.top + 6 });
  assert.deepEqual((await state()).events, [{ from: "a", to: "web" }]);
  await page.evaluate(() => (window.events.length = 0));
  await drag(await at("a"), await inGroup("dc"));
  assert.deepEqual((await state()).events, [{ from: "a", to: "dc" }]);
  await page.evaluate(() => (window.events.length = 0));
  // A group also connects to a node that it contains.
  await drag(await inGroup("dc"), web);
  assert.deepEqual((await state()).events, [{ from: "dc", to: "web" }]);
});

test("an edge is not a target, also inside a group", inBrowser, async (t) => {
  const { page, at, drag, state } = await openPage(t);
  const [web, db] = [await at("web"), await at("db")];
  const between = { x: (web.right + db.left) / 2, y: web.y };
  const hit = await page.evaluate(
    (p) =>
      document.elementFromPoint(p.x, p.y)?.closest("[data-excaliplant-kind]")?.dataset
        .excaliplantKind,
    between,
  );
  assert.equal(hit, "edge");
  await drag(await at("a"), between);
  assert.deepEqual((await state()).events, []);
});

test(
  "clicks are for connecting while it is on, and hooks work after cleanup",
  inBrowser,
  async (t) => {
    const { page, state, clickOn } = await openPage(t, { hooks: true, enable: false });
    await page.evaluate(() => {
      window.hooked = [];
      window.svg.addEventListener("excaliplant:hook", (e) => {
        if (e.detail.type === "click") window.hooked.push(e.detail.id);
      });
      window.stop = window.kit.enableConnect(window.svg);
    });
    await clickOn("a");
    await clickOn("b");
    await page.evaluate(() => window.control("a")[0].focus());
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    assert.deepEqual(await page.evaluate(() => window.hooked), [], "no hook click");
    assert.deepEqual((await state()).events, AB);
    await page.evaluate(() => window.stop());
    await clickOn("a");
    await page.evaluate(() => window.control("b")[0].focus());
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.hooked), ["a", "b"]);
    assert.deepEqual((await state()).events, AB);
  },
);

test("links do not navigate while connecting, and do afterwards", inBrowser, async (t) => {
  const data = structuredClone(MAP);
  for (const n of data.nodes)
    if (n.id === "a" || n.id === "b") n.link = "https://example.invalid/x";
  const { page, at, state } = await openPage(t, { data });
  // The shape is the link, the label on it is not: aim beside the label.
  const clickOn = async (id) => {
    const r = await at(id);
    await page.mouse.click(r.left + 8, r.y);
  };
  assert.equal(
    await page.evaluate(() => {
      const r = window.rect("a");
      return Boolean(document.elementFromPoint(r.left + 8, r.y).closest("a"));
    }),
    true,
  );
  const requests = [];
  await page.route("https://example.invalid/**", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const linked = await page.evaluate(() => window.svg.querySelectorAll("a[href]").length);
  assert.ok(linked >= 2, "the nodes are links");
  assert.equal(
    await page.evaluate(() => window.parts("a").filter((el) => el.hasAttribute("tabindex")).length),
    0,
    "a link is a tab stop already",
  );
  await clickOn("a");
  await clickOn("b");
  await page.evaluate(() => window.control("a")[0].focus());
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  assert.deepEqual(requests, []);
  assert.deepEqual((await state()).events, AB);
  await page.evaluate(() => window.stop());
  await clickOn("a");
  await page.waitForTimeout(200);
  assert.equal(requests.length, 1);
});

test(
  "hooks keep their tab stops, names and roles, and cleanup restores all",
  inBrowser,
  async (t) => {
    const { page, clickOn } = await openPage(t, { hooks: true, enable: false });
    const snapshot = () =>
      page.evaluate(() => ({
        svg: window.svg.outerHTML,
        html: document.querySelector("main").childElementCount,
      }));
    await page.evaluate(() => {
      window.parts("b")[0].setAttribute("aria-label", "host label");
      // A part of the unhooked group that the host made focusable itself.
      window.parts("dc").forEach((el) => el.setAttribute("tabindex", "-1"));
    });
    const before = await snapshot();
    await page.evaluate(() => (window.stop = window.kit.enableConnect(window.svg)));
    const stops = await page.evaluate(() =>
      ["a", "b", "web", "db", "dc"].map((id) => ({
        id,
        stops: window
          .parts(id)
          .flatMap((el) => [el, ...el.querySelectorAll("a, [tabindex]")])
          .filter((el) => el.getAttribute("tabindex") === "0").length,
      })),
    );
    // The host took the group out of the tab order, which stays so.
    for (const { id, stops: n } of stops) assert.equal(n, id === "dc" ? 0 : 1, id);
    assert.equal(
      await page.evaluate(() => window.parts("b")[0].getAttribute("aria-label")),
      "host label",
    );
    await clickOn("a");
    await page.evaluate(() => window.stop());
    await page.evaluate(() => window.stop());
    // Without the hover state of the hook.
    await page.mouse.move(0, 0);
    const left = await snapshot();
    assert.deepEqual(left, before, "nothing is left behind");
  },
);

test("a second call replaces the first", inBrowser, async (t) => {
  const { page, state, clickOn } = await openPage(t);
  await clickOn("a");
  await page.evaluate(() => {
    const first = window.stop;
    window.stop = window.kit.enableConnect(window.svg);
    first();
  });
  assert.equal((await state()).layers, 0, "the pick of the first is gone");
  assert.equal(
    await page.evaluate(
      () => document.querySelectorAll("[data-excaliplant-connect-status]").length,
    ),
    1,
  );
  await clickOn("a");
  await clickOn("b");
  assert.deepEqual((await state()).events, AB, "one event, not two");
});

test(
  "a click without pointer events, as screen readers send it, counts once",
  inBrowser,
  async (t) => {
    const { page, state } = await openPage(t);
    const click = (id) =>
      page.evaluate((key) => {
        window.control(key)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }, id);
    await click("a");
    assert.ok((await state()).frames.includes("source:a"));
    await click("b");
    assert.deepEqual((await state()).events, AB);
  },
);

test("Escape while a node is pressed picks nothing on release", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t);
  const a = await at("a");
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal((await state()).layers, 0);
  await page.mouse.down();
  await page.mouse.up();
  assert.ok((await state()).frames.includes("source:a"), "the next click works");
});

test("a mouse chord during a drag cancels and picks nothing", inBrowser, async (t) => {
  const { page, at, state } = await openPage(t);
  const a = await at("a");
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.down({ button: "right" });
  await page.mouse.up();
  await page.mouse.up({ button: "right" });
  const out = await state();
  assert.deepEqual(out.events, []);
  assert.equal(out.layers, 0);
});

test("it works in a closed shadow root", inBrowser, async (t) => {
  const { page } = await openPage(t, { enable: false });
  const points = await page.evaluate(
    async (doc) => {
      document.body.innerHTML = "<section></section>";
      const root = document.querySelector("section").attachShadow({ mode: "closed" });
      const diagram = window.kit.mountDiagram(root, doc);
      window.shadow = root;
      diagram.svg.addEventListener("excaliplant:connect", (e) => window.events.push(e.detail));
      window.kit.enableConnect(diagram.svg);
      return ["a", "b"].map((id) => {
        const b = diagram.svg
          .querySelector(`[data-excaliplant-key="${id}"]`)
          .getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      });
    },
    (await renderGraph(MAP)).excalidraw,
  );
  const [a, b] = points;
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 4 });
  assert.equal(
    await page.evaluate(() =>
      window.shadow
        .querySelector("[data-excaliplant-connect-preview]")
        ?.getAttribute("data-excaliplant-connect-preview"),
    ),
    "valid",
  );
  await page.mouse.click(b.x, b.y);
  assert.deepEqual(await page.evaluate(() => window.events), AB);
});

test("options and the SVG are checked", inBrowser, async (t) => {
  const { page } = await openPage(t, { enable: false });
  for (const [code, pattern] of [
    ["window.kit.enableConnect({})", /inline SVG/],
    ["window.kit.enableConnect(window.svg, 3)", /options object/],
    ["window.kit.enableConnect(window.svg, { canConnect: true })", /canConnect/],
  ]) {
    await assert.rejects(page.evaluate(code), pattern, code);
  }
  // Without the interactive metadata there is nothing to connect.
  const plain = await (await renderGraph(MAP)).toSvg({ embedFont: false });
  const out = await page.evaluate((markup) => {
    const host = document.createElement("div");
    host.innerHTML = markup;
    document.body.append(host);
    const stop = window.kit.enableConnect(host.querySelector("svg"));
    const tabs = host.querySelectorAll("[tabindex]").length;
    stop();
    return tabs;
  }, plain);
  assert.equal(out, 0);
});

/** @param {(data: any) => void} change */
const changed = async (change) => {
  const data = structuredClone(MAP);
  change(data);
  return (await renderGraph(data)).excalidraw;
};

test("an update that removes the start or the target keeps nothing stale", inBrowser, async (t) => {
  const { page, at, state, clickOn } = await openPage(t);
  const without = (id) =>
    changed((d) => {
      d.nodes = d.nodes.filter((n) => n.id !== id);
      d.edges = d.edges.filter((e) => e.from !== id && e.to !== id);
    });
  const noB = await without("b");
  const noA = await without("a");

  // The target disappears while the preview points at it.
  const [a, b] = [await at("a"), await at("b")];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.evaluate((doc) => window.diagram.update(doc), noB);
  let out = await state();
  assert.ok(out.frames.includes("source:a"));
  assert.ok(!out.frames.some((f) => f.endsWith(":b")), "no mark for the removed node");
  await page.mouse.up();
  assert.deepEqual((await state()).events, []);
  await page.keyboard.press("Escape");

  // The start disappears in the middle of a drag.
  await page.evaluate((doc) => window.diagram.update(doc), (await renderGraph(MAP)).excalidraw);
  const [a2, b2] = [await at("a"), await at("b")];
  await page.mouse.move(a2.x, a2.y);
  await page.mouse.down();
  await page.mouse.move(b2.x, b2.y, { steps: 4 });
  await page.evaluate((doc) => window.diagram.update(doc), noA);
  out = await state();
  assert.equal(out.layers, 0);
  assert.match(out.said, /Alpha is gone/);
  await page.mouse.up();
  assert.deepEqual((await state()).events, []);

  // And after a pick by click.
  await page.evaluate((doc) => window.diagram.update(doc), (await renderGraph(MAP)).excalidraw);
  await clickOn("a");
  await page.evaluate((doc) => window.diagram.update(doc), noA);
  assert.equal((await state()).layers, 0);
  await clickOn("b");
  assert.ok((await state()).frames.includes("source:b"), "a new action starts");
});

test("an update that moves nodes moves the marks and keeps focus", inBrowser, async (t) => {
  const { page, state } = await openPage(t);
  const moved = await changed((d) => {
    d.nodes.unshift({ id: "wide", label: "A very wide banner at the start of the map" });
    d.nodes.push({ id: "extra", label: "Extra" });
  });
  await page.evaluate(() => window.control("a")[0].focus());
  await page.keyboard.press("Enter");
  const frame = () =>
    page.evaluate(() => {
      const f = window.svg
        .querySelector('[data-excaliplant-connect-mark="source"]')
        .getBoundingClientRect();
      const n = window.rect("a");
      return { dx: f.left + f.width / 2 - n.x, dy: f.top + f.height / 2 - n.y, x: n.x };
    });
  const before = await frame();
  await page.evaluate((doc) => window.diagram.update(doc), moved);
  const after = await frame();
  assert.notEqual(before.x, after.x, "the node moved");
  assert.ok(Math.abs(after.dx) < 3 && Math.abs(after.dy) < 3, "the mark followed");
  assert.ok((await state()).frames.includes("valid:extra"), "new nodes are targets");
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("data-excaliplant-key")),
    "a",
  );
  await page.evaluate(() => window.control("extra")[0].focus());
  await page.keyboard.press("Enter");
  assert.deepEqual((await state()).events, [{ from: "a", to: "extra" }]);
});

test("it works in a shadow root, scrolled, scaled and transformed", inBrowser, async (t) => {
  const { page } = await openPage(t, { enable: false });
  const doc = (await renderGraph(MAP)).excalidraw;
  for (const [name, style] of [
    ["scaled", "width:420px;height:auto"],
    ["transformed", "transform:translate(60px,40px) rotate(6deg) scale(0.8);transform-origin:0 0"],
    ["stretched", "width:700px;height:420px"],
  ]) {
    await page.evaluate(
      ({ doc, style }) => {
        window.events.length = 0;
        document.body.innerHTML =
          '<div style="height:420px;overflow:auto;margin:20px"><div style="height:150px"></div><section></section><div style="height:600px"></div></div>';
        const scroller = document.body.firstElementChild;
        const root = document.querySelector("section").attachShadow({ mode: "open" });
        window.diagram = window.kit.mountDiagram(root, doc);
        window.svg = window.diagram.svg;
        window.svg.style.cssText = style;
        scroller.scrollTop = 120;
        window.svg.addEventListener("excaliplant:connect", (e) => window.events.push(e.detail));
        window.kit.enableConnect(window.svg);
      },
      { doc, style },
    );
    const at = (id) => page.evaluate((key) => window.rect(key), id);
    const [a, web] = [await at("a"), await at("web")];
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(web.x, web.y, { steps: 6 });
    const tip = await page.evaluate(() => {
      const head = window.svg.querySelector("[data-excaliplant-connect-head]");
      const b = head.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    assert.ok(
      tip.x > web.left - 40 &&
        tip.x < web.right + 40 &&
        tip.y > web.top - 40 &&
        tip.y < web.bottom + 40,
      `${name}: the preview ends at the target, ${JSON.stringify({ tip, web })}`,
    );
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => window.events), [{ from: "a", to: "web" }], name);
  }
});

test("it works beside a highlighted path and status symbols", inBrowser, async (t) => {
  const { page, state, clickOn } = await openPage(t, { liveStatus: true });
  await page.evaluate(() => {
    window.kit.highlightPath(window.svg, { nodes: ["a", "b"] });
    window.kit.setStatus(window.svg, "web", { state: "error" });
  });
  await clickOn("a");
  await clickOn("web");
  assert.deepEqual((await state()).events, [{ from: "a", to: "web" }]);
});

test("the marks use the theme colours, light and dark", inBrowser, async (t) => {
  for (const [theme, fill, ring] of [
    ["base", "#d9480f", "#ffffff"],
    ["dark", "#ffa94d", "#121212"],
  ]) {
    const { page, clickOn } = await openPage(t, { theme });
    await clickOn("a");
    const strokes = await page.evaluate(() =>
      [...window.svg.querySelectorAll('[data-excaliplant-connect-mark="source"] rect')].map((r) =>
        r.getAttribute("stroke"),
      ),
    );
    assert.ok(strokes.includes(fill) && strokes.includes(ring), `${theme}: ${strokes}`);
  }
});

test("pictures of the states", inBrowser, async (t) => {
  const shots = process.env.EXCALIPLANT_CONNECT_SHOTS;
  for (const theme of ["base", "dark", "hachure", "plain"]) {
    const { page, at } = await openPage(t, {
      theme,
      viewport: { width: 760, height: 300 },
      enable: false,
    });
    await page.evaluate(() => {
      window.stop = window.kit.enableConnect(window.svg, { canConnect: (from, to) => to !== "db" });
    });
    const shot = async (name) => {
      if (shots) await page.screenshot({ path: `${shots}/${theme}-${name}.png` });
    };
    const [a, b, db] = [await at("a"), await at("b"), await at("db")];
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(a.x + 40, a.y + 60);
    await shot("picked");
    await page.mouse.move(b.x, b.y);
    await shot("valid");
    await page.mouse.move(db.x, db.y);
    await shot("refused");
  }
});
