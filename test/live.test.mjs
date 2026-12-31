// Live updates of a mounted diagram: the scene comparison in Node, everything
// that touches a page in a real browser.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import { render } from "../src/index.mjs";
import { diffScenes } from "../src/browser/live.mjs";
import { diffOrder } from "../src/browser/scene_diff.mjs";

/** @param {number} seed */
function randomFrom(seed) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, pick: (list) => list[below(list.length)], chance: (p) => next() < p };
}

const scene = (...elements) => ({ type: "excalidraw", elements, appState: {}, files: {} });
const el = (id, fields) => ({ id, type: "rectangle", x: 0, y: 0, width: 9, height: 9, ...fields });
const NOTHING = { added: [], removed: [], changed: [], moved: [] };

test("diffScenes compares scenes by element ID without a DOM", () => {
  assert.equal(typeof globalThis.document, "undefined");
  const a = scene(el("a"), el("b"), el("c"), el("gone"));
  const b = scene(el("c"), el("a"), el("b", { x: 1 }), el("new"));
  assert.deepEqual(diffScenes(a, b), {
    added: ["new"],
    removed: ["gone"],
    changed: ["b"],
    moved: ["c"],
  });
  assert.deepEqual(diffScenes(a, structuredClone(a)), NOTHING);
  assert.deepEqual(diffScenes({ excalidraw: a }, a), NOTHING, "takes render results");
  const deleted = scene(el("a"), el("b", { isDeleted: true }), el("c"), el("gone"));
  assert.deepEqual(diffScenes(a, deleted), { ...NOTHING, removed: ["b"] });
  const nested = (value) => scene(el("a", { points: [[0, value]], customData: { b: { value } } }));
  assert.deepEqual(diffScenes(nested(1), nested(2)).changed, ["a"]);
  assert.deepEqual(diffScenes(scene(el("a", { link: undefined })), scene(el("a"))), NOTHING);
});

test("diffScenes copes with hostile IDs and data", () => {
  const ids = ["__proto__", "constructor", "0:a", "a", "a", "", ":"];
  const elements = [...ids.map((id) => el(id)), { type: "text" }, el(7)];
  assert.deepEqual(diffScenes(scene(...elements), scene(...structuredClone(elements))), NOTHING);
  assert.deepEqual(diffScenes(scene(), scene(...elements)).added, [...ids, "", ""]);
  // Of two equal IDs, the second one changed and the third one is new.
  const twins = diffScenes(
    scene(el("a"), el("a")),
    scene(el("a"), el("a", { x: 1 }), el("a", { x: 2 })),
  );
  assert.deepEqual(twins, { ...NOTHING, added: ["a"], changed: ["a"] });
  const proto = (value) => scene(JSON.parse(`{"id":"a","customData":{"__proto__":${value}}}`));
  assert.deepEqual(diffScenes(proto(1), proto(2)).changed, ["a"]);
  assert.deepEqual(diffScenes(proto('{"x":1}'), proto('{"x":1}')), NOTHING);
  const deep = () => scene(el("a", { data: JSON.parse("[".repeat(1e5) + "]".repeat(1e5)) }));
  assert.deepEqual(diffScenes(deep(), deep()).changed, ["a"]);
  for (const bad of [null, undefined, "x", {}, { elements: {} }, { excalidraw: {} }]) {
    assert.throws(() => diffScenes(scene(), bad), /Expected a render result/);
  }
});

test("reordering moves as few elements as possible", () => {
  const letters = (text) => [...text];
  assert.deepEqual(diffOrder(letters("abcdef"), letters("bcdefa")).moved, ["a"]);
  assert.deepEqual(diffOrder(letters("abcdef"), letters("fabcde")).moved, ["f"]);
  assert.equal(diffOrder(letters("abcdef"), letters("fedcba")).moved.length, 5);
  const random = randomFrom(5);
  for (let round = 0; round < 200; round++) {
    const list = () =>
      letters("abcdefghij")
        .filter(() => random.chance(0.7))
        .sort(() => random.below(3) - 1);
    const [from, to] = [list(), list()];
    const { added, removed, moved } = diffOrder(from, to);
    const stay = from.filter((key) => !removed.includes(key) && !moved.includes(key));
    assert.deepEqual(
      to.filter((key) => !added.includes(key) && !moved.includes(key)),
      stay,
      `${from} to ${to}`,
    );
  }
});

test("mountDiagram needs a page", () => {
  return import("../src/browser/live.mjs").then(({ mountDiagram }) => {
    for (const bad of [null, undefined, {}, "main"]) {
      assert.throws(() => mountDiagram(bad, scene()), /Expected a container element/);
    }
  });
});

const runBrowser =
  process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || Boolean(process.env.SITE_SMOKE_BROWSER);
const inBrowser = {
  skip: runBrowser
    ? false
    : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it in a real browser",
};

/** Browser and bundle are shared by the tests of this file. */
let browser;
let bundle;

before(async () => {
  if (!runBrowser) return;
  const file = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const result = await esbuild.build({
    stdin: {
      contents: `export * from ${file("../src/browser/live.mjs")};
        export * from ${file("../src/browser/hooks.mjs")};
        export { keyElements } from ${file("../src/browser/scene_diff.mjs")};
        export { excalidrawToSvg, planSvg } from ${file("../src/render/svg.mjs")};`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "live",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  bundle = result.outputFiles[0].text;
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(!inputs.some((name) => /elkjs|resvg/.test(name)), "no layout engine, no PNG");
  const { chromium } = await import("playwright-core");
  const args = ["--no-sandbox"];
  browser = process.env.SITE_SMOKE_BROWSER
    ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
    : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
});

after(() => browser?.close());

/** Runs in the page: helpers for all tests. */
function installHelpers() {
  const part = (svg, id) =>
    [...svg.querySelectorAll("[data-excaliplant-element-id]")].find(
      (node) => node.getAttribute("data-excaliplant-element-id") === id,
    );
  /** Copy of an SVG as it was rendered, without what bindHooks() adds. */
  const withoutInteraction = (svg) => {
    const copy = svg.cloneNode(true);
    for (const node of copy.querySelectorAll("*")) {
      for (const key of ["tabindex", "role", "aria-label", "aria-pressed"]) {
        node.removeAttribute(key);
      }
      const variant = node.getAttribute("data-excaliplant-variant");
      if (variant === "base") node.removeAttribute("display");
      else if (variant) node.setAttribute("display", "none");
    }
    return copy;
  };
  const fresh = (doc, options) => {
    const template = document.createElement("template");
    template.innerHTML = window.live.excalidrawToSvg(doc, { ...options, interactive: true });
    return document.importNode(template.content, true).firstElementChild;
  };
  /** The innermost nodes that differ, shortened. */
  const difference = (a, b) => {
    const at = [...a.childNodes].findIndex((node, i) => !node.isEqualNode(b.childNodes[i]));
    if (at >= 0 && a.childNodes.length === b.childNodes.length) {
      return difference(a.childNodes[at], b.childNodes[at]);
    }
    return [a, b].map((node) => (node.outerHTML ?? node.nodeValue).slice(0, 500));
  };
  Object.assign(window, { part, withoutInteraction, fresh, difference });
}

/** @param {import("node:test").TestContext} t */
async function openPage(t, body = "<main></main>") {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("https://example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: `<!doctype html>${body}` }),
  );
  await page.goto("https://example.test/");
  await page.addScriptTag({ content: bundle });
  await page.evaluate(installHelpers);
  return page;
}

const SHOP = `@startuml
@hook #orders alias:orders
@hook #orders hover BackgroundColor #ffaaaa
@hook #orders click BackgroundColor #aaffaa
@hook #payments alias:payments click-mode:button
@hook alias:stock .service
@tooltip alias:stock "Counts boxes"
component "Orders" as orders #ffffff
component "Payments" as payments
component "Stock" as stock
component "Docs" as docs [[https://example.test/#docs]]
orders --> payments : pays
orders --> stock
stock --> docs
@enduml`;

const draw = async (source) => (await render(source, { strict: true })).toJSON();

test("changing a label or a color touches only the nodes of that element", inBrowser, async (t) => {
  const page = await openPage(t);
  for (const [source, count] of [
    [SHOP.replace('"Orders"', '"Ordres"'), 1],
    [SHOP.replace("#ffffff", "#ffeeaa"), 4],
  ]) {
    const [from, to] = [await draw(SHOP), await draw(source)];
    const out = await page.evaluate(
      async ([from, to]) => {
        const { mountDiagram, diffScenes } = window.live;
        const handle = mountDiagram(document.querySelector("main"), from);
        const { svg } = handle;
        const nodes = [...svg.querySelectorAll("*")];
        const observer = new MutationObserver(() => {});
        const all = { subtree: true, childList: true, attributes: true, characterData: true };
        observer.observe(svg, all);
        const events = [];
        document.addEventListener("excaliplant:update", () => events.push("bubbled"));
        svg.addEventListener("excaliplant:update", ({ detail }) => events.push(detail));
        const outcome = handle.update(to);
        const records = observer.takeRecords();
        const shown = await outcome;
        const touched = records.map(({ target }) => {
          const node = target.nodeType === 1 ? target : target.parentElement;
          return node.closest("[data-excaliplant-key]")?.dataset.excaliplantKey ?? node.localName;
        });
        const same = (next) => nodes.length === next.length && nodes.every((n, i) => n === next[i]);
        const result = {
          shown,
          touched: [...new Set(touched)],
          events,
          diff: diffScenes(from, to),
          sameNodes: same([...svg.querySelectorAll("*")]),
          equal: window.withoutInteraction(svg).isEqualNode(window.fresh(to)),
          label: window
            .part(svg, from.elements.find((e) => e.customData?.excaliplantHook?.id === "orders").id)
            .getAttribute("aria-label"),
        };
        handle.destroy();
        return result;
      },
      [from, to],
    );
    assert.equal(out.shown, true);
    assert.deepEqual(out.touched, ["orders"]);
    assert.equal(out.sameNodes, true, "every node is the same object");
    assert.equal(out.equal, true);
    assert.deepEqual(out.events, [out.diff], "one event that does not bubble");
    assert.equal(out.diff.changed.length, count);
    assert.equal(out.label, count === 1 ? "Ordres" : "Orders");
  }
});

/**
 * Random edits of a scene, as hosts, imported files and new renders cause them.
 * @param {any} previous @param {ReturnType<typeof randomFrom>} random
 */
function mutate(previous, random) {
  const doc = structuredClone(previous);
  const { below, pick, chance } = random;
  const color = () => pick(["#ff0000", "#00aa00", "transparent", "#123456"]);
  const hook = () => {
    const id = pick(["orders", "payments", "h1", "h2", undefined]);
    return {
      name: id ?? pick(["@line:1:0", "@line:2:1"]),
      ...(id && { id }),
      ...((!id || chance(0.5)) && { classes: [pick(["a", "b"]), "c"] }),
      ...(chance(0.3) && { clickMode: "button" }),
      ...(chance(0.5) && { hover: { fill: color(), text: color() } }),
      ...(chance(0.7) && { click: { stroke: color(), fontSize: 30, text: color() } }),
      ...(chance(0.3) && { parent: "payments", clickFromChildren: true }),
    };
  };
  const data = (target, key, value) => {
    target.customData = { ...target.customData, [key]: value };
  };
  const edits = {
    recolor: (e) => Object.assign(e, { strokeColor: color(), backgroundColor: color() }),
    text: (e) => (e.text = pick(["", "one", "two\nlines", "<b>&\u0001'", " a  b ", "x\ny\nz"])),
    move: (e) => ((e.x += below(9) - 4), (e.y += below(300) - 150)),
    link: (e) => (e.link = pick([null, "https://example.test/#a", "javascript:alert(1)"])),
    tooltip: (e) => data(e, "excaliplantTooltip", pick([undefined, "Tip", "<i>"])),
    hook: (e) => data(e, "excaliplantHook", chance(0.4) ? undefined : hook()),
    metadata: (e) => data(e, "other", below(99)),
    element: (e) => data(e, "excaliplantElement", { kind: "node", id: pick(["a", "b\n"]) }),
    style: (e) =>
      Object.assign(e, {
        opacity: pick([100, 50]),
        roughness: pick([0, 1]),
        strokeStyle: pick(["solid", "dashed"]),
        fillStyle: pick(["solid", "hachure"]),
      }),
    type: (e) => {
      if (!e.points && e.type !== "text")
        e.type = pick(["rectangle", "ellipse", "diamond", "image"]);
    },
    deleted: (e) => (e.isDeleted = chance(0.5)),
    head: (e) => (e.endArrowhead = pick([null, "arrow", "triangle_outline"])),
  };
  const list = doc.elements;
  for (let n = below(4); n > 0 && list.length; n--) edits[pick(Object.keys(edits))](pick(list));
  if (chance(0.3) && list.length) list.splice(below(list.length), 1 + below(3));
  if (chance(0.4)) {
    const copy = structuredClone(pick([...list, ...previous.elements]) ?? el("first"));
    if (chance(0.8)) copy.id = `new-${below(20)}`;
    list.splice(below(list.length + 1), 0, copy);
  }
  if (chance(0.3) && list.length) list.splice(below(list.length), 0, ...list.splice(0, 1));
  if (chance(0.05)) list.reverse();
  if (chance(0.05)) for (const e of list) e.x += 13.37;
  if (chance(0.1)) doc.appState.viewBackgroundColor = pick(["transparent", "#ffffff", "#222222"]);
  if (chance(0.03)) list.length = 0;
  return doc;
}

test("after any updates the page equals a fresh render", inBrowser, async (t) => {
  const page = await openPage(t);
  const base = await draw(SHOP);
  const variants = [base, await draw(SHOP.replace(/component "Docs".*|.*docs$/gm, ""))];
  for (let seed = 1; seed <= 25; seed++) {
    const random = randomFrom(seed);
    const docs = [base];
    for (let i = 0; i < 40; i++) {
      docs.push(random.chance(0.1) ? random.pick(variants) : mutate(docs.at(-1), random));
    }
    const options = random.pick([{}, { padding: 3 }, { background: "#eeeeee", fontUrl: "/f?a&b" }]);
    const problem = await page.evaluate(
      async ([docs, options]) => {
        const { mountDiagram, bindHooks } = window.live;
        const handle = mountDiagram(document.querySelector("main"), docs[0], options);
        const { svg } = handle;
        const hooks = (doc) => {
          const all = new Map();
          for (const { isDeleted, type, customData } of doc.elements) {
            const hook = customData?.excaliplantHook;
            if (hook?.id && !isDeleted && type !== "image" && !all.has(hook.id)) {
              all.set(hook.id, hook.clickMode === "button");
            }
          }
          return all;
        };
        const controls = (id) =>
          [...svg.querySelectorAll(`[data-excaliplant-hook-id="${id}"]`)]
            .flatMap((node) => [node, ...node.querySelectorAll("a")])
            .filter((node) => node.getAttribute("tabindex") === "0");
        let selected = new Set();
        for (let i = 1; i < docs.length; i++) {
          // Select a hook now and then, and expect it to stay selected.
          const present = hooks(docs[i - 1]);
          const [id] = [...present].find(([id, button]) => !button && !selected.has(id)) ?? [];
          if (id && i % 3 === 0) {
            const [control] = controls(id);
            control.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            if (control.localName === "g") selected.add(id);
          }
          const nodes = new Set(svg.querySelectorAll(":scope > g > *"));
          let detail;
          svg.addEventListener("excaliplant:update", (e) => (detail = e.detail), { once: true });
          const outcome = handle.update(docs[i]);
          const expected = window.fresh(docs[i], options);
          const actual = window.withoutInteraction(svg);
          if (!actual.isEqualNode(expected)) {
            return { step: i, difference: window.difference(actual, expected) };
          }
          if (!(await outcome)) return { step: i, outcome: false };
          const kept = [...svg.querySelectorAll(":scope > g > *")].filter((n) => nodes.has(n));
          const total = svg.querySelectorAll(":scope > g > *").length;
          // A plain link is drawn around its primitive, which replaces the node.
          const linked = (doc) => {
            const plan = window.live.planSvg(doc, { interactive: true });
            const keyed = [...window.live.keyElements(plan.elements)];
            return new Map(keyed.map(([key, e]) => [key, plan.renderElement(e).startsWith("<a")]));
          };
          const [was, is] = [linked(docs[i - 1]), linked(docs[i])];
          const relinked = [...is].filter(([key, a]) => was.has(key) && was.get(key) !== a).length;
          if (kept.length < total - (detail?.added.length ?? 0) - relinked) {
            return { step: i, kept: kept.length, total, relinked, detail };
          }
          const now = hooks(docs[i]);
          selected = new Set([...selected].filter((id) => now.get(id) === false));
          for (const [id, button] of now) {
            const all = controls(id);
            if (all.length !== 1) return { step: i, id, controls: all.length };
            if (button || all[0].localName === "a") continue;
            if (all[0].getAttribute("aria-pressed") !== String(selected.has(id))) {
              return { step: i, id, selected: selected.has(id) };
            }
            for (const node of svg.querySelectorAll(`[data-excaliplant-hook-id="${id}"]`)) {
              const shown = [...node.querySelectorAll("[data-excaliplant-variant]")]
                .filter((variant) => !variant.hasAttribute("display"))
                .map((variant) => variant.getAttribute("data-excaliplant-variant"));
              const click = node.querySelector("[data-excaliplant-variant=click]");
              if (shown.join() !== (selected.has(id) && click ? "click" : "base")) {
                return { step: i, id, shown };
              }
            }
          }
        }
        // Without the hooks nothing is left of them.
        bindHooks(svg)();
        const clean = svg.isEqualNode(window.fresh(docs.at(-1), options));
        handle.destroy();
        return clean ? null : { step: "clean" };
      },
      [docs, options],
    );
    assert.equal(problem, null, `seed ${seed}: ${JSON.stringify(problem, null, 1)}`);
  }
});

/** Mount SHOP and log its hook events. @param {import("node:test").TestContext} t */
async function openShop(t, source = SHOP) {
  const page = await openPage(t);
  const doc = await draw(source);
  await page.evaluate((doc) => {
    window.handle = window.live.mountDiagram(document.querySelector("main"), doc);
    window.log = [];
    window.handle.svg.addEventListener("excaliplant:hook", ({ detail }) =>
      window.log.push(`${detail.id ?? detail.classes} ${detail.type} ${detail.active}`),
    );
  }, doc);
  const idOf = (key, type) =>
    doc.elements.find(
      (e) => e.customData?.excaliplantElement?.id === key && (!type || e.type === type),
    ).id;
  const node = (id) => page.locator(`[data-excaliplant-element-id="${id}"]`);
  return {
    page,
    doc,
    idOf,
    node,
    update: (next) => page.evaluate((next) => window.handle.update(next), next),
    log: () => page.evaluate(() => window.log.splice(0)),
    visible: (id) =>
      node(id)
        .locator("[data-excaliplant-variant]:not([display])")
        .getAttribute("data-excaliplant-variant"),
    focused: () =>
      page.evaluate(() =>
        document.activeElement
          .closest("[data-excaliplant-element-id]")
          ?.getAttribute("data-excaliplant-element-id"),
      ),
  };
}

test("selection, hover, focus and listeners survive updates", inBrowser, async (t) => {
  const { page, idOf, node, update, log, visible, focused } = await openShop(t);
  const [shape, label] = [idOf("orders", "rectangle"), idOf("orders", "text")];
  const changed = await draw(
    SHOP.replace('"Orders"', '"New orders"')
      .replace("#ffffff", "#ffeeaa")
      .replace('component "Docs"', 'component "Extra" as extra\ncomponent "Docs"'),
  );

  // Hover, with a listener that a host put on the primitive itself.
  await node(label).hover();
  await page.evaluate((id) => {
    window.part(window.handle.svg, id).addEventListener("click", () => window.log.push("own"));
  }, label);
  assert.deepEqual(await log(), ["orders hover true"]);
  await update(changed);
  await node(label).hover();
  assert.equal(await visible(shape), "hover");
  assert.deepEqual(await log(), [], "still the same hover");

  // Select, then update.
  await node(label).click();
  assert.deepEqual(await log(), ["own", "orders click true"]);
  await update(await draw(SHOP));
  assert.equal(await visible(shape), "click");
  await page.mouse.move(0, 0);
  assert.deepEqual(await log(), ["orders hover false"]);

  // Focus.
  await node(shape).focus();
  await page.evaluate(() => {
    for (const type of ["focusin", "focusout"]) {
      window.handle.svg.addEventListener(type, () => window.log.push(type));
    }
  });
  await update(changed);
  assert.equal(await focused(), shape);
  assert.equal(await node(shape).getAttribute("aria-label"), "New orders");
  assert.equal(await node(shape).getAttribute("aria-pressed"), "true");
  assert.deepEqual(await log(), []);
  await page.keyboard.press("Enter");
  assert.deepEqual(await log(), ["orders click false"]);
  assert.equal(await visible(shape), "base");

  // Hooks that arrive with an update work, and removed ones are forgotten.
  await update(await draw(SHOP.replace("alias:payments click-mode:button", "alias:docs")));
  await page.getByRole("link", { name: "Docs" }).focus();
  await page.keyboard.press("Enter");
  assert.deepEqual((await log()).at(-1), "payments click true");
  await update(await draw(SHOP));
  assert.equal(await visible(idOf("payments", "rectangle")), "base");
  assert.equal(await node(idOf("payments", "rectangle")).getAttribute("aria-pressed"), null);
});

for (const native of [true, false]) {
  const name = native ? "" : " without moveBefore()";
  test(`focus survives reordering and replaced primitives${name}`, inBrowser, async (t) => {
    const { page, doc, idOf, node, update, focused } = await openShop(t);
    if (!native) await page.evaluate(() => delete Element.prototype.moveBefore);
    const shape = idOf("orders", "rectangle");
    await node(shape).focus();
    const next = structuredClone(doc);
    next.elements.reverse();
    await update(next);
    assert.equal(await focused(), shape);
    // Last in the drawing order, so it is the one that moves.
    next.elements.push(
      ...next.elements.splice(
        next.elements.findIndex((e) => e.id === shape),
        1,
      ),
    );
    next.elements.unshift(next.elements.pop());
    await update(next);
    assert.equal(await focused(), shape);

    // The focused primitive is gone, the hook is not.
    next.elements = next.elements.filter((e) => e.id !== shape);
    await update(next);
    const control = await focused();
    assert.notEqual(control, shape);
    assert.equal(await node(control).getAttribute("data-excaliplant-hook-id"), "orders");
    assert.equal(await node(control).getAttribute("tabindex"), "0");

    // With a link the control is the link inside the primitive.
    for (const e of next.elements) if (e.id === control) e.link = "https://example.test/#a";
    await update(next);
    assert.equal(await focused(), control);
    assert.equal(await page.evaluate(() => document.activeElement.localName), "a");
    const link = await page.evaluateHandle(() => document.activeElement);
    for (const e of next.elements) {
      if (e.id === control) e.customData = { ...e.customData, excaliplantTooltip: "Tip" };
    }
    await update(next);
    assert.ok(await page.evaluate((link) => link === document.activeElement, link));

    // Focus outside the diagram is left alone.
    await page.evaluate(() => {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
    });
    await update(doc);
    assert.equal(await page.evaluate(() => document.activeElement.localName), "input");
  });
}

test("hover, held buttons and class-only hooks end up in the right state", inBrowser, async (t) => {
  const { page, doc, idOf, node, update, log, visible } = await openShop(t);
  const label = idOf("orders", "text");
  const shape = idOf("orders", "rectangle");
  await node(label).hover();
  const without = structuredClone(doc);
  without.elements = without.elements.filter((e) => e.id !== label);
  await update(without);
  // The browser reports the shape that is under the pointer now.
  await page.waitForFunction(() => window.log.length === 3);
  assert.deepEqual(await log(), ["orders hover true", "orders hover false", "orders hover true"]);
  assert.equal(await visible(shape), "hover");
  await page.mouse.move(0, 0);
  assert.deepEqual(await log(), ["orders hover false"]);
  await update(doc);

  const button = idOf("payments", "rectangle");
  await node(idOf("payments", "text")).hover();
  await page.mouse.down();
  await update(await draw(SHOP.replace('"Payments"', '"Payment"')));
  assert.equal(await visible(button), "click");
  await page.mouse.up();
  assert.equal(await visible(button), "hover");
  await page.mouse.move(0, 0);
  await log();

  // The internal name of a hook without ID contains its line and position.
  const stock = idOf("stock", "rectangle");
  await node(idOf("stock", "text")).click();
  await update(
    await draw(SHOP.replace("@hook #orders alias:orders", "$&\n@hook alias:docs .service")),
  );
  assert.equal(await visible(stock), "click");
  assert.equal(await node(idOf("stock", "rectangle")).getAttribute("aria-pressed"), "true");
  assert.equal(
    await page
      .locator("[data-excaliplant-key=docs] [data-excaliplant-variant=click]:not([display])")
      .count(),
    0,
  );
});

test("overlapping updates end with the last one", inBrowser, async (t) => {
  const { page, doc } = await openShop(t);
  const color = (value) => {
    const next = structuredClone(doc);
    next.elements[0].backgroundColor = value;
    return next;
  };
  const out = await page.evaluate(
    async ([red, green, blue]) => {
      const { handle } = window;
      const later = (value) => {
        let settle;
        const promise = new Promise((resolve, reject) => {
          settle = () => (value instanceof Error ? reject(value) : resolve(value));
        });
        return { promise, settle };
      };
      const showing = () =>
        ["#ff0000", "#00ff00", "#0000ff"].find((c) => handle.svg.querySelector(`[fill="${c}"]`));
      const outcome = (promise) => promise.catch((error) => error.message);
      const result = {};

      const [slow, fast] = [later(red), later(green)];
      const both = [handle.update(slow.promise), handle.update(fast.promise)];
      fast.settle();
      await both[1];
      slow.settle();
      result.reversed = [...(await Promise.all(both)), showing()];

      const [first, second] = [later(red), later(blue)];
      const inOrder = [handle.update(first.promise), handle.update(second.promise)];
      first.settle();
      await inOrder[0];
      result.meanwhile = showing();
      second.settle();
      result.inOrder = [...(await Promise.all(inOrder)), showing()];

      const pending = later(red);
      const overtaken = handle.update(pending.promise);
      handle.update({ excalidraw: green });
      result.immediately = showing();
      pending.settle();
      result.overtaken = [await overtaken, showing()];

      const failed = later(new Error("no render"));
      const failure = outcome(handle.update(failed.promise));
      failed.settle();
      const late = later(new Error("late"));
      result.failed = [await failure, showing()];
      const lateOutcome = outcome(handle.update(late.promise));
      await handle.update(blue);
      late.settle();
      result.late = [await lateOutcome, showing()];

      const html = handle.svg.outerHTML;
      const broken = structuredClone(red);
      broken.elements.push(null);
      result.broken = [
        await outcome(handle.update(broken)),
        await outcome(handle.update(null)),
        handle.svg.outerHTML === html,
      ];

      // A host may edit the scene that it passed before.
      blue.elements[0].backgroundColor = "#ff0000";
      await handle.update(blue);
      result.edited = showing();

      // Listeners can update again. Everybody sees both events in order.
      const seen = [];
      let nested;
      handle.svg.addEventListener(
        "excaliplant:update",
        () => (nested = [handle.update(red), handle.update(green)]),
        { once: true },
      );
      const added = structuredClone(red);
      added.elements.push({ ...added.elements[0], id: "added" });
      handle.svg.addEventListener("excaliplant:update", ({ detail }) =>
        seen.push([detail.added, detail.removed]),
      );
      result.nested = [await handle.update(added), await Promise.all(nested), showing()];
      result.seen = seen;

      await handle.update(green);
      result.silent = seen.length;

      const never = later(red);
      const after = handle.update(never.promise);
      handle.destroy();
      handle.destroy();
      never.settle();
      result.destroyed = [await after, await handle.update(red), handle.svg.isConnected];
      return result;
    },
    [color("#ff0000"), color("#00ff00"), color("#0000ff")],
  );
  assert.deepEqual(out.reversed, [false, true, "#00ff00"]);
  assert.equal(out.meanwhile, "#ff0000");
  assert.deepEqual(out.inOrder, [true, true, "#0000ff"]);
  assert.equal(out.immediately, "#00ff00");
  assert.deepEqual(out.overtaken, [false, "#00ff00"]);
  assert.deepEqual(out.failed, ["no render", "#00ff00"]);
  assert.deepEqual(out.late, [false, "#0000ff"]);
  assert.match(out.broken[0], /null/);
  assert.match(out.broken[1], /Expected a render result/);
  assert.equal(out.broken[2], true, "a scene that cannot be drawn changes nothing");
  assert.equal(out.edited, "#ff0000");
  assert.deepEqual(out.nested, [true, [false, true], "#00ff00"]);
  assert.deepEqual(out.seen, [
    [["added"], []],
    [[], ["added"]],
  ]);
  assert.equal(out.silent, 2, "no event without a change");
  assert.deepEqual(out.destroyed, [false, false, false]);
});

test("destroy() removes the SVG and all listeners", inBrowser, async (t) => {
  const page = await openPage(t, "<main><p>Before</p></main>");
  const out = await page.evaluate(
    async ([doc, next]) => {
      const active = new Set();
      const { addEventListener, removeEventListener } = EventTarget.prototype;
      const key = (target, type, listener, options) => {
        for (const entry of active) {
          const same = entry.target === target && entry.type === type;
          if (same && entry.listener === listener && entry.capture === (options === true))
            return entry;
        }
        return { target, type, listener, capture: options === true };
      };
      EventTarget.prototype.addEventListener = function (...args) {
        active.add(key(this ?? window, ...args));
        return addEventListener.apply(this ?? window, args);
      };
      EventTarget.prototype.removeEventListener = function (...args) {
        active.delete(key(this ?? window, ...args));
        return removeEventListener.apply(this ?? window, args);
      };
      const main = document.querySelector("main");
      const handle = window.live.mountDiagram(main, doc);
      const children = [...main.children].map((child) => child.localName);
      const mounted = active.size;
      await handle.update(next);
      const withoutButtons = active.size;
      await handle.update(doc);
      const updated = active.size;
      handle.destroy();
      return {
        children,
        mounted,
        withoutButtons,
        updated,
        left: active.size,
        html: main.innerHTML,
      };
    },
    [await draw(SHOP), await draw(SHOP.replace("click-mode:button", ""))],
  );
  assert.deepEqual(out.children, ["p", "svg"], "other content stays");
  assert.ok(out.mounted > out.withoutButtons && out.withoutButtons > 0);
  assert.equal(out.updated, out.mounted);
  assert.equal(out.left, 0);
  assert.equal(out.html, "<p>Before</p>");
});

test("several diagrams live in one page and one in a shadow root", inBrowser, async (t) => {
  const page = await openPage(t, "<main></main><section></section>");
  const out = await page.evaluate(
    async ([doc, next]) => {
      const { mountDiagram } = window.live;
      const main = document.querySelector("main");
      const root = document.querySelector("section").attachShadow({ mode: "open" });
      const [a, b, c] = [main, main, root].map((container) =>
        mountDiagram(container, doc, { fontUrl: "https://example.test/f.woff2" }),
      );
      const focusable = c.svg.querySelector("[tabindex='0']");
      focusable.focus();
      const before = b.svg.outerHTML;
      await a.update(next);
      const untouched = b.svg.outerHTML === before;
      a.destroy();
      const text = b.svg.querySelector("text");
      const family = getComputedStyle(text).fontFamily;
      next.elements.reverse();
      await c.update(next);
      return {
        untouched,
        family,
        ids: document.querySelectorAll("[id]").length,
        focus: root.activeElement === focusable,
        equal: window
          .withoutInteraction(c.svg)
          .isEqualNode(window.fresh(next, { fontUrl: "https://example.test/f.woff2" })),
      };
    },
    [await draw(SHOP), await draw(SHOP.replace('"Orders"', '"Ordres"'))],
  );
  assert.match(out.family, /^Excalifont/, "each diagram brings its own style");
  assert.deepEqual(
    { ...out, family: "" },
    { untouched: true, family: "", ids: 0, focus: true, equal: true },
  );
});

test("a host with its own zoom can follow growth at the top and left", inBrowser, async (t) => {
  const page = await openPage(t);
  const source = (more) => `@startuml\nnode A\nnode B\nA --> B\n${more}@enduml`;
  const first = await render(source(""));
  const { layout } = first;
  const next = await render(source("node First\nnode Second\nFirst --> A\nSecond --> A\n"), {
    previousLayout: layout,
  });
  assert.deepEqual(next.layout.origin, layout.origin);
  const out = await page.evaluate(
    async ([first, next]) => {
      const diagram = window.live.mountDiagram(document.querySelector("main"), first);
      const { svg } = diagram;
      const at = () => {
        const { x, y } = svg.querySelector('[data-excaliplant-key="B"]').getBoundingClientRect();
        return [x, y];
      };
      const view = { x: 20, y: 40, width: 70, height: 100 };
      const show = () =>
        svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
      svg.setAttribute("width", "500");
      svg.setAttribute("height", "600");
      show();
      const start = at();
      const place = () => svg.querySelector('[data-excaliplant-kind="node"]').getCTM();
      const before = place();
      await diagram.update(next);
      const moved = at();
      const after = place();
      view.x += (after.e - before.e) / after.a;
      view.y += (after.f - before.f) / after.d;
      show();
      return [start, moved, at()];
    },
    [first.toJSON(), next.toJSON()],
  );
  const [start, moved, end] = out;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  assert.ok(distance(start, moved) > 50, "the update alone moves the picture");
  assert.ok(distance(start, end) < 0.1, `${start} became ${end}`);
});

test("size, zoom, background and position follow the scene", inBrowser, async (t) => {
  const { page, doc } = await openShop(t);
  const wider = structuredClone(doc);
  wider.elements.push(el("far", { x: 900, strokeColor: "#000000", opacity: 100 }));
  const clear = structuredClone(doc);
  clear.appState.viewBackgroundColor = "transparent";
  const shifted = structuredClone(doc);
  for (const e of shifted.elements) e.x += 100;
  const out = await page.evaluate(
    async ([doc, wider, clear, shifted]) => {
      const { svg, update } = window.handle;
      const equal = (doc) => window.withoutInteraction(svg).isEqualNode(window.fresh(doc));
      const nodes = [...svg.querySelectorAll(":scope > g > *")];
      const result = [];
      for (const next of [wider, clear, doc, shifted, wider]) {
        await update(next);
        result.push(equal(next));
      }
      const kept = [...svg.querySelectorAll(":scope > g > *")].slice(0, nodes.length);
      svg.setAttribute("viewBox", "10 10 50 50");
      svg.setAttribute("width", "100%");
      const height = svg.getAttribute("height");
      wider.elements.at(-1).y = 2000;
      await update(wider);
      return {
        result,
        same: kept.every((node, i) => node === nodes[i]),
        host: [svg.getAttribute("viewBox"), svg.getAttribute("width")],
        grown: Number(svg.getAttribute("height")) > Number(height),
      };
    },
    [doc, wider, clear, shifted],
  );
  assert.deepEqual(out, {
    result: [true, true, true, true, true],
    same: true,
    host: ["10 10 50 50", "100%"],
    grown: true,
  });
});

test("a hostile scene cannot run scripts when mounted or updated", inBrowser, async (t) => {
  const page = await openPage(t);
  const payload = '"/></text></svg><img src=x onerror="pwned=1"><script>pwned=1</script>';
  const base = { strokeColor: "#000000", backgroundColor: "#ffffff", opacity: 100, seed: 1 };
  const shape = { ...base, strokeWidth: 1, strokeStyle: "dashed", roughness: 1 };
  const hostile = [
    el(payload, { ...shape, fillStyle: payload, strokeStyle: payload }),
    el("c", { ...shape, type: "text", text: payload, fontSize: 16, textAlign: payload }),
    el("d", { ...shape, link: "javascript:pwned=1", strokeColor: payload }),
    el("e", {
      ...shape,
      link: `https://example.test/${payload}`,
      customData: {
        excaliplantTooltip: payload,
        excaliplantElement: { kind: "node", id: payload },
        excaliplantHook: { name: "x", id: "x", classes: [payload], hover: { fill: payload } },
      },
    }),
  ];
  const harmless = scene(...hostile.map((e, i) => el(i === 0 ? payload : e.id, shape)));
  const out = await page.evaluate(
    async ([hostile, harmless]) => {
      const main = document.querySelector("main");
      const { mountDiagram } = window.live;
      const mounted = mountDiagram(main, hostile);
      const updated = mountDiagram(main, harmless);
      await updated.update(hostile);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const nodes = [...main.querySelectorAll("*")];
      return {
        pwned: "pwned" in window,
        names: [...new Set(nodes.map((node) => node.localName))].sort(),
        handlers: nodes.flatMap((node) => node.getAttributeNames()).filter((n) => /^on/.test(n)),
        links: nodes
          .map((node) => node.getAttribute("href"))
          .filter((h) => h && !/^https:/.test(h)),
        equal: window.withoutInteraction(updated.svg).isEqualNode(window.fresh(hostile)),
        mounted: window.withoutInteraction(mounted.svg).isEqualNode(window.fresh(hostile)),
      };
    },
    [scene(...hostile), harmless],
  );
  assert.deepEqual(out, {
    pwned: false,
    names: ["a", "defs", "g", "path", "rect", "style", "svg", "text", "title"],
    handlers: [],
    links: [],
    equal: true,
    mounted: true,
  });
});

test("a feature function follows updates through the event", inBrowser, async (t) => {
  const page = await openPage(t);
  const out = await page.evaluate(
    async ([doc, next]) => {
      const { mountDiagram } = window.live;
      const { svg, update } = mountDiagram(document.querySelector("main"), doc);
      const nodes = () => [...svg.querySelectorAll("[data-excaliplant-kind=node]")];
      // The pattern from docs/live.md, with a class and an overlay of its own.
      const seen = [];
      const overlay = document.createElementNS("http://www.w3.org/2000/svg", "g");
      const bindFeature = (svg) => {
        const refresh = (event) => {
          seen.push(event?.detail.added.length);
          for (const node of nodes()) node.classList.add("feature");
          svg.append(overlay);
        };
        refresh();
        svg.addEventListener("excaliplant:update", refresh);
        return () => svg.removeEventListener("excaliplant:update", refresh);
      };
      const stop = bindFeature(svg);
      const first = nodes()[0];
      await update(next);
      const all = nodes().every((node) => node.classList.contains("feature"));
      const kept = nodes()[0] === first && svg.lastElementChild === overlay;
      stop();
      await update(doc);
      return { seen: seen.length, added: seen[1] > 0, all, kept };
    },
    [
      await draw(SHOP),
      await draw(SHOP.replace("orders --> stock", "component Extra\norders --> Extra\n$&")),
    ],
  );
  assert.deepEqual(out, { seen: 2, added: true, all: true, kept: true });
});

test("hover follows a primitive that changes its hook", inBrowser, async (t) => {
  const { page, doc, idOf, node, update, log, visible } = await openShop(t);
  const [shape, label] = [idOf("orders", "rectangle"), idOf("orders", "text")];
  const payments = idOf("payments", "rectangle");
  const swap = (from, to) =>
    SHOP.replace("@hook #orders alias:orders", `@hook #orders alias:${from}`).replace(
      "@hook #payments alias:payments",
      `@hook #payments alias:${to}`,
    );
  const reset = async () => {
    await update(doc);
    await page.mouse.move(0, 0);
    await node(shape).hover({ position: { x: 5, y: 5 } });
    await log();
  };

  // The hook goes to another element, and the pointer stays.
  await reset();
  await update(await draw(swap("payments", "docs")));
  assert.deepEqual(await log(), ["orders hover false"]);
  assert.equal(await visible(payments), "base");
  await page.mouse.move(0, 0);
  assert.deepEqual(await log(), []);

  // Two hooks change places.
  await reset();
  await update(await draw(swap("payments", "orders")));
  assert.deepEqual(await log(), ["orders hover false", "payments hover true"]);
  assert.equal(await visible(shape), "hover");
  assert.equal(await visible(payments), "base");
  await page.mouse.move(0, 0);
  assert.deepEqual(await log(), ["payments hover false"]);

  // The hovered label loses the hook, the outline keeps it.
  await reset();
  await node(label).hover();
  const without = structuredClone(doc);
  delete without.elements.find((e) => e.id === label).customData.excaliplantHook;
  await update(without);
  assert.deepEqual(await log(), ["orders hover false"]);
  assert.equal(await visible(shape), "base");

  // The hook is removed, first alone and then with its primitives.
  const unhooked = structuredClone(doc);
  const replaced = structuredClone(doc);
  for (const next of [unhooked, replaced]) {
    for (const e of next.elements) {
      if (e.customData?.excaliplantHook?.id !== "orders") continue;
      delete e.customData.excaliplantHook;
      if (next === replaced) e.id = `other-${e.id}`;
    }
    await reset();
    await update(next);
    assert.deepEqual(await log(), ["orders hover false"]);
  }

  // Within a hook only the last primitive under the pointer counts.
  await reset();
  await node(label).hover();
  const outline = structuredClone(doc);
  outline.elements = outline.elements.filter((e) => e.id !== shape);
  await update(outline);
  assert.deepEqual(await log(), []);
  assert.equal(await visible(idOf("orders", "text")), "base", "no hover style of its own");
  await page.mouse.move(0, 0);
  assert.deepEqual(await log(), ["orders hover false"]);
});

test("a held button that stops being one is released", inBrowser, async (t) => {
  const { page, idOf, node, update, visible } = await openShop(t);
  const shape = idOf("payments", "rectangle");
  await node(idOf("payments", "text")).hover();
  await page.mouse.down();
  assert.equal(await visible(shape), "click");
  await update(await draw(SHOP.replace(" click-mode:button", "")));
  assert.equal(await visible(shape), "hover");
  await page.mouse.up();

  // Another hook takes the place of a held button.
  await update(await draw(SHOP));
  await page.mouse.down();
  assert.equal(await visible(shape), "click");
  await update(await draw(SHOP.replaceAll("#payments", "#other")));
  assert.equal(await visible(shape), "hover");
  await page.mouse.up();
  assert.equal(await visible(shape), "hover");
});

test("attributes and nodes of the host are respected", inBrowser, async (t) => {
  const { page, doc, idOf } = await openShop(t);
  const [shape, label] = [idOf("orders", "rectangle"), idOf("orders", "text")];
  const without = await draw(SHOP.replace(/@hook #orders.*\n/g, ""));
  const renamed = await draw(SHOP.replace('"Orders"', '"Ordres"'));
  const out = await page.evaluate(
    async ([doc, without, renamed, shape, label]) => {
      const { svg, update } = window.handle;
      const at = (doc, id) =>
        svg.querySelectorAll(":scope > g > *")[doc.elements.findIndex((e) => e.id === id)];
      const [outline, text] = [at(doc, shape), at(doc, label)];
      const attributes = () => ["tabindex", "aria-label"].map((key) => outline.getAttribute(key));
      await update(without);
      const result = { unhooked: attributes() };
      outline.setAttribute("tabindex", "-1");
      outline.setAttribute("aria-label", "Host");
      await update(doc);
      result.hooked = attributes();
      await update(without);
      result.restored = attributes();
      for (const node of [outline, text]) {
        node.removeAttribute("tabindex");
        node.removeAttribute("aria-label");
      }

      await update(doc);
      // Somebody put a node into a primitive. It is drawn again when it changes.
      const inside = text.querySelector("text").parentElement;
      inside.prepend(document.createElementNS("http://www.w3.org/2000/svg", "circle"));
      await update(renamed);
      result.same = at(renamed, label) === text;
      result.equal = window.withoutInteraction(svg).isEqualNode(window.fresh(renamed));
      return result;
    },
    [doc, without, renamed, shape, label],
  );
  assert.deepEqual(out, {
    unhooked: [null, null],
    hooked: ["0", "Orders"],
    restored: ["-1", "Host"],
    same: true,
    equal: true,
  });
});

test("the font loads in a shadow root", inBrowser, async (t) => {
  const doc = await draw(SHOP);
  const font = await readFile(new URL("../assets/fonts/Excalifont-Regular.woff2", import.meta.url));
  for (const options of [{}, { fontUrl: "/fonts/a.woff2?x=1&y=2" }]) {
    const measure = async (kind) => {
      const page = await openPage(t);
      await page.route("https://example.test/fonts/**", (route) =>
        route.fulfill({ contentType: "font/woff2", body: font }),
      );
      return page.evaluate(
        async ([doc, options, kind]) => {
          const main = document.querySelector("main");
          const root = kind === "light" ? main : main.attachShadow({ mode: "open" });
          const mount = (mountOptions) => window.live.mountDiagram(root, doc, mountOptions);
          const { svg } = mount(kind === "fallback" ? { embedFont: false } : options);
          const second = mount(kind === "fallback" ? { embedFont: false } : options);
          const width = () =>
            [...svg.querySelectorAll("text")]
              .find((node) => node.textContent === "Payments")
              .getComputedTextLength();
          width();
          await document.fonts.ready;
          const result = {
            width: width(),
            fonts: [...document.fonts].map(({ family, status }) =>
              `${family} ${status}`.replaceAll('"', ""),
            ),
            styles: document.head.querySelectorAll("style").length,
          };
          second.destroy();
          return { ...result, after: width() };
        },
        [doc, options, kind],
      );
    };
    const [light, shadow, fallback] = [
      await measure("light"),
      await measure("shadow"),
      await measure("fallback"),
    ];
    assert.equal(shadow.width, light.width);
    assert.equal(shadow.after, light.width);
    assert.notEqual(shadow.width, fallback.width);
    assert.deepEqual(shadow.fonts, ["Excalifont loaded"], "one font for two diagrams");
    assert.equal(shadow.styles, 1);
    assert.equal(light.styles + fallback.styles, 0);
  }
});
