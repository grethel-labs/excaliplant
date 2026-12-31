/**
 * Shows nodes and groups of an inline SVG away from their place, with everything
 * that belongs to them, without changing the drawing itself.
 * @module browser/drag_view
 */

import { grow, make, stroked } from "./connect_overlay.mjs";
import { carry, cornersOf, follow, nearest, pointAt } from "./drag_edges.mjs";
import { readThemeColors } from "./theme_colors.mjs";

/** @typedef {import("./connect_overlay.mjs").Point} Point */
/** @typedef {import("./connect_overlay.mjs").Box} Box */

/**
 * The line of an edge: its corners, and per arrowhead whether it is at the end.
 * @typedef {{ points: Point[], line: Element, heads: { el: Element, atEnd: boolean }[] }} Shaft
 */
/** @typedef {{ from: string, to: string, parts: Element[], shaft: Shaft | null | undefined }} Edge */
/**
 * The picture of a moved edge. It is changed in place, so that the animation of
 * a highlighted path goes on.
 * @typedef {{ group: Element, highlights: Element[], lines: Element[], heads: { copy: Element, own: string, atEnd: boolean }[] }} Preview
 */
/**
 * What is being moved: the element and everything in it.
 * @typedef {{ id: string, inside: Set<string> }} Dragged
 */

/** Space between an element and its frame, more than status symbols and badges need. */
const PAD = 11;
const LAYER = "data-excaliplant-drag-layer";
const STATUS_LAYER = "data-excaliplant-live-status-layer";

/** The opacity in the style of an element. The attribute loses against the rules of a highlighted path. */
const OPACITY = "style.opacity";

/** @param {Element} el @param {string} name An attribute, or {@link OPACITY}. */
function read(el, name) {
  if (name !== OPACITY) return el.getAttribute(name);
  return /** @type {SVGElement} */ (el).style.opacity || null;
}

/** @param {Element} el @param {string} name @param {string | null} value */
function write(el, name, value) {
  if (name === OPACITY) {
    // Not the attribute: a content security policy may forbid that.
    /** @type {SVGElement} */ (el).style.opacity = value ?? "";
    if (value === null && !el.getAttribute("style")) el.removeAttribute("style");
  } else if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/** @param {Element[]} a @param {Element[]} b */
const sameList = (a, b) => a.length === b.length && a.every((el, i) => el === b[i]);

/** @param {Element[]} elements */
const inOrder = (elements) =>
  elements.sort((a, b) => (a.compareDocumentPosition(b) & 4 /* follows */ ? -1 : 1));

/** @param {Point} a @param {Point} b */
const same = (a, b) => Math.abs(a.x - b.x) < 0.001 && Math.abs(a.y - b.y) < 0.001;

/** @param {Element} el @returns {Box | null} */
function boxOf(el) {
  try {
    const { x, y, width, height } = /** @type {SVGGraphicsElement} */ (el).getBBox();
    return { x, y, width, height };
  } catch {
    return null;
  }
}

/**
 * @param {SVGSVGElement} svg
 * @param {ReturnType<typeof import("./vertices.mjs").createVertices>} nodes
 */
export function createView(svg, nodes) {
  const page = svg.ownerDocument;
  const view = /** @type {Window & typeof globalThis} */ (page.defaultView);
  /** @type {Map<string, Edge>} */
  const edges = new Map();
  /** The edges of each node and group. @type {Map<string, Set<string>>} */
  const edgesOf = new Map();
  /** Changed attributes, with the value before. @type {Map<Element, Map<string, { before: string | null, value: string }>>} */
  const changed = new Map();
  /** What the current `show()` has changed. @type {Set<Element>} */
  let touched = new Set();
  /** @type {SVGGElement | null} */
  let layer = null;
  /** The whole drawing is visible, so nothing needs to be clipped. */
  let unclip = false;
  /** Pictures in the layer, by edge. @type {Map<string, Preview>} */
  const previews = new Map();
  /** Copies above everything else, of what is being moved. @type {Map<Element, Element>} */
  const raised = new Map();
  /** The frames of the moved element and of its place. @type {{ id: string, moving: Element } | null} */
  let frames = null;
  /** Parts of the layer. */
  const [above, lines, marks] = [make(page, "g"), make(page, "g"), make(page, "g")];
  /** The last `show()`. @type {Parameters<typeof show> | null} */
  let shown = null;
  // Symbols and highlights that others add meanwhile have to follow too.
  const observer = new view.MutationObserver((records) => {
    const news = records.filter(({ target }) => !layer?.contains(target));
    if (!shown || !news.length) return;
    // The state of a hook or a status shows other parts than before.
    if (news.some(({ type }) => type === "attributes")) forgetCopies();
    show(...shown);
  });

  /** Read the edges again, after an update. */
  function scan() {
    forgetCopies();
    edges.clear();
    edgesOf.clear();
    for (const el of svg.querySelectorAll('[data-excaliplant-kind="edge"]')) {
      const id = el.getAttribute("data-excaliplant-key");
      const from = el.getAttribute("data-excaliplant-from");
      const to = el.getAttribute("data-excaliplant-to");
      if (id === null || from === null || to === null || el.closest("svg") !== svg) continue;
      let edge = edges.get(id);
      if (!edge) {
        edges.set(id, (edge = { from, to, parts: [], shaft: undefined }));
        for (const end of [from, to]) {
          if (!edgesOf.has(end)) edgesOf.set(end, new Set());
          edgesOf.get(end)?.add(id);
        }
      }
      edge.parts.push(el);
    }
  }

  /** The drawing has changed, so the copies are out of date. */
  function forgetCopies() {
    previews.clear();
    raised.clear();
    frames = null;
    for (const part of [above, lines, marks]) part.replaceChildren();
  }

  /** @param {Edge} edge @returns {Shaft | null} */
  function shaftOf(edge) {
    if (edge.shaft !== undefined) return edge.shaft;
    edge.shaft = null;
    const [part] = edge.parts;
    const shapes = [...part.querySelectorAll("path, polygon, ellipse, circle, rect")].filter(
      (shape) => {
        const hidden = shape.closest('[aria-hidden="true"]');
        const variant = shape.closest("[data-excaliplant-variant]");
        return (
          (!hidden || !part.contains(hidden)) &&
          (!variant || variant.getAttribute("data-excaliplant-variant") === "base")
        );
      },
    );
    const line = shapes.shift();
    const inner = line?.closest("[transform]");
    if (line?.localName !== "path" || (inner && inner !== part && part.contains(inner))) {
      return null;
    }
    const points = cornersOf(line.getAttribute("d") ?? "");
    if (points.length < 2) return null;
    const [start, end] = [points[0], points[points.length - 1]];
    const heads = shapes.map((el) => {
      const box = boxOf(el) ?? { ...end, width: 0, height: 0 };
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const atEnd = Math.hypot(x - end.x, y - end.y) <= Math.hypot(x - start.x, y - start.y);
      return { el, atEnd };
    });
    return (edge.shaft = { points, line, heads });
  }

  /** Set an attribute until `show()` leaves it out. @param {Element} el @param {string} name @param {(before: string | null) => string} make */
  function put(el, name, make) {
    touched.add(el);
    let attributes = changed.get(el);
    if (!attributes) changed.set(el, (attributes = new Map()));
    const now = read(el, name);
    const last = attributes.get(name);
    // Somebody else has changed it: that is what it goes back to.
    const before = last && last.value === now ? last.before : now;
    const value = make(before);
    if (value !== now) write(el, name, value);
    attributes.set(name, { before, value });
  }

  /** @param {Element} el @param {Point} by */
  function shift(el, by) {
    put(el, "transform", (before) => `translate(${by.x} ${by.y})${before ? ` ${before}` : ""}`);
  }

  /** @param {Element} el */
  function restore(el) {
    for (const [name, { before, value }] of changed.get(el) ?? []) {
      if (read(el, name) === value) write(el, name, before);
    }
    changed.delete(el);
  }

  /**
   * What `setStatus()` and `highlightPath()` have drawn, by the element it
   * belongs to.
   */
  function extras() {
    /** @type {Map<string, Element[]>} */
    const found = new Map();
    for (const top of svg.children) {
      if (top === nodes.scene || top === layer) continue;
      for (const el of top.children) {
        const node =
          el.getAttribute("data-excaliplant-path-node") ??
          (el.hasAttribute("data-excaliplant-live-status")
            ? el.getAttribute("data-excaliplant-key")
            : null);
        const edge = el.getAttribute("data-excaliplant-path-edge");
        const name = node !== null ? `vertex\n${node}` : edge !== null ? `edge\n${edge}` : null;
        if (name === null) continue;
        const list = found.get(name);
        if (list) list.push(el);
        else found.set(name, [el]);
      }
    }
    return found;
  }

  /** Whether the picture has the whole drawing, and not a part that a host shows. @param {SVGGElement} scene */
  function showsAll(scene) {
    const picture = svg.viewBox.baseVal;
    const box = boxOf(scene);
    const move = scene.transform.baseVal.numberOfItems ? scene.transform.baseVal.getItem(0) : null;
    if (!picture || !box) return false;
    const [x, y] = [box.x + (move?.matrix.e ?? 0), box.y + (move?.matrix.f ?? 0)];
    return (
      x >= picture.x &&
      y >= picture.y &&
      x + box.width <= picture.x + picture.width &&
      y + box.height <= picture.y + picture.height
    );
  }

  /** @param {string} id @param {Point | undefined} by */
  function boxAt(id, by) {
    const box = nodes.outlineOf(id);
    return box && by ? { ...box, x: box.x + by.x, y: box.y + by.y } : box;
  }

  /**
   * The picture of an edge whose ends move differently.
   * @param {string} id
   * @param {Shaft} shaft
   * @param {Element[]} highlights Lines of a highlighted path, in drawing order.
   * @returns {Preview}
   */
  function previewOf(id, { line, heads }, highlights) {
    const last = previews.get(id);
    if (last && sameList(last.highlights, highlights)) return last;
    const part = /** @type {Edge} */ (edges.get(id)).parts[0];
    const group = make(page, "g", {
      "data-excaliplant-drag-edge": "",
      opacity: view.getComputedStyle(part).opacity,
    });
    // The highlight of a path is drawn over the lines, so it stays on top here.
    const copies = [line, ...highlights].map((el) => {
      const copy = /** @type {Element} */ (el.cloneNode(false));
      copy.setAttribute("fill", "none");
      // Hidden since the last time.
      copy.removeAttribute("visibility");
      return copy;
    });
    const tips = heads.map(({ el, atEnd }) => {
      const copy = /** @type {Element} */ (el.cloneNode(true));
      return { copy, own: el.getAttribute("transform") ?? "", atEnd };
    });
    group.append(...copies, ...tips.map(({ copy }) => copy));
    if (last) last.group.replaceWith(group);
    else lines.append(group);
    const preview = { group, highlights, lines: copies, heads: tips };
    previews.set(id, preview);
    return preview;
  }

  /**
   * @param {string} id
   * @param {Element[]} highlights
   * @param {Point} from
   * @param {Point} to
   * @returns {boolean} Whether it has a picture of its own.
   */
  function moveEdge(id, highlights, from, to) {
    const edge = /** @type {Edge} */ (edges.get(id));
    if (same(from, to)) {
      for (const el of [...edge.parts, ...highlights]) shift(el, from);
      return false;
    }
    const shaft = shaftOf(edge);
    if (!shaft) return false;
    const { points } = shaft;
    const moved = follow(points, from, to, boxAt(edge.from, from), boxAt(edge.to, to));
    const d = moved.map(({ x, y }, i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
    /** @param {Element} el */
    const slide = (el) => {
      const box = boxOf(el);
      if (!box) return;
      // Its own transform, without the shift of the last time.
      const last = changed.get(el)?.get("transform");
      const now = el.getAttribute("transform");
      const own = /^translate\(([-\d.]+) ([-\d.]+)\)/.exec(
        (last?.value === now ? last?.before : now) ?? "",
      );
      const middle = {
        x: box.x + box.width / 2 + Number(own?.[1] ?? 0),
        y: box.y + box.height / 2 + Number(own?.[2] ?? 0),
      };
      const t = nearest(points, middle);
      const [a, b] = [pointAt(points, t), pointAt(moved, t)];
      shift(el, { x: b.x - a.x, y: b.y - a.y });
    };
    const strokes = highlights.filter((el) => el.localName === "path");
    const preview = previewOf(id, shaft, strokes);
    for (const copy of preview.lines) copy.setAttribute("d", d);
    for (const { copy, own, atEnd } of preview.heads)
      copy.setAttribute("transform", `${carry(points, moved, atEnd)} ${own}`.trim());
    for (const el of [edge.parts[0], ...strokes]) put(el, "visibility", () => "hidden");
    for (const el of [...edge.parts.slice(1), ...highlights]) if (!strokes.includes(el)) slide(el);
    return true;
  }

  /**
   * A picture of a primitive without names, links and controls. The primitive
   * itself becomes invisible, but keeps the focus.
   * @param {Element} el
   */
  function copyOf(el) {
    const copy = /** @type {Element} */ (el.cloneNode(true));
    for (const part of copy.querySelectorAll('title, [aria-hidden="true"][opacity="0"]'))
      part.remove();
    for (const part of [copy, ...copy.querySelectorAll("*")]) {
      for (const { name } of [...part.attributes]) {
        if (/^(?:id|tabindex|role|cursor|(?:xlink:)?href|(?:data|aria)-.*)$/.test(name))
          part.removeAttribute(name);
      }
    }
    copy.setAttribute("opacity", view.getComputedStyle(el).opacity);
    return copy;
  }

  /**
   * Show what is being moved above everything else.
   * @param {Element[]} elements
   */
  function raise(elements) {
    if (elements.length !== raised.size || elements.some((el) => !raised.has(el))) {
      const ordered = inOrder(elements);
      // As it looks without this. First all changes, then all questions about
      // styles: that is one style pass, not one for each element.
      for (const el of ordered) {
        const own = changed.get(el)?.get(OPACITY);
        if (own && read(el, OPACITY) === own.value) write(el, OPACITY, own.before);
      }
      const copies = ordered.map((el) => raised.get(el) ?? copyOf(el));
      raised.clear();
      ordered.forEach((el, i) => raised.set(el, copies[i]));
      above.replaceChildren(...copies);
    }
    for (const [el, copy] of raised) {
      copy.setAttribute("transform", el.getAttribute("transform") ?? "");
      put(el, OPACITY, () => "0");
    }
  }

  /** @param {string} id @param {Point} by */
  function drawFrames(id, by) {
    const box = nodes.outlineOf(id);
    if (!box) return;
    if (frames?.id !== id) {
      const colors = readThemeColors(svg).path;
      const rect = (/** @type {number} */ width, /** @type {string} */ dash) =>
        stroked(
          page,
          "rect",
          { ...grow(box, PAD), rx: 6 },
          { color: colors.fill, ring: colors.stroke, width, dash },
        );
      const start = make(page, "g", { "data-excaliplant-drag-mark": "start" });
      // Without its light edge, which would cut what lies below.
      start.append(rect(1.5, "2 6")[1]);
      const moving = make(page, "g", { "data-excaliplant-drag-mark": "moving" });
      moving.append(...rect(2, "8 6"));
      marks.replaceChildren(start, moving);
      frames = { id, moving };
    }
    frames.moving.setAttribute("transform", `translate(${by.x} ${by.y})`);
  }

  /**
   * Show nodes and groups away from their place, and everything else where it
   * belongs.
   * @param {Map<string, Point>} shifts Without entries nothing is left behind.
   * @param {Dragged | null} dragged Lies above everything and has a frame, and
   *   another one at its place.
   */
  function show(shifts, dragged) {
    shown = shifts.size || dragged ? [shifts, dragged] : null;
    touched = new Set();
    const { scene } = nodes;
    if (!shown || !scene) {
      observer.disconnect();
      forgetCopies();
      layer?.remove();
      layer = null;
      shown = null;
    } else {
      if (!layer) {
        layer = /** @type {SVGGElement} */ (
          make(page, "g", { [LAYER]: "", "pointer-events": "none", "aria-hidden": "true" })
        );
        layer.append(above, lines, marks);
        observer.observe(svg, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["display"],
        });
        unclip = showsAll(scene);
      }
      // Nothing else appears, and a node can be dragged out of the picture.
      if (unclip) put(svg, "overflow", () => "visible");
      const transform = scene.getAttribute("transform");
      if (transform) layer.setAttribute("transform", transform);
      else layer.removeAttribute("transform");
      const more = extras();
      /** @type {Set<string>} */
      const attached = new Set();
      /** Everything that is raised. @type {Element[]} */
      const top = [];
      for (const [id, by] of shifts) {
        const vertex = nodes.vertices.get(id);
        if (!vertex) continue;
        const own = more.get(`vertex\n${id}`) ?? [];
        const all = [...vertex.parts, ...vertex.marks, ...own];
        for (const el of all) shift(el, by);
        if (dragged?.inside.has(id))
          top.push(...all.filter((el) => !el.hasAttribute("data-excaliplant-live-status")));
        for (const edge of edgesOf.get(id) ?? []) attached.add(edge);
      }
      const still = { x: 0, y: 0 };
      for (const id of [...attached, ...previews.keys()]) {
        const edge = edges.get(id);
        const own = more.get(`edge\n${id}`) ?? [];
        const isDrawn =
          !!edge &&
          attached.has(id) &&
          moveEdge(id, own, shifts.get(edge.from) ?? still, shifts.get(edge.to) ?? still);
        if (!isDrawn) {
          previews.get(id)?.group.remove();
          previews.delete(id);
          if (edge && dragged?.inside.has(edge.from) && dragged.inside.has(edge.to))
            top.push(...edge.parts, ...own);
        }
      }
      raise(top);
      if (dragged) drawFrames(dragged.id, shifts.get(dragged.id) ?? still);
      else if (frames) {
        frames = null;
        marks.replaceChildren();
      }
      const status = [...svg.children].find((el) => el.hasAttribute(STATUS_LAYER)) ?? null;
      if (layer.parentNode !== svg || (status && layer.nextElementSibling !== status)) {
        svg.insertBefore(layer, status);
      }
    }
    for (const el of [...changed.keys()]) if (!touched.has(el)) restore(el);
    // Its own changes are no news.
    observer.takeRecords();
  }

  return { scan, show };
}
