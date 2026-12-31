/**
 * The nodes and groups of an inline interactive SVG: their primitives, boxes and
 * names, and which one is at a point.
 * @module browser/vertices
 */

/** @typedef {import("./connect_overlay.mjs").Box} Box */

/**
 * A node or group with its primitives: the ones that draw it and its status
 * symbol and badges.
 * @typedef {{ kind: string, parts: Element[], marks: Element[], boxes: { outline: Box | null, all: Box[] } | null }} Vertex
 */

const NAMED = "[data-excaliplant-key]";

/** @param {SVGSVGElement} svg */
export function createVertices(svg) {
  const view = /** @type {Window & typeof globalThis} */ (svg.ownerDocument.defaultView);
  /** Nodes and groups by ID, in drawing order. @type {Map<string, Vertex>} */
  const vertices = new Map();
  /** The group that places the drawing. @type {SVGGElement | null} */
  let scene = null;

  /** Read them again, after an update. */
  function scan() {
    vertices.clear();
    scene = null;
    for (const el of svg.querySelectorAll("[data-excaliplant-kind]")) {
      const kind = el.getAttribute("data-excaliplant-kind");
      const id = el.getAttribute("data-excaliplant-key");
      if ((kind !== "node" && kind !== "group") || id === null || el.closest("svg") !== svg) {
        continue;
      }
      if (!scene) {
        let up = el;
        while (up.parentElement && up.parentElement !== /** @type {Element} */ (svg)) {
          up = up.parentElement;
        }
        scene = /** @type {SVGGElement} */ (up);
      }
      let vertex = vertices.get(id);
      if (!vertex) vertices.set(id, (vertex = { kind, parts: [], marks: [], boxes: null }));
      (el.hasAttribute("data-excaliplant-mark") ? vertex.marks : vertex.parts).push(el);
    }
  }

  /** @param {Element} el @returns {Box | null} */
  function boxOf(el) {
    try {
      const { x, y, width, height } = /** @type {SVGGraphicsElement} */ (el).getBBox();
      return width || height ? { x, y, width, height } : null;
    } catch {
      return null;
    }
  }

  /**
   * The boxes of a node or group in the coordinates of the drawing, which do
   * not change with scrolling, zoom or CSS transforms.
   * @param {Vertex} vertex
   */
  function boxesOf(vertex) {
    if (vertex.boxes) return vertex.boxes;
    /** @type {Box | null} */
    let outline = null;
    for (const box of vertex.parts.map(boxOf)) {
      if (!box) continue;
      if (!outline) outline = box;
      else {
        const x = Math.min(outline.x, box.x);
        const y = Math.min(outline.y, box.y);
        outline = {
          x,
          y,
          width: Math.max(outline.x + outline.width, box.x + box.width) - x,
          height: Math.max(outline.y + outline.height, box.y + box.height) - y,
        };
      }
    }
    const marks = vertex.marks.map(boxOf).filter((box) => box !== null);
    const boxes = { outline, all: outline ? [outline, ...marks] : marks };
    // An SVG that is not shown has no boxes yet.
    if (outline) vertex.boxes = boxes;
    return boxes;
  }

  /** @param {string | null} id */
  const outlineOf = (id) => {
    const vertex = id === null ? undefined : vertices.get(id);
    return vertex ? boxesOf(vertex).outline : null;
  };

  /** A point of the window in the coordinates of the drawing. */
  function toDrawing(/** @type {number} */ x, /** @type {number} */ y) {
    const matrix = scene?.getScreenCTM();
    if (!matrix) return null;
    try {
      const point = new view.DOMPoint(x, y).matrixTransform(matrix.inverse());
      return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
    } catch {
      return null;
    }
  }

  /**
   * The node or group at a point of the window. Of nested ones the innermost,
   * which is the smallest. A node is hit anywhere inside its frame, also where
   * nothing is painted.
   * @param {number} x
   * @param {number} y
   * @param {(id: string) => { x: number, y: number } | undefined} [shiftOf] How
   *   far something is shown away from its box.
   * @returns {string | null}
   */
  function vertexAt(x, y, shiftOf) {
    const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
    // Nothing is hit through other content of the page.
    const top = root.elementFromPoint?.(x, y);
    if (!top || (top !== /** @type {Element} */ (svg) && !svg.contains(top))) return null;
    const point = toDrawing(x, y);
    if (!point) return null;
    /** @type {string | null} */
    let found = null;
    let area = Infinity;
    for (const [id, vertex] of vertices) {
      const { outline, all } = boxesOf(vertex);
      const shift = shiftOf?.(id);
      const [px, py] = [point.x - (shift?.x ?? 0), point.y - (shift?.y ?? 0)];
      const inside = all.some(
        (box) =>
          px >= box.x - 2 &&
          px <= box.x + box.width + 2 &&
          py >= box.y - 2 &&
          py <= box.y + box.height + 2,
      );
      const size = outline ? outline.width * outline.height : 0;
      if (inside && size <= area) [found, area] = [id, size];
    }
    // An edge that crosses a group is the edge, not the group.
    if (found !== null && vertices.get(found)?.kind === "group") {
      if (top.closest('[data-excaliplant-kind="edge"]')) return null;
    }
    return found;
  }

  /** The node or group of an element in the SVG. @param {unknown} target @returns {string | null} */
  function vertexOf(target) {
    if (!(target instanceof view.Element) || target.closest("svg") !== svg) return null;
    const el =
      target.closest(NAMED) ?? (target.localName === "a" ? target.querySelector(NAMED) : null);
    const id = el?.getAttribute("data-excaliplant-key");
    const kind = el?.getAttribute("data-excaliplant-kind");
    return (kind === "node" || kind === "group") && vertices.has(id) ? id : null;
  }

  /** The words of a node or group, or its ID. @param {string} id */
  function nameOf(id) {
    const words = (vertices.get(id)?.parts ?? [])
      .flatMap((part) => [...part.querySelectorAll("text")])
      .filter((text) => {
        const variant = text.closest("[data-excaliplant-variant]");
        return !variant || variant.getAttribute("data-excaliplant-variant") === "base";
      })
      .map((text) => text.textContent)
      .join(" ")
      .trim();
    return (words || id).slice(0, 100);
  }

  return {
    vertices,
    get scene() {
      return scene;
    },
    scan,
    outlineOf,
    toDrawing,
    vertexAt,
    vertexOf,
    nameOf,
  };
}
