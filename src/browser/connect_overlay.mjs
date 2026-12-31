/**
 * What `enableConnect()` draws above a diagram: frames around nodes and groups
 * and the preview line. Every state has its own shape, so that none is told by
 * colour alone.
 * @module browser/connect_overlay
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const MARK = "data-excaliplant-connect-mark";
/** Space between a node and its frame, in diagram units. */
const PAD = 4;

/** @typedef {{ x: number, y: number, width: number, height: number }} Box */
/** @typedef {{ x: number, y: number }} Point */
/** @typedef {Record<string, Required<import("./theme_colors.mjs").PathColors>>} Palette */

/**
 * Frames: the start has a double line, a possible target a dashed one, the
 * target under the pointer or focus a thick one with a plus, a refused one
 * dots with a slashed circle, and the keyboard focus four corners.
 * @typedef {"source" | "valid" | "target" | "refused" | "focus"} Mark
 */

/**
 * @param {Document} page
 * @param {string} name
 * @param {Record<string, string | number>} attributes
 */
export function make(page, name, attributes = {}) {
  const el = page.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
  return el;
}

/**
 * A line as wide on the screen at every zoom, on a ring in the canvas colour.
 * @param {Document} page
 * @param {string} name
 * @param {Record<string, string | number>} geometry
 * @param {{ color: string, ring: string, width: number, dash?: string }} style
 */
export function stroked(page, name, geometry, { color, ring, width, dash }) {
  const shared = { ...geometry, fill: "none", "vector-effect": "non-scaling-stroke" };
  const style = { "stroke-linejoin": "round", "stroke-linecap": "round" };
  const halo = make(page, name, { ...shared, ...style, stroke: ring, "stroke-width": width + 3 });
  const line = make(page, name, { ...shared, ...style, stroke: color, "stroke-width": width });
  if (dash) line.setAttribute("stroke-dasharray", dash);
  return [halo, line];
}

/** @param {Box} box @param {number} by */
export const grow = (box, by) => ({
  x: box.x - by,
  y: box.y - by,
  width: box.width + 2 * by,
  height: box.height + 2 * by,
});

/** A disc with a plus or with a slash. */
function badge(page, sign, { x, y }, colors) {
  const group = make(page, "g", { transform: `translate(${x} ${y})` });
  group.append(
    make(page, "circle", { r: 9.5, fill: colors.fill, stroke: colors.stroke, "stroke-width": 1.5 }),
    make(page, "path", {
      d: sign === "plus" ? "M-4.5 0 H4.5 M0 -4.5 V4.5" : "M-4 4 L4 -4",
      fill: "none",
      stroke: colors.text,
      "stroke-width": 2.2,
      "stroke-linecap": "round",
    }),
  );
  if (sign === "slash") {
    group.append(
      make(page, "circle", { r: 5.7, fill: "none", stroke: colors.text, "stroke-width": 1.6 }),
    );
  }
  return group;
}

/**
 * @param {Document} page
 * @param {Mark} mark
 * @param {string} id Untrusted, only ever an attribute value.
 * @param {Box} box
 * @param {Palette} palette
 */
export function frame(page, mark, id, box, palette) {
  const colors = palette[mark === "valid" || mark === "target" ? "ok" : "path"];
  const shade = mark === "refused" ? palette.failed : colors;
  const group = make(page, "g", { [MARK]: mark, "data-excaliplant-connect-id": id });
  const ring = shade.stroke;
  const color = shade.fill;
  /** @param {number} by @param {number} width @param {string} [dash] */
  const rect = (by, width, dash) =>
    stroked(page, "rect", { ...grow(box, by), rx: 6 }, { color, ring, width, dash });
  if (mark === "source") group.append(...rect(PAD + 5, 1.5), ...rect(PAD, 3));
  else if (mark === "valid") group.append(...rect(PAD, 2, "8 6"));
  else if (mark === "focus") {
    const { x, y, width, height } = grow(box, PAD + 9);
    const [right, bottom] = [x + width, y + height];
    const arm = Math.min(14, width / 3, height / 3);
    const d =
      `M${x} ${y + arm} V${y} H${x + arm} M${right - arm} ${y} H${right} V${y + arm} ` +
      `M${right} ${bottom - arm} V${bottom} H${right - arm} M${x + arm} ${bottom} H${x} V${bottom - arm}`;
    group.append(...stroked(page, "path", { d }, { color, ring, width: 2.5 }));
  } else {
    const refused = mark === "refused";
    group.append(...rect(PAD, refused ? 4 : 3.5, refused ? "0.1 8" : undefined));
    const corner = { x: box.x + box.width + PAD, y: box.y - PAD };
    group.append(badge(page, refused ? "slash" : "plus", corner, shade));
  }
  return group;
}

/** @param {Box} box */
const centre = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** @param {Box} box @param {Point} p */
const holds = (box, p) =>
  p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;

/**
 * Where a line from the box to a point starts: on the border towards it, or at
 * the nearest border if the point is inside, such as a node in a group.
 * @param {Box} box
 * @param {Point} to
 * @returns {Point}
 */
export function borderPoint(box, to) {
  if (holds(box, to)) {
    const sides = [
      [to.x - box.x, { x: box.x, y: to.y }],
      [box.x + box.width - to.x, { x: box.x + box.width, y: to.y }],
      [to.y - box.y, { x: to.x, y: box.y }],
      [box.y + box.height - to.y, { x: to.x, y: box.y + box.height }],
    ];
    sides.sort((a, b) => /** @type {number} */ (a[0]) - /** @type {number} */ (b[0]));
    return /** @type {Point} */ (sides[0][1]);
  }
  const c = centre(box);
  const [dx, dy] = [to.x - c.x, to.y - c.y];
  const t = Math.min(
    dx ? box.width / 2 / Math.abs(dx) : Infinity,
    dy ? box.height / 2 / Math.abs(dy) : Infinity,
  );
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/**
 * The line from the start to the pointer or to a target. It is solid only when
 * releasing there connects.
 * @param {Document} page
 * @param {object} line
 * @param {Box} line.from
 * @param {Box | null} line.to The target, if there is one.
 * @param {Point | null} line.point The pointer, used without a target.
 * @param {boolean} line.self The target is the start.
 * @param {"free" | "valid" | "refused"} line.state
 * @param {Palette} palette
 * @returns {Element | null}
 */
export function preview(page, { from, to, point, self, state }, palette) {
  const colors = palette.path;
  const style = {
    color: colors.fill,
    ring: colors.stroke,
    width: 3,
    dash: state === "valid" ? undefined : "7 7",
  };
  /** @type {string} */
  let d;
  /** @type {Point} */
  let tip;
  /** @type {Point} */
  let back;
  if (self) {
    // A loop over the top right corner.
    const right = from.x + from.width;
    const start = { x: right - Math.min(24, from.width / 2), y: from.y - PAD - 5 };
    tip = { x: right + PAD + 5, y: from.y + Math.min(20, from.height / 2) };
    back = { x: tip.x + 30, y: tip.y - 6 };
    d = `M${start.x} ${start.y} C${start.x} ${from.y - 46} ${tip.x + 46} ${tip.y - 16} ${tip.x} ${tip.y}`;
  } else {
    const goal = to ? centre(to) : point;
    if (!goal || (!to && holds(from, goal))) return null;
    const start = borderPoint(from, goal);
    tip = to ? borderPoint(grow(to, PAD), start) : goal;
    back = start;
    d = `M${start.x} ${start.y} L${tip.x} ${tip.y}`;
  }
  const length = Math.hypot(tip.x - back.x, tip.y - back.y);
  if (length < 1) return null;
  const [ux, uy] = [(tip.x - back.x) / length, (tip.y - back.y) / length];
  const at = (/** @type {number} */ along, /** @type {number} */ side) =>
    `${tip.x - ux * along - uy * side},${tip.y - uy * along + ux * side}`;
  const group = make(page, "g", { "data-excaliplant-connect-preview": state });
  group.append(
    ...stroked(page, "path", { d }, style),
    make(page, "polygon", {
      points: `${at(0, 0)} ${at(12, 6)} ${at(12, -6)}`,
      fill: colors.fill,
      stroke: colors.stroke,
      "stroke-width": 1,
      "stroke-linejoin": "round",
      "data-excaliplant-connect-head": "",
    }),
  );
  return group;
}
