/**
 * Mount a diagram in a page and update it in place.
 * @module browser/live
 */

import { fontFaceRule, planSvg, wrapSvg } from "../render/svg.mjs";
import { bindHooks } from "./hooks.mjs";
import { patchNode, placeNode } from "./patch.mjs";
import {
  diffOrder,
  elementId,
  keyElements,
  sameData,
  sceneDocument,
  snapshot,
} from "./scene_diff.mjs";

export { diffScenes } from "./scene_diff.mjs";

/** @typedef {import("./scene_diff.mjs").Scene} Scene */
/** @typedef {import("./scene_diff.mjs").SceneDiff} SceneDiff */
/** @typedef {import("../render/svg.mjs").SvgPlan} SvgPlan */

/**
 * SVG options for every render of a mounted diagram. It is always interactive.
 * @typedef {Omit<import("../render/svg.mjs").SvgOptions, "interactive">} MountOptions
 */

/**
 * @typedef {object} DiagramHandle
 * @property {SVGSVGElement} svg The inline SVG. It stays the same element.
 * @property {(result: Scene | PromiseLike<Scene>) => Promise<boolean>} update
 *   Show another render. A result is shown before the call returns, a promise
 *   when it resolves. The outcome is `false` if a later call was shown before,
 *   or the diagram was destroyed. If the promise rejects or the result cannot
 *   be drawn, the diagram stays as it is and the outcome rejects.
 * @property {() => void} destroy Remove the SVG, unbind its hooks and end
 *   `enableConnect()`, `enableDrag()` and `enableGroups()` on it.
 */

/**
 * A scene element as it was drawn last. Unsupported ones have no markup and no
 * node.
 * @typedef {{ data: any, markup: string, node: Element | null }} Entry
 */

/** Styles added to a document, by their CSS. @type {WeakMap<Document, Map<string, Element>>} */
const documentFonts = new WeakMap();

/**
 * Browsers ignore `@font-face` in a shadow tree but use the fonts of its
 * document there. The font stays for other diagrams and later mounts.
 * @param {Document} page
 * @param {string} css
 */
function addDocumentFont(page, css) {
  const added = documentFonts.get(page) ?? new Map();
  documentFonts.set(page, added);
  if (!css || added.get(css)?.isConnected) return;
  const style = page.createElement("style");
  style.textContent = css;
  (page.head ?? page.documentElement).append(style);
  added.set(css, style);
}

/**
 * Add a diagram as inline SVG at the end of a container and keep it up to date.
 * Hooks are bound as with `bindHooks()`.
 *
 * An update touches only the SVG nodes of elements that look different, were
 * added, removed or moved in the drawing order. Afterwards the SVG gets a
 * non-bubbling `excaliplant:update` CustomEvent with a {@link SceneDiff} of the
 * drawn elements as `detail`.
 * @param {Element | ShadowRoot} container Its other content stays.
 * @param {Scene} result
 * @param {MountOptions} [options]
 * @returns {DiagramHandle}
 * @public
 */
export function mountDiagram(container, result, options = {}) {
  const page = container?.ownerDocument;
  const view = page?.defaultView;
  if (!view || typeof container.append !== "function") {
    throw new TypeError("Expected a container element in a page");
  }
  const { padding, background, embedFont, fontUrl } = options;
  const svgOptions = { padding, background, embedFont, fontUrl, interactive: true };

  /** Parse without running scripts or loading anything. @param {string} markup */
  function parse(markup) {
    const template = page.createElement("template");
    template.innerHTML = markup;
    return template.content.firstElementChild;
  }

  let plan = planSvg(sceneDocument(result), svgOptions);
  /** @type {Map<string, Entry>} */
  let entries = new Map();
  for (const [key, el] of keyElements(plan.elements)) {
    entries.set(key, { data: snapshot(el), markup: plan.renderElement(el), node: null });
  }
  const body = [...entries.values()].map(({ markup }) => markup).join("");
  const svg = /** @type {SVGSVGElement} */ (parse(wrapSvg(plan, body, svgOptions)));
  const scene = svg.lastElementChild;
  /** @type {Element | null} */
  let backdrop = plan.background === "transparent" ? null : scene.previousElementSibling;
  drawnKeys(entries).forEach((key, i) => (entries.get(key).node = scene.children[i]));

  /** Size, position and background. @param {SvgPlan} next */
  function drawFrame(next) {
    const last = plan;
    const resized = last.width !== next.width || last.height !== next.height;
    if (resized || last.background !== next.background) {
      backdrop?.remove();
      backdrop = null;
      if (next.background !== "transparent") {
        const frame = parse(wrapSvg(next, "", { embedFont: false }));
        backdrop = frame.lastElementChild.previousElementSibling;
        svg.insertBefore(backdrop, scene);
      }
    }
    /** @param {string} key @param {(plan: SvgPlan) => string} read */
    const resize = (key, read) => {
      // A host that sizes or zooms the SVG itself has the last word.
      if (svg.getAttribute(key) === read(last)) svg.setAttribute(key, read(next));
    };
    if (resized) {
      resize("viewBox", ({ width, height }) => `0 0 ${width} ${height}`);
      resize("width", ({ width }) => String(width));
      resize("height", ({ height }) => String(height));
    }
    const moved = last.transform !== next.transform;
    if (moved) scene.setAttribute("transform", next.transform);
    // The colours for `highlightPath()` follow the theme of the scene.
    const recolored = last.rootAttributes !== next.rootAttributes;
    if (recolored) {
      const name = "data-excaliplant-path-colors";
      const value = / data-excaliplant-path-colors="([^"]*)"/.exec(next.rootAttributes)?.[1];
      if (value === undefined) svg.removeAttribute(name);
      else svg.setAttribute(name, value);
    }
    return resized || moved || recolored || last.background !== next.background;
  }

  /** @param {Scene} result */
  function draw(result) {
    const next = planSvg(sceneDocument(result), svgOptions);
    // Outline arrowheads are filled with the background.
    const repaint = next.background !== plan.background;
    /** @type {Map<string, Entry>} */
    const nextEntries = new Map();
    /** @type {string[]} */
    const rendered = [];
    for (const [key, el] of keyElements(next.elements)) {
      const last = entries.get(key);
      const same = last && sameData(last.data, el);
      if (same && !repaint) {
        nextEntries.set(key, last);
        continue;
      }
      const markup = next.renderElement(el);
      const data = same ? last.data : snapshot(el);
      const node = last?.markup === markup ? last.node : null;
      nextEntries.set(key, { data, markup, node });
      if (markup && !node) rendered.push(key);
    }
    const order = drawnKeys(nextEntries);
    const { added, removed, moved } = diffOrder(drawnKeys(entries), order);
    const changed = rendered.filter((key) => entries.get(key)?.markup);

    // Everything that can fail on a bad scene is done. Now change the page.
    const markup = [
      ...changed.map((key) => entries.get(key).markup),
      ...rendered.map((key) => nextEntries.get(key).markup),
    ];
    const nodes = markup.length ? [...parse(`<svg>${markup.join("")}</svg>`).children] : [];
    const restoreFocus = keepFocus();
    for (const key of removed) entries.get(key).node.remove();
    const before = new Map(changed.map((key, i) => [key, nodes[i]]));
    rendered.forEach((key, i) => {
      const entry = nextEntries.get(key);
      const after = nodes[changed.length + i];
      const last = entries.get(key)?.node;
      entry.node = last ? patchNode(last, before.get(key), after) : after;
    });
    const unplaced = new Set([...added, ...moved]);
    /** @type {Element | null} */
    let following = null;
    for (const key of order.reverse()) {
      const { node } = nextEntries.get(key);
      if (unplaced.has(key)) placeNode(scene, node, following);
      following = node;
    }
    const reframed = drawFrame(next);
    plan = next;
    entries = nextEntries;

    if (!rendered.length && !unplaced.size && !removed.length && !reframed) return;
    /** @type {SceneDiff} */
    const detail = {
      added: added.map(elementId),
      removed: removed.map(elementId),
      changed: changed.map(elementId),
      moved: moved.map(elementId),
    };
    restoreFocus();
    svg.dispatchEvent(new view.CustomEvent("excaliplant:update", { detail }));
    // The listeners made new primitives focusable again.
    restoreFocus();
  }

  /**
   * Remember what has focus.
   * @returns {() => void} Focus it again if an update took the focus away. If it
   *   is gone or no control anymore, focus another control in the same primitive
   *   or in one of the same node, group or edge.
   */
  function keepFocus() {
    const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
    const focused = /** @type {SVGElement | null} */ (root.activeElement ?? null);
    if (!focused || !svg.contains(focused)) return () => {};
    /** @type {Element} */
    let primitive = focused;
    while (primitive !== svg && primitive.parentElement !== scene) {
      primitive = primitive.parentElement;
    }
    const element = logicalElement(primitive);
    return () => {
      const active = root.activeElement === focused;
      // A listener or the user has moved on.
      if (!active && page.activeElement && page.activeElement !== page.body) return;
      if (svg.contains(focused) && focused.matches("[tabindex], a[href]")) {
        if (!active) focused.focus({ preventScroll: true });
        return;
      }
      if (primitive === svg) return;
      const candidates = [...scene.children].filter(
        (node) => node === primitive || (element && logicalElement(node) === element),
      );
      const controls = candidates.flatMap((node) => [node, ...node.querySelectorAll("a")]);
      const target =
        controls.find((node) => node.getAttribute("tabindex") === "0") ??
        controls.find((node) => node.matches("a[href]:not([tabindex])"));
      /** @type {SVGElement} */ (target)?.focus({ preventScroll: true });
    };
  }

  /** The number of the last `update()` call, and of the one that is shown. */
  let calls = 0;
  let shown = 0;
  let drawing = false;
  let destroyed = false;
  /** @type {{ call: number, result: Scene, resolve: (value: boolean | Promise<boolean>) => void } | null} */
  let waiting = null;

  /** @param {number} call @param {Scene} result @returns {Promise<boolean>} */
  async function show(call, result) {
    if (destroyed || call < shown) return false;
    if (drawing) {
      // Called by a listener. Finish the current update first.
      waiting?.resolve(false);
      return new Promise((resolve) => (waiting = { call, result, resolve }));
    }
    drawing = true;
    try {
      draw(result);
      shown = call;
    } finally {
      drawing = false;
      const next = waiting;
      waiting = null;
      next?.resolve(show(next.call, next.result));
    }
    return true;
  }

  container.append(svg);
  if (svg.getRootNode() instanceof view.ShadowRoot) {
    addDocumentFont(page, fontFaceRule(svgOptions));
  }
  const unbind = bindHooks(svg);
  return {
    svg,
    async update(result) {
      const call = ++calls;
      if (typeof (/** @type {any} */ (result)?.then) !== "function") {
        return show(call, /** @type {Scene} */ (result));
      }
      try {
        result = await result;
      } catch (error) {
        if (destroyed || call < shown) return false;
        throw error;
      }
      return show(call, result);
    },
    destroy() {
      destroyed = true;
      // `enableConnect()`, `enableDrag()` and `enableGroups()` leave their cleanup here. It
      // runs before the one of the hooks, which may keep attributes that they added.
      for (const feature of ["connect", "drag", "groups"])
        /** @type {any} */ (svg)[Symbol.for(`excaliplant.${feature}`)]?.();
      unbind();
      svg.remove();
    },
  };
}

/** @param {Map<string, Entry>} entries */
function drawnKeys(entries) {
  return [...entries].filter(([, { markup }]) => markup).map(([key]) => key);
}

/** The node, group or edge of a primitive. @param {Element} primitive */
function logicalElement(primitive) {
  // A link can be around the group that has the attributes.
  const named = "[data-excaliplant-key]";
  const element = primitive.matches(named) ? primitive : primitive.querySelector(named);
  if (!element) return null;
  const read = (/** @type {string} */ name) => element.getAttribute(`data-excaliplant-${name}`);
  return `${read("kind")} ${read("key")}`;
}
