/**
 * Highlight a path through the nodes and edges of an inline excaliplant SVG,
 * and find one in a scene.
 * @module browser/path
 */

import { checkPath, createPathIndex, findPath, resolvePath } from "./path_graph.mjs";

export { findPath };

/** @typedef {import("./path_graph.mjs").PathInput} PathInput */
/** @typedef {import("./path_graph.mjs").PathState} PathState */
/** @typedef {import("./path_graph.mjs").MissingStep} MissingStep */
/** @typedef {import("./path_graph.mjs").Found} Found */

/**
 * The colours of one kind of step. `fill` is the line and the symbol, `stroke`
 * the ring around a symbol and `text` the sign inside it.
 * @typedef {object} PathColors
 * @property {string} [fill]
 * @property {string} [stroke]
 * @property {string} [text]
 */

/**
 * @typedef {object} PathOptions
 * @property {boolean} [flow] Move dashes along the highlighted edges, from the
 *   first node to the last. Off by default, and never with
 *   `prefers-reduced-motion: reduce`.
 * @property {number} [dim] Opacity of everything else, from 0 to 1. Default 0.25.
 * @property {{ path?: PathColors, ok?: PathColors, failed?: PathColors, unknown?: PathColors }} [colors]
 *   Colours as `#rgb`, `#rrggbb`, `#rrggbbaa`, `transparent` or `currentColor`.
 *   By default they come from the theme the diagram was drawn with.
 */

/**
 * Takes the highlight away, like the cleanup of `bindHooks()`. It also reports
 * what the diagram does not have.
 * @typedef {(() => void) & { readonly missing: MissingStep[] }} PathHandle
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const KINDS = ["path", "ok", "failed", "unknown"];
const COLOR = /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent|currentColor)$/;
const THEME_COLORS = /^(?:(?:path|ok|failed|unknown)=[^,;=]+,[^,;=]+,[^,;=]+;?){1,4}$/;
const ATTRIBUTE = "data-excaliplant-path";
const STATE_ATTRIBUTE = "data-excaliplant-path-state";
const SHAPES = "path, rect, ellipse, polygon, polyline, circle, line";
/** Highlights of this function, by SVG. */
const active = new WeakMap();
let scopes = 0;

/**
 * Colours for a diagram that does not say which theme it was drawn with.
 * Keywords stay readable on light and dark pages.
 * @type {Record<string, Required<PathColors>>}
 */
const FALLBACK = {
  path: { fill: "darkorange", stroke: "white", text: "black" },
  ok: { fill: "seagreen", stroke: "white", text: "white" },
  failed: { fill: "crimson", stroke: "white", text: "white" },
  unknown: { fill: "mediumpurple", stroke: "white", text: "black" },
};

/** @param {SVGSVGElement} svg */
function checkSvg(svg) {
  if (svg?.localName !== "svg" || svg.namespaceURI !== SVG_NS || !svg.ownerDocument.defaultView) {
    throw new TypeError("Expected an inline SVG element");
  }
}

/**
 * @param {unknown} options
 * @returns {{ flow: boolean, dim: number, colors: Record<string, PathColors> }}
 */
function checkOptions(options) {
  const proto =
    typeof options === "object" && options !== null ? Object.getPrototypeOf(options) : 0;
  if (options !== undefined && proto !== Object.prototype && proto !== null) {
    throw new TypeError("Expected an options object");
  }
  const value = /** @type {Record<string, any>} */ (options ?? {});
  const own = (/** @type {any} */ from, /** @type {string} */ key) =>
    from && Object.hasOwn(from, key) ? from[key] : undefined;
  const dim = own(value, "dim") ?? 0.25;
  if (typeof dim !== "number" || !(dim >= 0 && dim <= 1)) {
    throw new TypeError("dim is a number from 0 to 1");
  }
  /** @type {Record<string, PathColors>} */
  const colors = {};
  const given = own(value, "colors");
  if (given !== undefined && (typeof given !== "object" || given === null)) {
    throw new TypeError("colors is an object");
  }
  for (const kind of KINDS) {
    const one = own(given, kind);
    if (one === undefined) continue;
    colors[kind] = {};
    for (const part of /** @type {const} */ (["fill", "stroke", "text"])) {
      const color = own(one, part);
      if (color === undefined) continue;
      if (typeof color !== "string" || !COLOR.test(color)) {
        throw new TypeError(`colors.${kind}.${part} is not a colour`);
      }
      colors[kind][part] = color;
    }
  }
  return { flow: own(value, "flow") === true, dim, colors };
}

/**
 * The colours of the theme the diagram was drawn with, then the fallback.
 * @param {SVGSVGElement} svg
 * @param {Record<string, PathColors>} given
 * @returns {Record<string, Required<PathColors>>}
 */
function readColors(svg, given) {
  const written = svg.getAttribute("data-excaliplant-path-colors") ?? "";
  /** @type {Record<string, string[]>} */
  const theme = {};
  if (THEME_COLORS.test(written)) {
    for (const entry of written.split(";")) {
      const [name, list] = entry.split("=");
      if (KINDS.includes(name)) theme[name] = list.split(",");
    }
  }
  /** @type {Record<string, Required<PathColors>>} */
  const out = {};
  for (const kind of KINDS) {
    const fromTheme = theme[kind]?.every((color) => COLOR.test(color)) ? theme[kind] : null;
    const base = fromTheme
      ? { fill: fromTheme[0], stroke: fromTheme[1], text: fromTheme[2] }
      : FALLBACK[kind];
    out[kind] = { ...base, ...given[kind] };
  }
  return out;
}

/**
 * Show a path through the diagram: its nodes and edges are emphasized and
 * everything else is dimmed. It works on an SVG rendered with
 * `interactive: true`, and follows `excaliplant:update` events of a mounted
 * diagram. It changes no markup of the drawing.
 *
 * - A path is a list of node or group IDs. Between two of them the first edge
 *   that links them is highlighted, in either direction, and the one drawn from
 *   the first to the second is preferred. `edges` names edges explicitly, which
 *   decides between parallel ones.
 * - A state (`ok`, `failed`, `unknown`) is also shown without colour: a failed
 *   step has long dashes and a cross, an unknown one has dots and a diamond with
 *   a question mark, an `ok` one has a check mark. A step without a state is
 *   only emphasized.
 * - Groups that contain a highlighted node are dimmed less, so that the node
 *   keeps its surroundings. Hover and click states of hooks stay visible on
 *   dimmed elements.
 * - IDs that the diagram does not have are not an error. They are listed in
 *   `missing` of the result, and the rest of the path is shown. If nothing of
 *   the path exists, nothing is dimmed.
 * - A second call on the same SVG replaces the first one.
 * - Nodes, edges and states can arrive with an update. `missing` follows, and an
 *   `excaliplant:path` event with `{ active, missing }` as `detail` goes to the
 *   SVG when the highlight starts, ends, or `missing` changes after an update.
 *
 * @param {SVGSVGElement} svg
 * @param {PathInput} path
 * @param {PathOptions} [options]
 * @returns {PathHandle} Call it to remove the highlight.
 * @throws {TypeError} For an SVG that is not inline, or a path or options of the wrong type.
 * @public
 */
export function highlightPath(svg, path, options) {
  checkSvg(svg);
  const nothing = path === null || path === undefined;
  const request = checkPath(nothing ? {} : path);
  const { flow, dim, colors: given } = checkOptions(options);
  if (nothing) {
    // `null` takes the highlight away and shows none, so a `findPath()` result fits.
    active.get(svg)?.(true);
    return /** @type {PathHandle} */ (
      /** @type {unknown} */ (Object.defineProperty(() => {}, "missing", { get: () => [] }))
    );
  }
  // The replaced highlight leaves quietly. The new one reports itself.
  active.get(svg)?.(false);

  const page = svg.ownerDocument;
  const view = /** @type {Window & typeof globalThis} */ (page.defaultView);
  const scope = String(++scopes);
  const motion = view.matchMedia?.("(prefers-reduced-motion: reduce)");
  /** Elements that carry the marks of this highlight. @type {Set<Element>} */
  let marked = new Set();
  /** @type {Element | null} */
  let layer = null;
  let ended = false;
  /** @type {MissingStep[]} */
  let missing = [];
  let reported = "";
  /** The tops of the primitives of each logical element, and what shows one. @type {Map<string, Element[]>} */
  let byName = new Map();
  /** @type {string | null} */
  let hovered = null;
  /** @type {string | null} */
  let focused = null;
  /** Symbols are drawn after all underlays. @type {Element[]} */
  let symbols = [];
  /** Copies of marks above the underlay, with the mark each one shows. @type {Map<Element, Element>} */
  let copies = new Map();
  /** The SVG had no layout when it was painted. */
  let waiting = false;

  /** @param {string} name @param {Record<string, string | number>} attributes */
  function make(name, attributes = {}) {
    const el = page.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
    return el;
  }

  /** @param {boolean} on */
  function announce(on) {
    const text = JSON.stringify(missing);
    if (on && text === reported) return;
    reported = text;
    svg.dispatchEvent(
      new view.CustomEvent("excaliplant:path", {
        bubbles: true,
        detail: { active: on, missing: structuredClone(missing) },
      }),
    );
  }

  function style() {
    const context = dim + (1 - dim) * 0.5;
    const reveal = Math.max(dim, 0.9);
    const own = `svg[data-excaliplant-path-scope="${scope}"]`;
    const dimmed = `${own} [${ATTRIBUTE}="dim"]`;
    return [
      `${dimmed}{opacity:${dim}}`,
      `${own} [${ATTRIBUTE}="context"]{opacity:${context}}`,
      // Hover, focus and a variant of a hook reveal all primitives of an element.
      `${dimmed}[${ATTRIBUTE}-reveal]{opacity:${reveal}}`,
      `${own} [${ATTRIBUTE}-flow]{animation:excaliplant-path-flow 1.2s linear infinite}`,
      `${own} [${ATTRIBUTE}-flow="reverse"]{animation-direction:reverse}`,
      "@keyframes excaliplant-path-flow{to{stroke-dashoffset:-28}}",
      "@media (prefers-reduced-motion:reduce){",
      `${own} [${ATTRIBUTE}-flow]{animation:none}}`,
    ].join("");
  }

  /** The logical element of a node in the diagram. @param {unknown} target @returns {string | null} */
  function nameOf(target) {
    if (!(target instanceof view.Element) || target.closest("svg") !== svg) return null;
    const named = "[data-excaliplant-key]";
    const el = target.closest(named) ?? target.querySelector(named);
    const key = el?.getAttribute("data-excaliplant-key");
    if (!el || key === null || key === undefined) return null;
    return `${el.getAttribute("data-excaliplant-kind") === "edge" ? "edge" : "vertex"}\n${key}`;
  }

  /** Show all primitives of an element that is hovered, focused or in a hook state. */
  function syncReveal() {
    if (ended) return;
    const names = new Set([hovered, focused]);
    const shown = `[data-excaliplant-variant]:not([data-excaliplant-variant="base"]):not([display])`;
    for (const variant of svg.querySelectorAll(shown)) names.add(nameOf(variant));
    for (const [name, tops] of byName) {
      for (const top of tops) top.toggleAttribute(`${ATTRIBUTE}-reveal`, names.has(name));
    }
    syncMarks();
  }

  /**
   * Status symbols can change while the highlight is shown. The ones that
   * `setStatus()` drew look like their node, and a copy hides with its mark.
   */
  function syncMarks() {
    for (const el of svg.querySelectorAll("[data-excaliplant-live-status]")) {
      const top = byName.get(`vertex\n${el.getAttribute("data-excaliplant-key")}`)?.[0];
      const mark = top?.getAttribute(ATTRIBUTE);
      if (!top || !mark || el.closest("svg") !== svg) continue;
      el.setAttribute(ATTRIBUTE, mark);
      el.toggleAttribute(`${ATTRIBUTE}-reveal`, top.hasAttribute(`${ATTRIBUTE}-reveal`));
      marked.add(el);
    }
    for (const [copy, mark] of copies) {
      const display = mark.getAttribute("display");
      if (display === copy.getAttribute("display")) continue;
      if (display === null) copy.removeAttribute("display");
      else copy.setAttribute("display", display);
    }
  }

  /** Put the layer above the drawing and below the symbols of `setStatus()`. @param {Element} el */
  function insertLayer(el) {
    const live = [...svg.children].find((child) =>
      child.hasAttribute("data-excaliplant-live-status-layer"),
    );
    svg.insertBefore(el, live ?? null);
  }

  /**
   * Status symbols and badges sit on the outline, so the underlay would cover
   * them. Copies above it keep them readable.
   * @param {Element[]} elements
   */
  function drawMarks(elements) {
    for (const el of elements) {
      if (!layer || !el.hasAttribute("data-excaliplant-mark")) continue;
      const copy = /** @type {Element} */ (el.cloneNode(true));
      // Only the picture: no names, texts for screen readers, links or hit regions.
      for (const part of copy.querySelectorAll(
        'title, [aria-hidden="true"], [data-excaliplant-variant]:not([data-excaliplant-variant="base"])',
      )) {
        part.remove();
      }
      for (const link of copy.querySelectorAll("a")) link.replaceWith(...link.childNodes);
      for (const part of [copy, ...copy.querySelectorAll("*")]) {
        for (const { name } of [...part.attributes]) {
          if (/^(?:data-|aria-|on|(?:id|role|tabindex|class|pointer-events)$)/.test(name)) {
            part.removeAttribute(name);
          }
        }
      }
      copy.setAttribute(ATTRIBUTE, "mark");
      copy.setAttribute("aria-hidden", "true");
      layer.append(copy);
      copies.set(copy, el);
    }
  }

  /** @param {Event} event */
  function pointer(event) {
    const at =
      event.type === "pointerover"
        ? event.target
        : /** @type {PointerEvent} */ (event).relatedTarget;
    hovered = nameOf(at);
    syncReveal();
  }

  /** @param {Event} event */
  function focus(event) {
    focused =
      event.type === "focusin"
        ? nameOf(event.target)
        : nameOf(/** @type {FocusEvent} */ (event).relatedTarget);
    syncReveal();
  }

  /** What is drawn now, from the attributes of the primitives. */
  function scan() {
    /** @type {{ el: Element, top: Element, kind: string, key: string }[]} */
    const primitives = [];
    /** @type {Element | null} */
    let scene = null;
    for (const el of svg.querySelectorAll("[data-excaliplant-kind]")) {
      const kind = el.getAttribute("data-excaliplant-kind");
      const key = el.getAttribute("data-excaliplant-key");
      if (!kind || key === null || el.closest("svg") !== svg) continue;
      if (!scene) {
        /** @type {Element} */
        let up = el;
        while (up.parentElement && up.parentElement !== /** @type {Element} */ (svg)) {
          up = up.parentElement;
        }
        scene = up.parentElement === /** @type {Element} */ (svg) ? up : null;
        if (!scene) continue;
      }
      let top = el;
      while (top.parentElement && top.parentElement !== scene) top = top.parentElement;
      if (top.parentElement !== scene) continue;
      primitives.push({ el, top, kind, key });
    }
    return { primitives, scene };
  }

  /** @param {Element[]} elements @returns {{ x: number, y: number, width: number, height: number } | null} */
  function boxOf(elements) {
    let box = null;
    for (const el of elements) {
      let b;
      try {
        b = /** @type {SVGGraphicsElement} */ (el).getBBox();
      } catch {
        continue;
      }
      if (!b.width && !b.height) continue;
      box = box
        ? (() => {
            const x = Math.min(box.x, b.x);
            const y = Math.min(box.y, b.y);
            return {
              x,
              y,
              width: Math.max(box.x + box.width, b.x + b.width) - x,
              height: Math.max(box.y + box.height, b.y + b.height) - y,
            };
          })()
        : { x: b.x, y: b.y, width: b.width, height: b.height };
    }
    return box;
  }

  function unmark() {
    for (const el of marked) {
      el.removeAttribute(ATTRIBUTE);
      el.removeAttribute(STATE_ATTRIBUTE);
      el.removeAttribute(`${ATTRIBUTE}-reveal`);
    }
    marked = new Set();
    byName = new Map();
  }

  function refresh() {
    if (ended) return;
    unmark();
    layer?.remove();
    layer = null;
    copies = new Map();
    svg.removeAttribute("data-excaliplant-path-scope");

    const { primitives, scene } = scan();
    const index = createPathIndex(
      primitives.map(({ el, kind, key }) => ({
        kind,
        id: key,
        from: el.getAttribute("data-excaliplant-from") ?? undefined,
        to: el.getAttribute("data-excaliplant-to") ?? undefined,
      })),
    );
    const plan = resolvePath(index, request);
    missing = plan.missing;
    if (scene && (plan.nodes.size || plan.edges.size)) paint(scene, primitives, plan);
    announce(true);
  }

  /**
   * @param {Element} scene
   * @param {ReturnType<typeof scan>["primitives"]} primitives
   * @param {import("./path_graph.mjs").ResolvedPath} plan
   */
  function paint(scene, primitives, plan) {
    /** @type {Map<string, Element[]>} */
    const byElement = new Map();
    /** @type {Map<Element, string>} */
    const tops = new Map();
    for (const { el, top, kind, key } of primitives) {
      const name = `${kind === "edge" ? "edge" : "vertex"}\n${key}`;
      byElement.set(name, [...(byElement.get(name) ?? []), el]);
      if (!tops.has(top)) tops.set(top, name);
    }
    const stepTops = new Set();
    for (const [top, name] of tops) {
      const [what, ...rest] = name.split("\n");
      const key = rest.join("\n");
      if (what === "edge" ? plan.edges.has(key) : plan.nodes.has(key)) stepTops.add(top);
    }

    // Without layout there are no boxes. The highlight is drawn when the SVG shows.
    waiting = svg.getClientRects().length === 0;

    // A group around a step stays easier to see than the rest.
    /** @type {Set<Element>} */
    const around = new Set();
    /** @type {Set<Element>} */
    const aroundTops = new Set();
    const stepBoxes = waiting
      ? []
      : [...plan.nodes.keys()]
          .map((id) => boxOf(byElement.get(`vertex\n${id}`) ?? []))
          .filter((box) => box !== null);
    if (stepBoxes.length) {
      /** @type {Map<string, string>} */
      const kinds = new Map(primitives.map(({ kind, key }) => [key, kind]));
      for (const [name, elements] of byElement) {
        const key = name.slice(name.indexOf("\n") + 1);
        if (!name.startsWith("vertex") || kinds.get(key) !== "group" || plan.nodes.has(key)) {
          continue;
        }
        const box = boxOf(elements);
        if (
          box &&
          stepBoxes.some(
            (inner) =>
              inner.x >= box.x - 1 &&
              inner.y >= box.y - 1 &&
              inner.x + inner.width <= box.x + box.width + 1 &&
              inner.y + inner.height <= box.y + box.height + 1,
          )
        ) {
          for (const el of elements) around.add(el);
        }
      }
    }

    for (const { el, top } of primitives) if (around.has(el)) aroundTops.add(top);
    for (const top of scene.children) {
      const name = tops.get(top);
      const key = name?.slice(name.indexOf("\n") + 1);
      /** @type {string} */
      let mark = "dim";
      if (stepTops.has(top)) {
        mark = "step";
        const state = name?.startsWith("edge")
          ? plan.edges.get(/** @type {string} */ (key))?.state
          : plan.nodes.get(/** @type {string} */ (key));
        if (state) top.setAttribute(STATE_ATTRIBUTE, state);
      } else if (aroundTops.has(top)) {
        mark = "context";
      }
      top.setAttribute(ATTRIBUTE, mark);
      marked.add(top);
      if (name) byName.set(name, [...(byName.get(name) ?? []), top]);
    }
    syncReveal();
    if (waiting) {
      svg.setAttribute("data-excaliplant-path-scope", scope);
      layer = make("g", { "data-excaliplant-path-layer": "", "pointer-events": "none" });
      const sheet = make("style");
      sheet.textContent = style();
      layer.append(sheet);
      insertLayer(layer);
      return;
    }

    svg.setAttribute("data-excaliplant-path-scope", scope);
    layer = make("g", {
      "data-excaliplant-path-layer": "",
      "pointer-events": "none",
    });
    const transform = scene.getAttribute("transform");
    if (transform) layer.setAttribute("transform", transform);
    const sheet = make("style");
    sheet.textContent = style();
    layer.append(sheet);
    insertLayer(layer);
    const palette = readColors(svg, given);
    const motionOk = flow && !motion?.matches;
    symbols = [];

    for (const [id, step] of plan.edges) {
      drawEdge(byElement.get(`edge\n${id}`) ?? [], step, palette[step.state ?? "path"], motionOk);
    }
    for (const [id, state] of plan.nodes) {
      drawNode(byElement.get(`vertex\n${id}`) ?? [], state, palette[state ?? "path"]);
    }
    for (const id of plan.nodes.keys()) drawMarks(byElement.get(`vertex\n${id}`) ?? []);
    // Symbols come last, so that no underlay tints them.
    layer.append(...symbols);
    syncMarks();
  }

  /** The dash pattern that tells a state without colour. @param {PathState | null} state @param {number} width */
  function pattern(state, width) {
    if (state === "failed")
      return { "stroke-dasharray": `${width * 1.6} ${width}`, "stroke-linecap": "butt" };
    if (state === "unknown")
      return { "stroke-dasharray": `0.01 ${width * 1.9}`, "stroke-linecap": "round" };
    return { "stroke-linecap": "round" };
  }

  /**
   * A copy of a stroked shape that only draws the underlay.
   * @param {Element} shape
   * @param {PathState | null} state
   * @param {PathColors} colors
   * @param {string} [d]
   */
  function underlay(shape, state, colors, d) {
    const own = Number.parseFloat(shape.getAttribute("stroke-width") ?? "") || 2;
    const width = Math.min(own, 20) + 6;
    const copy = shape.cloneNode(false);
    const el = /** @type {Element} */ (copy);
    for (const { name } of [...el.attributes]) {
      if (!/^(?:d|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|points|transform)$/.test(name)) {
        el.removeAttribute(name);
      }
    }
    if (d !== undefined) el.setAttribute("d", d);
    for (const [key, value] of Object.entries({
      fill: "none",
      stroke: colors.fill ?? "",
      "stroke-width": width,
      "stroke-linejoin": "round",
      opacity: 0.5,
      ...pattern(state, width),
    })) {
      el.setAttribute(key, String(value));
    }
    el.setAttribute(ATTRIBUTE, "underlay");
    el.setAttribute("aria-hidden", "true");
    return { el, width };
  }

  /**
   * The shapes that are seen: not the hit region of a hook, and the base variant.
   * @param {Element} primitive
   */
  function shapesOf(primitive) {
    return [...primitive.querySelectorAll(SHAPES)].filter((shape) => {
      for (
        let up = shape.parentElement;
        up && up !== primitive.parentElement;
        up = up.parentElement
      ) {
        if (up.getAttribute("aria-hidden") === "true") return false;
        const variant = up.getAttribute("data-excaliplant-variant");
        if (variant !== null && variant !== "base") return false;
      }
      return true;
    });
  }

  /** @param {Element} shape */
  function stroked(shape) {
    const stroke = shape.getAttribute("stroke");
    return stroke !== null && stroke !== "none" && shape.getAttribute("stroke-width") !== "0";
  }

  /** Segments of a rough line without the second pass over each. @param {string} d */
  function strokes(d) {
    const number = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;
    /** @type {{ d: string, a: number[] }[]} */
    const kept = [];
    for (const part of d.split(/(?=[Mm])/)) {
      const numbers = part.match(number)?.map(Number);
      if (!numbers || numbers.length < 4) continue;
      const a = [numbers[0], numbers[1], numbers.at(-2), numbers.at(-1)];
      const before = kept.at(-1)?.a;
      if (before && a.every((value, i) => Math.abs(value - before[i]) < 6)) continue;
      kept.push({ d: part.trim(), a: /** @type {number[]} */ (a) });
    }
    return kept;
  }

  /**
   * @param {Element[]} elements Primitives of the edge.
   * @param {{ state: PathState | null, forward: boolean }} step
   * @param {Required<PathColors>} colors
   * @param {boolean} flowing
   */
  function drawEdge(elements, { state, forward }, colors, flowing) {
    const lines = elements
      .flatMap((el) => shapesOf(el).filter((shape) => shape.matches("path, polyline, line")))
      .filter(stroked);
    let best = null;
    let size = -1;
    for (const line of lines) {
      let box;
      try {
        box = /** @type {SVGGraphicsElement} */ (line).getBBox();
      } catch {
        continue;
      }
      const length = Math.hypot(box.width, box.height);
      if (length > size) [best, size] = [line, length];
    }
    if (!best || !layer) return;
    const segments = best.localName === "path" ? strokes(best.getAttribute("d") ?? "") : [];
    const d = segments.length ? segments.map((s) => s.d).join(" ") : undefined;
    const { el, width } = underlay(best, state, colors, d);
    layer.append(el);
    if (flowing && state !== "failed" && state !== "unknown") {
      const spark = /** @type {Element} */ (el.cloneNode(false));
      for (const [key, value] of Object.entries({
        stroke: colors.stroke,
        "stroke-width": Math.max(2, width / 3),
        "stroke-dasharray": "0.01 14",
        "stroke-linecap": "round",
        opacity: 0.9,
        [`${ATTRIBUTE}-flow`]: forward ? "forward" : "reverse",
      })) {
        spark.setAttribute(key, String(value));
      }
      layer.append(spark);
    }
    if (!state) return;
    // On the line, away from its label. A self-loop can have the label anywhere.
    const label = boxOf(elements.filter((other) => other.querySelector("text")));
    const parts = segments.map((s) => s.d);
    /** @type {{ x: number, y: number } | null} */
    let point = null;
    let blocked = false;
    let freeSpot = false;
    for (const at of [0.5, 0.3, 0.7, 0.15, 0.85]) {
      const found = pointAlong(parts, best, at);
      if (!found) break;
      point ??= found;
      const near =
        label &&
        found.x > label.x - 12 &&
        found.x < label.x + label.width + 12 &&
        found.y > label.y - 12 &&
        found.y < label.y + label.height + 12;
      if (!near) {
        point = found;
        freeSpot = true;
        break;
      }
      blocked = true;
    }
    // The label covers the whole line, as on a self-loop: beside it.
    if (blocked && label && point && !freeSpot) {
      point = { x: label.x - 14, y: label.y + label.height / 2 };
    }
    if (point) symbols.push(marker(state, colors, point.x, point.y));
  }

  /** @param {string[]} parts @param {Element} fallback @param {number} fraction */
  function pointAlong(parts, fallback, fraction) {
    if (!layer) return null;
    if (!parts.length) {
      try {
        const b = /** @type {SVGGraphicsElement} */ (fallback).getBBox();
        return { x: b.x + b.width * fraction, y: b.y + b.height * fraction };
      } catch {
        return null;
      }
    }
    const temp = /** @type {SVGPathElement} */ (make("path"));
    layer.append(temp);
    try {
      const lengths = parts.map((part) => {
        temp.setAttribute("d", part);
        return temp.getTotalLength();
      });
      let left = lengths.reduce((a, b) => a + b, 0) * fraction;
      for (const [i, part] of parts.entries()) {
        if (left <= lengths[i] || i === parts.length - 1) {
          temp.setAttribute("d", part);
          const { x, y } = temp.getPointAtLength(Math.min(left, lengths[i]));
          return { x, y };
        }
        left -= lengths[i];
      }
    } finally {
      temp.remove();
    }
    return null;
  }

  /**
   * @param {Element[]} elements Primitives of the node or group.
   * @param {PathState | null} state
   * @param {Required<PathColors>} colors
   */
  function drawNode(elements, state, colors) {
    if (!layer) return;
    const outline = outlineOf(elements);
    for (const shape of outline) layer.append(underlay(shape, state, colors).el);
    const box = state ? boxOf(elements) : null;
    if (box) {
      const { x, y } = onOutline(outline, box);
      symbols.push(marker(state, colors, x, y));
    }
  }

  /**
   * The outer outline of a node: of each primitive its last stroked shape, since
   * a hatch fill is drawn before the outline, and without small parts such as
   * the icon of a component.
   * @param {Element[]} elements
   */
  function outlineOf(elements) {
    /** @type {{ shape: Element, area: number }[]} */
    const found = [];
    for (const el of elements) {
      if (el.hasAttribute("data-excaliplant-mark")) continue;
      const shape = shapesOf(el).filter(stroked).at(-1);
      if (!shape) continue;
      let area = 0;
      try {
        const b = /** @type {SVGGraphicsElement} */ (shape).getBBox();
        area = b.width * b.height;
      } catch {
        // Keep it.
      }
      found.push({ shape, area });
    }
    const most = Math.max(0, ...found.map(({ area }) => area));
    return found.filter(({ area }) => area >= most * 0.25).map(({ shape }) => shape);
  }

  /**
   * The point of the outline nearest to the top left corner of the box: the
   * corner of a rectangle, and a point at 45 degrees on an ellipse or a cloud.
   * @param {Element[]} outline
   * @param {{ x: number, y: number }} corner
   */
  function onOutline(outline, corner) {
    let best = { x: corner.x, y: corner.y };
    let nearest = Infinity;
    for (const shape of outline) {
      const geometry = /** @type {SVGGeometryElement} */ (shape);
      try {
        const total = geometry.getTotalLength();
        const steps = Math.min(240, Math.max(16, Math.ceil(total / 6)));
        for (let i = 0; i <= steps; i++) {
          const p = geometry.getPointAtLength((total * i) / steps);
          const d = Math.hypot(p.x - corner.x, p.y - corner.y);
          if (d < nearest) [best, nearest] = [{ x: p.x, y: p.y }, d];
        }
      } catch {
        // No geometry: the corner stays.
      }
    }
    return best;
  }

  /**
   * A small symbol: a disc with a check mark, a disc with a cross, or a
   * diamond with a question mark.
   * @param {PathState | null} state
   * @param {Required<PathColors>} colors
   * @param {number} x
   * @param {number} y
   */
  function marker(state, colors, x, y) {
    const label = `Step ${state}`;
    const group = make("g", {
      transform: `translate(${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100})`,
      "aria-label": label,
      [ATTRIBUTE]: "marker",
      "data-excaliplant-path-marker": String(state),
    });
    group.setAttribute("role", "img");
    const title = make("title");
    title.textContent = label;
    group.append(title);
    const sign = {
      fill: "none",
      stroke: colors.text,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    };
    if (state === "unknown") {
      group.append(
        make("polygon", {
          points: "0,-12 12,0 0,12 -12,0",
          fill: colors.stroke,
          stroke: colors.stroke,
          "stroke-width": 1.5,
          "stroke-linejoin": "round",
        }),
        make("polygon", { points: "0,-9.5 9.5,0 0,9.5 -9.5,0", fill: colors.fill, stroke: "none" }),
        make("path", {
          ...sign,
          d: "M-2.8 -2.4 C-2.8 -5.6 2.8 -5.6 2.8 -2.4 C2.8 0 0 0.4 0 2.6",
          "stroke-width": 1.9,
        }),
        make("circle", { cx: 0, cy: 5.6, r: 1.2, fill: colors.text }),
      );
      return group;
    }
    group.append(
      make("circle", { r: 10.5, fill: colors.stroke }),
      make("circle", { r: 9, fill: colors.fill }),
    );
    group.append(
      state === "failed"
        ? make("path", {
            ...sign,
            d: "M-3.6 -3.6 L3.6 3.6 M3.6 -3.6 L-3.6 3.6",
            "stroke-width": 2.2,
          })
        : make("path", { ...sign, d: "M-4.2 0.4 L-1.2 3.4 L4.4 -3", "stroke-width": 2.2 }),
    );
    return group;
  }

  svg.addEventListener("excaliplant:update", refresh);
  svg.addEventListener("pointerover", pointer);
  svg.addEventListener("pointerout", pointer);
  svg.addEventListener("focusin", focus);
  svg.addEventListener("focusout", focus);
  motion?.addEventListener?.("change", refresh);
  // Hooks show and hide their variants with `display`, and `setStatus()` the
  // symbols of the scene. It also adds its own.
  const watcher = new view.MutationObserver(syncReveal);
  watcher.observe(svg, {
    attributes: true,
    attributeFilter: ["display"],
    childList: true,
    subtree: true,
  });
  // Draw what could not be drawn while the SVG was not shown.
  let shown = svg.getClientRects().length > 0;
  const sizes = view.ResizeObserver
    ? new view.ResizeObserver(() => {
        const now = svg.getClientRects().length > 0;
        if (now && !shown && waiting) refresh();
        shown = now;
      })
    : null;
  sizes?.observe(svg);

  /** @param {boolean} notify */
  function stop(notify) {
    if (ended) return;
    ended = true;
    svg.removeEventListener("excaliplant:update", refresh);
    svg.removeEventListener("pointerover", pointer);
    svg.removeEventListener("pointerout", pointer);
    svg.removeEventListener("focusin", focus);
    svg.removeEventListener("focusout", focus);
    motion?.removeEventListener?.("change", refresh);
    watcher.disconnect();
    sizes?.disconnect();
    unmark();
    layer?.remove();
    layer = null;
    if (active.get(svg) === stop) {
      active.delete(svg);
      svg.removeAttribute("data-excaliplant-path-scope");
      if (notify) announce(false);
    }
  }

  const clear = /** @type {PathHandle} */ (
    /** @type {unknown} */ (
      Object.defineProperty(() => stop(true), "missing", { get: () => structuredClone(missing) })
    )
  );
  active.set(svg, stop);
  refresh();
  return clear;
}
