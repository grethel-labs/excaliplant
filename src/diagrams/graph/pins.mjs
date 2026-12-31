/**
 * Put chosen positions into an earlier layout, before the arranger makes room
 * around them.
 * @module diagrams/graph/pins
 */

import { SpatialIndex } from "../../layout/spatial.mjs";

/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/positions.mjs").Position} Position */
/** @typedef {import("./arrange.mjs").HeldNode} HeldNode */

/**
 * Change the held nodes so that the pinned ones are at their position. The
 * content of a pinned group moves with it, except for what is pinned itself.
 * @param {Map<GraphNode, HeldNode>} held Changed in place.
 * @param {Map<GraphNode, Position>} pins In the coordinates of the layout.
 * @param {object} [options]
 * @param {boolean} [options.regular] The layout is a new one that nobody has
 *   arranged. Groups then follow their pinned content. Otherwise they stay.
 * @param {boolean} [options.loose] Nothing makes way, so parts may overlap.
 */
export function pinNodes(held, pins, { regular = false, loose = false } = {}) {
  for (const group of [...held.keys()].sort((a, b) => a.depth - b.depth))
    if (held.get(group)?.node) expandAround(group, held, pins);
  const before = new Map([...held].map(([n, h]) => [n, { x: h.x, y: h.y }]));
  // From the outside in: a group that moves takes the ones in it along.
  const all = [...pins.keys(), ...(regular ? groupsAround(pins) : [])];
  for (const n of all.sort((a, b) => a.depth - b.depth)) {
    if (!pins.has(n)) {
      followContent(n, held, pins);
      continue;
    }
    const { x, y } = /** @type {Position} */ (pins.get(n));
    const h = held.get(n);
    if (h) moveContent(n, held, x - h.x, y - h.y);
    // The content has no place relative to this group yet and gets a new one.
    else for (const c of contentOf(n)) if (!pins.has(c)) held.delete(c);
    held.set(n, { ...h, x, y, exact: true });
  }
  for (const [n, h] of held) {
    const old = before.get(n);
    if (!old || old.x !== h.x || old.y !== h.y) h.moved = true;
    if (old && !h.fresh) h.from = old;
    if (loose) h.exact = true;
  }
}

/**
 * Nodes without a position that ended up below a pinned node, because there was
 * no room for them.
 * @param {Iterable<GraphNode>} nodes With their final geometry.
 * @param {Map<GraphNode, Position>} pins
 */
export function coveredBy(nodes, pins) {
  /** @type {SpatialIndex<GraphNode>} */
  const index = new SpatialIndex();
  const boxOf = (/** @type {GraphNode} */ n) => ({ x: n.x, y: n.y, w: n.width, h: n.height });
  for (const n of pins.keys()) if (!n.container) index.add(boxOf(n), n);
  const overlap = (/** @type {GraphNode} */ a, /** @type {GraphNode} */ b) =>
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.01 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.01;
  return [...nodes].filter(
    (n) =>
      !n.removed &&
      !n.container &&
      !pins.has(n) &&
      index.query(boxOf(n)).some((pinned) => overlap(pinned, n)),
  );
}

/**
 * Groups without a position of their own that hold pinned elements.
 * @param {Map<GraphNode, Position>} pins
 */
function groupsAround(pins) {
  /** @type {Set<GraphNode>} */
  const groups = new Set();
  for (const n of pins.keys())
    for (let p = n.parent; p && !groups.has(p); p = p.parent) if (!pins.has(p)) groups.add(p);
  return groups;
}

/**
 * A group whose whole content is pinned is drawn around it. One that would be
 * somewhere else than its pinned content moves there with the rest.
 * @param {GraphNode} group
 * @param {Map<GraphNode, HeldNode>} held
 * @param {Map<GraphNode, Position>} pins
 */
function followContent(group, held, pins) {
  const own = held.get(group);
  if (!own) return;
  if (isPinnedInside(group, pins)) {
    held.delete(group);
    return;
  }
  const children = group.children.filter((c) => pins.has(c) && held.has(c));
  const isNear = (/** @type {GraphNode} */ c) => {
    const { x, y } = /** @type {Position} */ (pins.get(c));
    const { width = 0, height = 0 } = /** @type {HeldNode} */ (held.get(c));
    const [w, h] = [own.width ?? 0, own.height ?? 0];
    return x < own.x + w && y < own.y + h && x + width > own.x && y + height > own.y;
  };
  if (!children.length || children.some(isNear)) return;
  const [first] = children;
  const from = /** @type {HeldNode} */ (held.get(first));
  const to = /** @type {Position} */ (pins.get(first));
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  held.set(group, { ...own, x: own.x + dx, y: own.y + dy });
  moveContent(group, held, dx, dy);
}

/**
 * A group that is expanded now can have been moved while it was collapsed. It
 * goes to its own position, or to where its pinned content is.
 * @param {GraphNode} group
 * @param {Map<GraphNode, HeldNode>} held
 * @param {Map<GraphNode, Position>} pins
 */
function expandAround(group, held, pins) {
  const own = /** @type {HeldNode} */ (held.get(group));
  let [from, to] = [/** @type {Position} */ (own), pins.get(group)];
  if (!to) {
    const pinned = contentOf(group).filter((c) => pins.has(c));
    if (!pinned.length) return;
    const first = pinned.find((c) => held.has(c));
    // Nothing is known about its content, so it is drawn around that.
    if (!first) return void held.delete(group);
    const h = /** @type {HeldNode} */ (held.get(first));
    [from, to] = [h.node ?? h, /** @type {Position} */ (pins.get(first))];
  }
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  held.set(group, movedBy(own, dx, dy));
  moveContent(group, held, dx, dy);
}

/** @param {HeldNode} h @param {number} dx @param {number} dy @returns {HeldNode} */
function movedBy(h, dx, dy) {
  const node = h.node && { x: h.node.x + dx, y: h.node.y + dy };
  return { ...h, x: h.x + dx, y: h.y + dy, ...(node && { node }) };
}

/** Whether every element in a group is pinned. @param {GraphNode} group @param {Map<GraphNode, Position>} pins @returns {boolean} */
function isPinnedInside(group, pins) {
  const children = group.children.filter((c) => !c.removed);
  return (
    children.length > 0 &&
    children.every((c) => pins.has(c) || (c.container && isPinnedInside(c, pins)))
  );
}

/** @param {GraphNode} group @param {Map<GraphNode, HeldNode>} held @param {number} dx @param {number} dy */
function moveContent(group, held, dx, dy) {
  if (!dx && !dy) return;
  for (const c of contentOf(group)) {
    const h = held.get(c);
    if (h) held.set(c, movedBy(h, dx, dy));
  }
}

/** Everything inside a group. @param {GraphNode} group */
function contentOf(group) {
  const all = [...group.children];
  for (const n of all) for (const c of n.children) all.push(c);
  return all;
}
