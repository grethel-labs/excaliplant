/**
 * Edges from a node to itself. They leave the node on a side that the flow does
 * not use and come back there: on the left in a diagram that runs down, at the
 * top in one that runs to the right. Several of them lie around each other. ELK
 * leads them and keeps room for them and their labels, at groups also on the
 * opposite side. Only their ends are spread here, and nodes grow for them, so
 * that the heads do not touch. Icons, choices and bars do not grow, so several
 * loops of one of them are close together. In a kept layout, further loops go to
 * the side of the earlier ones.
 * @module diagrams/graph/loops
 */

import { HEAD_ROOM, hasTab, iconBox, slideRange, tabWidth } from "./route.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */

/** How far the innermost loop goes away from its node. */
export const LOOP_REACH = HEAD_ROOM + 2;
/** Distance between two loops. */
export const LOOP_GAP = 14;
/** Half the distance between the ends of a loop that is alone. */
const HALF = 24;
/** Least distance of the ends of several loops. */
const LEAST_GAP = 22;

/** @param {GraphEdge} edge */
export const isLoop = (edge) => edge.from === edge.to;

/**
 * @param {GraphModel} model
 * @returns {Map<string, GraphEdge[]>} Loops by node, in source order.
 */
export function loopsOf(model) {
  /** @type {Map<string, GraphEdge[]>} */
  const loops = new Map();
  for (const e of model.edges) {
    if (!isLoop(e) || !model.nodes.has(e.from)) continue;
    const list = loops.get(e.from);
    if (list) list.push(e);
    else loops.set(e.from, [e]);
  }
  return loops;
}

/**
 * Whether a node can be larger than its content. Icons and the symbols of
 * pseudo-states cannot.
 * @param {GraphNode} node
 */
const canGrow = (node) => !iconBox(node) && (!node.data.fixed || !!node.data.stateText);

/**
 * Make nodes with several loops large enough for their ends.
 * @param {GraphModel} model Sized model.
 */
export function growForLoops(model) {
  const axis = model.direction === "LR" ? 0 : 1;
  const size = axis === 0 ? "width" : "height";
  for (const [id, loops] of loopsOf(model)) {
    const node = /** @type {GraphNode} */ (model.nodes.get(id));
    if (loops.length < 2 || node.container || !canGrow(node)) continue;
    const need = LEAST_GAP * (2 * loops.length - 1);
    // Ends use only a part of the side, so a larger node may still be too small.
    for (let missing = need; missing > 0;) {
      const [lo, hi] = slideRange(node, axis);
      missing = need - (hi - lo);
      if (missing > 0) node[size] += Math.ceil(missing);
    }
  }
}

/**
 * Half the distances between the ends of loops around each other, from the inside out.
 * @param {number} count
 * @param {number} room Length of the side that ends can use.
 */
export function loopHalves(count, room) {
  const outer = Math.min(room / 2, HALF + LOOP_GAP * (count - 1));
  const gap = (2 * outer) / (2 * count - 1);
  return Array.from({ length: count }, (_, i) => gap * (i + 0.5));
}

/**
 * Spread the ends of the loops that ELK led along their side of the node.
 * @param {GraphModel} model
 */
export function spreadLoops(model) {
  // The ends of a loop slide along this axis.
  const axis = model.direction === "LR" ? 0 : 1;
  const out = 1 - axis;
  for (const [id, all] of loopsOf(model)) {
    const node = /** @type {GraphNode} */ (model.nodes.get(id));
    const centre = axis === 1 ? node.x + node.width / 2 : node.y + node.height / 2;
    /** Distance and direction from the centre to the far side of a loop. @param {GraphEdge} e */
    const reachOf = (e) =>
      e.points.map((p) => p[out] - centre).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
    const drawn = all.filter((e) => e.points.length >= 2);
    for (const isAfter of [true, false]) {
      const loops = drawn
        .filter((e) => reachOf(e) > 0 === isAfter)
        .sort((a, b) => Math.abs(reachOf(a)) - Math.abs(reachOf(b)));
      const [lo, hi] = loopRange(node, axis, isAfter, all.length);
      loopHalves(loops.length, hi - lo).forEach((half, i) => {
        const edge = loops[i];
        const last = edge.points[edge.points.length - 1];
        const isForward = edge.points[0][axis] <= last[axis];
        const pts = loopRoute(
          axis,
          loopSide(node, axis, isAfter),
          centre + reachOf(edge),
          (lo + hi) / 2,
          half,
        );
        edge.points = isForward ? pts : pts.reverse();
      });
    }
  }
}

/**
 * Part of a side where loops can end. At the top of a group with a tab, all
 * ends are at the tab or all beside it. Several loops use the label below an
 * icon, too.
 * @param {GraphNode} node
 * @param {number} axis Axis that the ends slide along.
 * @param {boolean} isAfter On the right or at the bottom.
 * @param {number} count Loops of the node.
 * @returns {[number, number]}
 */
export function loopRange(node, axis, isAfter, count) {
  if (count > 1 && iconBox(node))
    return axis === 0
      ? [node.x + 2, node.x + node.width - 2]
      : [node.y + 2, node.y + node.height - 2];
  const [lo, hi] = slideRange(node, axis, axis === 1 && isAfter);
  if (axis === 1 || isAfter || !hasTab(node)) return [lo, hi];
  const tab = node.x + tabWidth(node);
  return hi - tab - 6 >= 1.5 * HALF ? [tab + 6, hi] : [lo, tab - 12];
}

/**
 * Side of the box where loops start. The drawing makes them longer up to the outline.
 * @param {GraphNode} node
 * @param {number} axis Axis that the ends slide along.
 * @param {boolean} isAfter On the right or at the bottom.
 */
export function loopSide(node, axis, isAfter) {
  if (axis === 0) return isAfter ? node.y + node.height : node.y;
  return isAfter ? node.x + node.width : node.x;
}

/**
 * @param {number} axis
 * @param {number} side
 * @param {number} far
 * @param {number} middle
 * @param {number} half
 * @returns {[number, number][]}
 */
export function loopRoute(axis, side, far, middle, half) {
  const [from, to] = [middle - half, middle + half];
  const pts = [
    [side, from],
    [far, from],
    [far, to],
    [side, to],
  ];
  return pts.map(([a, b]) => (axis === 1 ? [a, b] : [b, a]));
}

/** Distance of a label to its loop. */
const LABEL_GAP = 4;

/**
 * Place of the label outside its loop, where ELK puts it.
 * @param {[number, number][]} points
 * @param {number} w
 * @param {number} h
 */
export function loopLabel(points, w, h) {
  const [start, a, b] = points;
  const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (a[0] === b[0])
    return { x: a[0] < start[0] ? x - w - LABEL_GAP : x + LABEL_GAP, y: y - h / 2, w, h };
  return { x: x - w / 2, y: a[1] < start[1] ? y - h - LABEL_GAP : y + LABEL_GAP, w, h };
}
