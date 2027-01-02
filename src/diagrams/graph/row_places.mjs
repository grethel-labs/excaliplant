/**
 * The next free place in rows of similar elements, and the way of a new line
 * through the lanes that the lines of the others share. Used when a diagram
 * keeps its earlier layout, so that it does not matter who made the rows.
 * @module diagrams/graph/row_places
 */

import { HEAD_ROOM, normalizeRoute, slideRange } from "./route.mjs";
import { boxOf, unionBox } from "./router.mjs";

/** @typedef {import("../../layout/labels.mjs").Box} Box */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {[number, number]} Point */

/** Rows with fewer elements do not say yet how they go on. */
const LEAST = 6;
/** Neighbours whose line is tried as a pattern for a new one. */
const PATTERNS = 8;

/** Whether two elements stand in the same row or column. @param {number} a @param {number} b */
const isSame = (a, b) => Math.abs(a - b) < 1.5;

/**
 * What the reader sees of a line at one of its ends. Only lines that look the
 * same can share a lane.
 * @param {GraphEdge} edge
 * @param {string} hub ID of the element at that end.
 */
export function lookOf(edge, hub) {
  const head = edge.from === hub ? edge.startHead : edge.endHead;
  return [edge.role, edge.color, edge.lineStyle, edge.bold, edge.thickness, head].join();
}

/**
 * What stands on one line in a row or column: the centre, or for groups the
 * side where the flow arrives.
 * @param {GraphNode} n
 * @param {boolean} lr
 * @returns {Point}
 */
function anchorOf(n, lr) {
  const [x, y] = [n.x + n.width / 2, n.y + n.height / 2];
  return !n.container ? [x, y] : lr ? [n.x, y] : [x, n.y];
}

/**
 * Rows or columns in ascending order, each with the space that its elements take.
 * @param {GraphNode[]} nodes
 * @param {number} axis 0 for columns, 1 for rows.
 * @param {boolean} lr
 */
function linesOf(nodes, axis, lr) {
  /** @type {{ at: number, count: number, start: number, end: number }[]} */
  const lines = [];
  const all = nodes.map((n) => {
    const [start, size] = axis ? [n.y, n.height] : [n.x, n.width];
    return { at: anchorOf(n, lr)[axis], start, end: start + size };
  });
  for (const { at, start, end } of all.sort((a, b) => a.at - b.at)) {
    const last = lines[lines.length - 1];
    if (!last || !isSame(at, last.at)) lines.push({ at, count: 1, start, end });
    else {
      last.count++;
      last.start = Math.min(last.start, start);
      last.end = Math.max(last.end, end);
    }
  }
  return lines;
}

/** @typedef {ReturnType<typeof linesOf>} Lines */

/**
 * The space of the rows or columns, those together that overlap: a larger
 * element can stand a little beside the others of its row.
 * @param {Lines} lines
 */
function bandsOf(lines) {
  /** @type {{ start: number, end: number }[]} */
  const bands = [];
  for (const { start, end } of [...lines].sort((a, b) => a.start - b.start)) {
    const last = bands[bands.length - 1];
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else bands.push({ start, end });
  }
  return bands;
}

/**
 * Where a new element continues the rows of its peers: in the first gap, or at
 * the start of a new row or column.
 * @param {GraphNode} node
 * @param {Box} own Box of the element with what belongs to it.
 * @param {GraphNode[]} peers Siblings that are connected in the same way.
 * @param {object} context
 * @param {boolean} context.lr
 * @param {number} [context.side] Where its lines arrive: 1 in front, -1 behind it, 0 without lines.
 * @param {(box: Box) => boolean} context.isFree
 * @param {(box: Box) => boolean} context.hasLine Whether a line runs through this space.
 * @param {(box: Box) => number} context.growth What it costs that the group grows.
 * @returns {Point | null} New corner of `own`. Null when the peers do not stand in rows or have no room.
 */
export function nextPlace(node, own, peers, { lr, side = 0, isFree, hasLine, growth }) {
  const [columns, rows] = [0, 1].map((axis) => linesOf(peers, axis, lr));
  const bands = [columns, rows].map(bandsOf);
  const isEven = columns.filter((c) => c.count > 1).length > 1 && bands.every((b) => b.length > 1);
  // At least half of the places have to be taken.
  if (peers.length < LEAST || !isEven || peers.length < (bands[0].length * bands[1].length) / 2)
    return null;
  const anchor = anchorOf(node, lr);
  /** Position on one axis. A larger element does not come closer to the lane of its row. */
  const placeIn = (/** @type {Lines[number]} */ { at, start, end }, /** @type {number} */ axis) => {
    const [corner, size] = axis ? [node.y, node.height] : [node.x, node.width];
    const place = corner + at - anchor[axis];
    const isAlong = axis === (lr ? 0 : 1);
    const front = side > 0 ? Math.max(place, start) : Math.min(place, end - size);
    return (axis ? own.y : own.x) - corner + (isAlong && side ? front : place);
  };
  const boxAt = (/** @type {Lines[number]} */ column, /** @type {Lines[number]} */ row) => {
    return { ...own, x: placeIn(column, 0), y: placeIn(row, 1) };
  };
  for (const row of rows)
    for (const column of columns)
      if (isFree(boxAt(column, row))) return pointOf(boxAt(column, row));

  const all = peers.map(boxOf).reduce(unionBox);
  const first = boxAt(columns[0], rows[0]);
  const [column, row] = bands.map((list, axis) => {
    // As far away from the last one as that is from the one before.
    const [before, { start, end: last }] = list.slice(-2);
    const next = last + start - before.end;
    const box = axis ? { ...first, y: next } : { ...first, x: next };
    // A line beside the rows belongs to one hub. Lines of another one should not cross it.
    const between = axis
      ? { ...all, y: last, h: next - last }
      : { ...all, x: last, w: next - last };
    const isOpen = isFree(box) && (axis === (lr ? 0 : 1) || !hasLine(between));
    return { box, cost: isOpen ? growth(box) : Infinity };
  });
  const best = row.cost <= column.cost ? row : column;
  return best.cost < Infinity ? pointOf(best.box) : null;
}

/** @param {Box} b @returns {Point} */
const pointOf = (b) => [b.x, b.y];

/**
 * Ways for a new line that follow the lines of the peers and leave them only for
 * the last part to the element.
 * @param {GraphEdge} edge
 * @param {GraphNode} node The new end of the edge, already at its place.
 * @param {GraphNode[]} peers
 * @param {object} context
 * @param {boolean} context.lr
 * @param {(node: GraphNode) => GraphEdge[]} context.edgesOf
 * @returns {Point[][]} The best one first.
 */
export function lanesTo(edge, node, peers, { lr, edgesOf }) {
  const [u, v] = lr ? [0, 1] : [1, 0];
  const isFrom = edge.from === node.id;
  const hub = isFrom ? edge.to : edge.from;
  const look = lookOf(edge, hub);
  // Several lines between the same two elements each have their own lane.
  const alike = (/** @type {GraphNode} */ n) =>
    edgesOf(n).filter(
      (e) =>
        (isFrom ? e.from === n.id && e.to === hub : e.to === n.id && e.from === hub) &&
        lookOf(e, hub) === look,
    );
  const nth = alike(node).indexOf(edge);
  const own = anchorOf(node, lr);
  const isInRow = (/** @type {GraphNode} */ n) => isSame(anchorOf(n, lr)[u], own[u]);
  /** Lines from the hub to the peers by the way on which they leave it. @type {Map<string, { n: GraphNode, line: Point[] }[]>} */
  const lanes = new Map();
  for (const n of peers) {
    const line = [...(alike(n)[nth]?.points ?? [])];
    if (isFrom) line.reverse();
    if (line.length < 3) continue;
    const key = [...line[0], ...line[1].map((at, i) => Math.sign(at - line[0][i]))].join();
    lanes.set(key, [...(lanes.get(key) ?? []), { n, line }]);
  }
  const away = (/** @type {GraphNode} */ n) => {
    const at = anchorOf(n, lr);
    return Math.abs(at[u] - own[u]) * 1000 + Math.abs(at[v] - own[v]);
  };
  // The line of a single peer belongs to that one alone. A row has its lane already.
  const hasRow = peers.some(isInRow);
  const patterns = [...lanes.values()]
    .filter((list) => list.length > 1)
    .flat()
    .filter(({ n }) => !hasRow || isInRow(n))
    .map(({ n, line }) => ({ n, line, away: away(n) }))
    .sort((a, b) => a.away - b.away)
    .slice(0, PATTERNS);

  const middleOf = (/** @type {GraphNode} */ n) => slideRange(n, v).reduce((a, b) => a + b) / 2;
  const [low, high] = slideRange(node, v);
  return patterns.flatMap(({ n, line }) => {
    const points = line.map((p) => /** @type {Point} */ ([...p]));
    const [before, lane, turn, end] = [-4, -3, -2, -1].map((i) => points.at(i));
    if (!lane || !turn || !end || lane[u] !== turn[u] || turn[v] !== end[v]) return [];
    const place = middleOf(node) + end[v] - middleOf(n);
    if (place < low - 0.5 || place > high + 0.5) return [];
    // The lines arrive at this side of the elements, from the lane in front of it.
    const sign = Math.sign(end[u] - turn[u]);
    const sideOf = (/** @type {GraphNode} */ m) => {
      const [at, size] = lr ? [m.x, m.width] : [m.y, m.height];
      return sign > 0 ? at : at + size;
    };
    if (!hasRow) {
      // The lane of another row is as far away from the largest element as here.
      if (!before || before[v] !== lane[v]) return [];
      const row = peers.filter((m) => isSame(anchorOf(m, lr)[u], anchorOf(n, lr)[u]));
      const front = sign * Math.min(...row.map((m) => sign * sideOf(m)));
      const at = lane[u] + sideOf(node) - front;
      if ((at - before[u]) * (lane[u] - before[u]) <= 0) return [];
      lane[u] = turn[u] = at;
    }
    const room = Math.min(HEAD_ROOM, Math.abs(end[u] - line[line.length - 2][u]));
    end[u] = sideOf(node);
    if ((end[u] - turn[u]) * sign < room - 0.5) return [];
    turn[v] = end[v] = place;
    const way = normalizeRoute(points);
    return [isFrom ? way.reverse() : way];
  });
}
