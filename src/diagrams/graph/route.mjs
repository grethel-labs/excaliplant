/**
 * Post-processing of ELK routes. ELK knows nothing about container titles,
 * arrowhead sizes or how ugly a 6 px jog looks, so after layout we nudge
 * orthogonal routes:
 *
 * - keep lines out of container titles / package tabs,
 * - leave room for a full-size arrowhead on the last segment,
 * - straighten Z-shaped jogs between two boxes that face each other.
 *
 * Every pass only moves whole axis-aligned segments (and slides the end point
 * along the node side it already sits on), so routes stay orthogonal.
 * @module diagrams/graph/route
 */

import { segmentInBox } from "../../layout/labels.mjs";
import { tabHeight } from "./toggle.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {[number, number]} Point */
/** @typedef {{ dx: number, dy: number, w: number, h: number }} RelBox */
/** @typedef {import("../../layout/labels.mjs").Box} Box */

/** Length the last segment needs so the arrowhead keeps its full size. */
export const HEAD_ROOM = 30;
const MARGIN = 6;
/** Space between the outline of a group and its content. */
export const GROUP_PADDING = 20;

/**
 * Space between the top of a group and its content.
 * @param {GraphNode} group
 */
export const groupTop = (group) => group.data.geo.headerHeight + 10;

/**
 * Smallest width and height of a group.
 * @param {GraphNode} group
 * @returns {[number, number]}
 */
export function groupMinimum(group) {
  return [Math.max(group.data.geo.minWidth, 100), groupTop(group) + 40];
}

/** Whether a node is a group with a tab at its top left. @param {GraphNode} node */
export const hasTab = (node) =>
  node.container && (node.shape === "package" || node.shape === "folder");

/**
 * Width of the tab of a package / folder container.
 * @param {GraphNode} node
 */
export function tabWidth(node) {
  const geo = node.data.geo;
  return Math.max(24, Math.min(node.width, geo.minWidth - 8));
}

/**
 * Where the title of a container may sit, relative to the container.
 * Packages and frames have a fixed tab; other containers offer the centre
 * and both corners.
 * @param {GraphNode} node
 * @returns {{ boxes: RelBox[], fixed: boolean }}
 */
export function titleCandidates(node) {
  const geo = node.data.geo;
  const blocks = /** @type {{ width: number, height: number }[]} */ (geo.blocks);
  const bw = Math.max(0, ...blocks.map((b) => b.width));
  const bh = blocks.reduce((s, b) => s + b.height, 0);
  if (hasTab(node))
    return { boxes: [{ dx: 0, dy: 0, w: tabWidth(node), h: geo.headerHeight }], fixed: true };
  if (node.shape === "frame")
    return { boxes: [{ dx: 0, dy: 0, w: bw + 28, h: bh + 8 }], fixed: true };
  const top = 8 + (node.shape === "node" ? 10 : 0) + (node.shape === "cloud" ? 14 : 0);
  const w = bw + 8;
  const h = bh + 4;
  return {
    boxes: [
      { dx: (node.width - bw) / 2 - 4, dy: top - 2, w, h },
      { dx: 10, dy: top - 2, w, h },
      { dx: node.width - bw - 18, dy: top - 2, w, h },
    ],
    fixed: false,
  };
}

/**
 * @param {GraphNode | undefined} n
 */
function movable(n) {
  return !!n && !n.data.ports;
}

/**
 * Icon box of shapes with the label underneath (actors, interfaces …).
 * @param {GraphNode} n
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
export function iconBox(n) {
  const geo = n.data.geo;
  if (geo?.placement !== "below" || !geo.icon) return null;
  const [iw, ih] = geo.icon;
  return { x: n.x + (n.width - iw) / 2, y: n.y, w: iw, h: ih };
}

/**
 * @param {GraphNode} n
 */
function isRound(n) {
  return !!n.data.round || n.data.pseudo || ["usecase", "circle", "diamond"].includes(n.shape);
}

/**
 * Shared state of one tidy run.
 * @param {GraphModel} model
 */
function context(model) {
  const leaves = [...model.nodes.values()].filter(
    (n) => !n.removed && !n.hidden && !n.container && n.width > 0,
  );
  const edges = model.edges.filter(
    (e) => e.points.length >= 2 && model.nodes.has(e.from) && model.nodes.has(e.to),
  );
  /** Routes that come into effect together with the one that is being moved. @type {Map<GraphEdge, Point[]>} */
  const planned = new Map();
  /** Places of titles that lines have to go around, by group. @type {Map<GraphNode, Box>} */
  const titles = new Map();
  return { model, leaves, edges, planned, titles };
}

/** @typedef {ReturnType<typeof context>} Ctx */

/**
 * Whether any segment of `pts` runs through the interior of a node.
 * @param {Ctx} ctx
 * @param {Point[]} pts
 * @param {number[]} segments Indices of the segments to test.
 */
function hitsNode(ctx, pts, segments) {
  for (const i of segments) {
    if (i < 0 || i >= pts.length - 1) continue;
    for (const n of ctx.leaves) {
      const box = { x: n.x + 1.5, y: n.y + 1.5, w: n.width - 3, h: n.height - 3 };
      if (segmentInBox(pts[i], pts[i + 1], box) > 0.5) return true;
    }
  }
  return false;
}

/** Lines closer than this look like one. */
const APART = 5;

/**
 * Length that a route shares with those of other edges.
 * @param {Ctx} ctx
 * @param {GraphEdge} self
 * @param {Point[]} pts
 */
function sharedLength(ctx, self, pts) {
  const [xs, ys] = [0, 1].map((k) => pts.map((p) => p[k]));
  const [left, right] = [Math.min(...xs) - APART, Math.max(...xs) + APART];
  const [top, bottom] = [Math.min(...ys) - APART, Math.max(...ys) + APART];
  let length = 0;
  for (const e of ctx.edges) {
    if (e.id === self.id) continue;
    const other = ctx.planned.get(e) ?? e.points;
    for (let j = 1; j < other.length; j++) {
      const [c, d] = [other[j - 1], other[j]];
      if (Math.max(c[0], d[0]) < left || Math.min(c[0], d[0]) > right) continue;
      if (Math.max(c[1], d[1]) < top || Math.min(c[1], d[1]) > bottom) continue;
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        for (const ax of [0, 1]) {
          if (Math.abs(a[ax] - b[ax]) > 0.5 || Math.abs(c[ax] - d[ax]) > 0.5) continue;
          if (Math.abs(a[ax] - c[ax]) >= APART) continue;
          const o = 1 - ax;
          const shared =
            Math.min(Math.max(a[o], b[o]), Math.max(c[o], d[o])) -
            Math.max(Math.min(a[o], b[o]), Math.min(c[o], d[o]));
          length += Math.max(0, shared);
        }
      }
    }
  }
  return length;
}

/**
 * Whether a new route lies on the line of another edge where the old one did not.
 * @param {Ctx} ctx
 * @param {GraphEdge} edge
 * @param {Point[]} next
 * @param {Point[]} pts
 */
function isCovering(ctx, edge, next, pts) {
  const shared = sharedLength(ctx, edge, next);
  return shared > 1 && shared > sharedLength(ctx, edge, pts) + 1;
}

/**
 * Whether the end point `p` lies on a border of `node` that is crossed along
 * `axis` (the end can slide along that border).
 * @param {GraphNode} node
 * @param {Point} p
 * @param {number} axis Axis the point is going to move along (0 = x, 1 = y).
 */
function onBorder(node, p, axis) {
  const o = 1 - axis;
  const pos = o === 0 ? node.x : node.y;
  const size = o === 0 ? node.width : node.height;
  return Math.abs(p[o] - pos) < 1.5 || Math.abs(p[o] - (pos + size)) < 1.5;
}

/**
 * Allowed range for an end point sliding along `axis` of `node`.
 * @param {GraphNode} node
 * @param {number} axis
 * @param {boolean} [isRight] The end is on the right side.
 * @returns {[number, number]}
 */
export function slideRange(node, axis, isRight = false) {
  const icon = iconBox(node);
  if (icon) {
    const [pos, size] = axis === 0 ? [icon.x, icon.w] : [icon.y, icon.h];
    return [pos + size * 0.2, pos + size * 0.8];
  }
  const pos = axis === 0 ? node.x : node.y;
  const size = axis === 0 ? node.width : node.height;
  // Round outlines are clipped at draw time; stay near the middle so the
  // clipped end still sits on a sensible part of the curve.
  if (isRound(node)) return [pos + size * 0.2, pos + size * 0.8];
  const inset = Math.min(8, size / 4);
  // Beside the tab there is nothing to end at.
  const tab = isRight && hasTab(node) ? node.data.geo.headerHeight : tabHeight(node);
  const top = axis === 1 ? Math.max(inset, tab + 4) : inset;
  return [pos + top, pos + size - inset];
}

/**
 * Another edge already ends within `gap` of `at` on the same side of `node`.
 * @param {Ctx} ctx
 * @param {GraphEdge} self
 * @param {GraphNode} node
 * @param {Point} at
 * @param {number} axis
 */
function crowded(ctx, self, node, at, axis, gap = 9) {
  const o = 1 - axis;
  for (const e of ctx.edges) {
    for (const [end, id] of /** @type {const} */ ([
      [e.points[0], e.from],
      [e.points[e.points.length - 1], e.to],
    ])) {
      // Own ends are replaced by the caller.
      if (e.id === self.id) continue;
      if (id !== node.id) continue;
      if (Math.abs(end[o] - at[o]) > 1.5) continue;
      if (Math.abs(end[axis] - at[axis]) < gap) return true;
    }
  }
  return false;
}

/**
 * Move axis-aligned segment `i` of an edge route to coordinate `to` along the
 * axis perpendicular to it.
 * @param {Ctx} ctx
 * @param {GraphEdge} e
 * @param {Point[]} pts
 * @param {number} i
 * @param {number} to
 * @param {boolean} [collapse] Allow a neighbour to shrink to nothing (the jog disappears).
 * @returns {Point[] | null} New route, or null when the move is not possible.
 */
function shiftSegment(ctx, e, pts, i, to, collapse = false) {
  const n = pts.length;
  const a = pts[i];
  const b = pts[i + 1];
  const vertical = Math.abs(a[0] - b[0]) < 0.5;
  const horizontal = Math.abs(a[1] - b[1]) < 0.5;
  if (vertical === horizontal) return null;
  const ax = vertical ? 0 : 1;
  const o = 1 - ax;
  /** @type {Point[]} */
  const next = pts.map((p) => [p[0], p[1]]);
  next[i][ax] = to;
  next[i + 1][ax] = to;
  // Neighbouring segments must be perpendicular (they only stretch).
  for (const j of [i - 1, i + 1]) {
    if (j < 0 || j >= n - 1) continue;
    if (Math.abs(pts[j][o] - pts[j + 1][o]) > 0.5) return null;
    const len = Math.abs(next[j][ax] - next[j + 1][ax]);
    if (len < 6 && !(collapse && len < 0.5)) return null;
    // Keep the direction: a flipped neighbour makes the route double back.
    const was = Math.sign(pts[j + 1][ax] - pts[j][ax]);
    const now = Math.sign(next[j + 1][ax] - next[j][ax]);
    if (was !== 0 && now !== 0 && was !== now) return null;
  }
  // Ends slide along the node side they sit on.
  /** @type {[number, GraphNode | undefined][]} */
  const ends = [];
  if (i === 0) ends.push([0, ctx.model.nodes.get(e.from)]);
  if (i + 1 === n - 1) ends.push([n - 1, ctx.model.nodes.get(e.to)]);
  for (const [idx, node] of ends) {
    if (!node || !movable(node) || !onBorder(node, pts[idx], ax)) return null;
    const isRight = ax === 1 && pts[idx][0] > node.x + node.width / 2;
    const [lo, hi] = slideRange(node, ax, isRight);
    if (to < lo || to > hi) return null;
    if (crowded(ctx, e, node, next[idx], ax)) return null;
  }
  if (hitsNode(ctx, next, [i - 1, i, i + 1]) || isCovering(ctx, e, next, pts)) return null;
  return next;
}

/**
 * Route the segments of `e` away from `box` (absolute coordinates).
 * @param {Ctx} ctx
 * @param {GraphEdge} e
 * @param {{ x: number, y: number, w: number, h: number }} box
 * @param {{ x: number, y: number, w: number, h: number }} bounds Region the route may be moved within.
 * @param {boolean} [detour] Allow bumps around the box when no segment can slide (fixed tabs).
 * @returns {{ pts: Point[], cost: number } | null} null = still crossing.
 */
function clearBox(ctx, e, box, bounds, detour = false) {
  const zone = {
    x: box.x - MARGIN,
    y: box.y - MARGIN,
    w: box.w + 2 * MARGIN,
    h: box.h + 2 * MARGIN,
  };
  let pts = /** @type {Point[]} */ (e.points.map((p) => [p[0], p[1]]));
  let cost = 0;
  for (let guard = 0; guard < 6; guard++) {
    let hit = -1;
    for (let i = 0; i < pts.length - 1; i++) {
      if (segmentInBox(pts[i], pts[i + 1], zone) > 0.5) {
        hit = i;
        break;
      }
    }
    if (hit < 0) return { pts, cost };
    const vertical = Math.abs(pts[hit][0] - pts[hit + 1][0]) < 0.5;
    const ax = vertical ? 0 : 1;
    const from = ax === 0 ? zone.x : zone.y;
    const size = ax === 0 ? zone.w : zone.h;
    const lo = ax === 0 ? bounds.x + 10 : bounds.y + 10;
    const hi = ax === 0 ? bounds.x + bounds.w - 10 : bounds.y + bounds.h - 10;
    const at = pts[hit][ax];
    /** @type {{ to: number, d: number }[]} */
    const sides = [0, 1, 2, 3, 4, 5].flatMap((k) => [
      { to: from + size + 1 + 10 * k, d: from + size + 1 + 10 * k - at },
      { to: from - 1 - 10 * k, d: at - (from - 1 - 10 * k) },
    ]);
    sides.sort((p, q) => p.d - q.d);
    const options = sides.filter((c) => c.to >= lo && c.to <= hi);
    let moved = null;
    for (const c of options) {
      moved = shiftSegment(ctx, e, pts, hit, c.to);
      if (moved) {
        cost += c.d;
        break;
      }
    }
    if (!moved) {
      // No segment can slide: step around the box instead.
      // Inside the group if possible, otherwise around its corner.
      const around = sides.filter((c) => c.to <= lo - 15 || c.to >= hi + 15).slice(0, 2);
      const ways = [...options.slice(0, 4), ...around].map((c) => c.to);
      const bump = detour ? detourAround(ctx, e, pts, hit, zone, ways) : null;
      if (!bump) return null;
      cost += bump.cost;
      moved = bump.pts;
    }
    pts = moved;
  }
  return null;
}

/** Distances of the two bends from the box that a line goes around, the nearest first. */
const LANES = [6, 14, 22, 30]
  .flatMap((a, _, all) => all.map((b) => [a, b]))
  .sort((p, q) => p[0] + p[1] - q[0] - q[1]);

/**
 * Lead segment `hit` around `zone` with a small bump. Of the free ways it takes
 * the one that crosses the fewest lines and titles, and of these the first.
 * @param {Ctx} ctx
 * @param {GraphEdge} e
 * @param {Point[]} pts
 * @param {number} hit
 * @param {{ x: number, y: number, w: number, h: number }} zone
 * @param {number[]} sides Candidate coordinates for the bump, perpendicular to the segment.
 * @returns {{ pts: Point[], cost: number } | null}
 */
function detourAround(ctx, e, pts, hit, zone, sides) {
  const a = pts[hit];
  const b = pts[hit + 1];
  const ax = Math.abs(a[0] - b[0]) < 0.5 ? 0 : 1;
  const o = 1 - ax;
  const dir = Math.sign(b[o] - a[o]);
  if (dir === 0 || !sides.length) return null;
  const z0 = o === 0 ? zone.x : zone.y;
  const z1 = z0 + (o === 0 ? zone.w : zone.h);
  const [near, far] = dir > 0 ? [z0, z1] : [z1, z0];
  const range = [Math.min(a[ax], ...sides), Math.max(a[ax], ...sides)];
  const crossed = linesIn(ctx, e, ax === 0 ? [range, [a[o], b[o]]] : [[a[o], b[o]], range]);
  const titles = [...ctx.titles.values()].filter((t) => segmentInBox(a, b, t) <= 0.5);
  let best = null;
  let least = Infinity;
  for (const to of sides) {
    // Other lines may have taken the nearest way around the same box.
    for (const [before, after] of LANES) {
      const enter = near - dir * before;
      const leave = far + dir * after;
      // Both bends must lie properly inside the segment.
      if ((enter - a[o]) * dir < 8 || (b[o] - leave) * dir < 8) continue;
      const bump = [
        [a[ax], enter],
        [to, enter],
        [to, leave],
        [a[ax], leave],
      ].map(([u, v]) => /** @type {Point} */ (ax === 0 ? [u, v] : [v, u]));
      const way = [a, ...bump, b];
      let count = 0;
      for (let i = 1; i < way.length; i++) {
        for (const [c, d] of crossed) if (isCrossing(way[i - 1], way[i], c, d)) count++;
        for (const t of titles) if (segmentInBox(way[i - 1], way[i], t) > 0.5) count += 2;
      }
      if (count >= least) continue;
      const next = [...pts.slice(0, hit + 1), ...bump, ...pts.slice(hit + 1)];
      if (hitsNode(ctx, next, [hit, hit + 1, hit + 2, hit + 3, hit + 4])) continue;
      if (isCovering(ctx, e, next, pts)) continue;
      [best, least] = [{ pts: next, cost: 2 * Math.abs(to - a[ax]) + 20 }, count];
      if (!count) return best;
    }
  }
  return best;
}

/**
 * Segments of other edges that reach into an area.
 * @param {Ctx} ctx
 * @param {GraphEdge} self
 * @param {number[][]} area Two values each for x and y, in any order.
 */
function linesIn(ctx, self, area) {
  /** @type {[Point, Point][]} */
  const out = [];
  for (const e of ctx.edges) {
    if (e.id === self.id) continue;
    const pts = ctx.planned.get(e) ?? e.points;
    for (let i = 1; i < pts.length; i++) {
      const [c, d] = [pts[i - 1], pts[i]];
      const isNear = area.every(
        ([p, q], k) =>
          Math.max(c[k], d[k]) >= Math.min(p, q) && Math.min(c[k], d[k]) <= Math.max(p, q),
      );
      if (isNear) out.push([c, d]);
    }
  }
  return out;
}

/**
 * Whether two segments along the axes cross.
 * @param {Point} a
 * @param {Point} b
 * @param {Point} c
 * @param {Point} d
 */
function isCrossing(a, b, c, d) {
  const axis = Math.abs(a[0] - b[0]) < 0.5 ? 0 : 1;
  const m = 1 - axis;
  if (Math.abs(c[m] - d[m]) > 0.5) return false;
  const isBetween = (/** @type {number} */ v, /** @type {number} */ p, /** @type {number} */ q) =>
    v > Math.min(p, q) && v < Math.max(p, q);
  return isBetween(a[axis], c[axis], d[axis]) && isBetween(c[m], a[m], b[m]);
}

/**
 * Choose each container's title position and move lines out of the way.
 * The chosen box is stored in `node.data.titleBox` (relative to the node).
 * @param {Ctx} ctx
 */
function clearTitles(ctx) {
  const containers = [...ctx.model.nodes.values()]
    .filter((n) => n.container && !n.removed && !n.hidden && n.data.geo?.blocks?.length)
    .sort((a, b) => a.depth - b.depth);
  const placeOf = (/** @type {GraphNode} */ c, /** @type {RelBox} */ rel) => ({
    x: c.x + rel.dx,
    y: c.y + rel.dy,
    w: rel.w,
    h: rel.h,
  });
  for (const c of containers) {
    const { boxes, fixed } = titleCandidates(c);
    if (fixed) ctx.titles.set(c, placeOf(c, boxes[0]));
  }
  for (const c of containers) {
    const { boxes, fixed } = titleCandidates(c);
    // Edges ending at the container itself legitimately touch its border.
    const edges = ctx.edges.filter((e) => e.from !== c.id && e.to !== c.id);
    /** @type {{ idx: number, score: number, results: Map<GraphEdge, Point[]> }[]} */
    const options = [];
    boxes.forEach((rel, idx) => {
      const box = placeOf(c, rel);
      const bounds = { x: c.x, y: c.y, w: c.width, h: c.height };
      let score = idx * 30;
      /** @type {Map<GraphEdge, Point[]>} */
      const results = new Map();
      // Each move sees the ones before it, or two lines would end up in one place.
      ctx.planned = results;
      for (const e of edges) {
        const crossing = e.points.some(
          (p, i) =>
            i > 0 &&
            segmentInBox(e.points[i - 1], p, {
              x: box.x - 2,
              y: box.y - 2,
              w: box.w + 4,
              h: box.h + 4,
            }) > 0.5,
        );
        if (!crossing) continue;
        const r = clearBox(ctx, e, box, bounds, fixed);
        if (r) {
          score += 20 + r.cost;
          results.set(e, r.pts);
        } else score += 1000;
      }
      options.push({ idx, score, results });
    });
    options.sort((p, q) => p.score - q.score || p.idx - q.idx);
    const best = options[0];
    ctx.planned = new Map();
    for (const [e, pts] of best.results) e.points = pts;
    c.data.title = best.idx;
    c.data.titleBox = boxes[best.idx];
    ctx.titles.set(c, placeOf(c, boxes[best.idx]));
  }
}

/**
 * Give the last segment of every headed end room for a full arrowhead.
 * @param {Ctx} ctx
 */
function makeHeadRoom(ctx) {
  for (const e of ctx.edges) {
    if (e.from === e.to) continue;
    for (const end of /** @type {const} */ (["end", "start"])) {
      if (!(end === "end" ? e.endHead : e.startHead)) continue;
      const original = e.points;
      const flip = end === "start";
      /** @type {Point[]} */
      let pts = flip ? [...original].reverse() : original;
      const n = pts.length;
      if (n < 3) continue;
      const last = Math.hypot(pts[n - 1][0] - pts[n - 2][0], pts[n - 1][1] - pts[n - 2][1]);
      if (last >= HEAD_ROOM - 0.5) continue;
      const vertical = Math.abs(pts[n - 1][0] - pts[n - 2][0]) < 0.5;
      const ax = vertical ? 1 : 0;
      const dir = Math.sign(pts[n - 1][ax] - pts[n - 2][ax]);
      const to = pts[n - 2][ax] - dir * (HEAD_ROOM - last);
      // Work on a flipped copy so "end" logic applies to both ends.
      const probe = { ...e, points: pts, from: flip ? e.to : e.from, to: flip ? e.from : e.to };
      const moved = shiftSegment(ctx, /** @type {GraphEdge} */ (probe), pts, n - 3, to);
      if (!moved) continue;
      pts = moved;
      e.points = flip ? pts.reverse() : pts;
    }
  }
}

/**
 * Move line ends that reach a group from the right down to its body, because
 * nothing is beside the tab. A line that cannot move ends at the tab.
 * @param {Ctx} ctx
 */
function leaveTabs(ctx) {
  for (const e of ctx.edges) {
    if (e.from === e.to) continue;
    for (const id of [e.from, e.to]) {
      const node = ctx.model.nodes.get(id);
      const pts = e.points;
      const at = id === e.from ? 0 : pts.length - 1;
      const i = Math.min(at, pts.length - 2);
      const y = pts[at][1];
      if (!node || !hasTab(node) || Math.abs(pts[i][1] - pts[i + 1][1]) > 0.5) continue;
      const [lo, hi] = slideRange(node, 1, true);
      if (y >= lo || Math.abs(pts[at][0] - node.x - node.width) > 1.5) continue;
      for (let to = lo + 4; to <= hi; to += 10) {
        const moved = shiftSegment(ctx, e, pts, i, to) ?? stepDown(ctx, e, pts, at, to);
        if (!moved) continue;
        e.points = moved;
        break;
      }
    }
  }
}

/**
 * Lead the end of a straight line to another height with two bends.
 * @param {Ctx} ctx
 * @param {GraphEdge} e
 * @param {Point[]} pts
 * @param {number} at Index of the end.
 * @param {number} to
 * @returns {Point[] | null}
 */
function stepDown(ctx, e, pts, at, to) {
  if (pts.length !== 2) return null;
  const [end, other] = [pts[at], pts[1 - at]];
  if (Math.abs(end[0] - other[0]) < 2 * HEAD_ROOM || Math.abs(end[1] - to) < 6) return null;
  const x = (end[0] + other[0]) / 2;
  /** @type {Point[]} */
  const next = [
    [end[0], to],
    [x, to],
    [x, other[1]],
    [other[0], other[1]],
  ];
  if (at !== 0) next.reverse();
  return hitsNode(ctx, next, [0, 1, 2]) || isCovering(ctx, e, next, pts) ? null : next;
}

/**
 * Replace Z-shaped jogs between two boxes by one straight line.
 * @param {Ctx} ctx
 */
function straighten(ctx) {
  for (const e of ctx.edges) {
    if (e.from === e.to) continue;
    const pts = e.points;
    if (pts.length !== 4) continue;
    const from = ctx.model.nodes.get(e.from);
    const to = ctx.model.nodes.get(e.to);
    if (!from || !to || !movable(from) || !movable(to) || from.container || to.container) continue;
    for (const ax of [1, 0]) {
      const o = 1 - ax;
      // p0→p1 and p2→p3 run along `o`, the jog p1→p2 along `ax`.
      if (
        Math.abs(pts[0][ax] - pts[1][ax]) > 0.5 ||
        Math.abs(pts[2][ax] - pts[3][ax]) > 0.5 ||
        Math.abs(pts[1][o] - pts[2][o]) > 0.5
      )
        continue;
      if (!onBorder(from, pts[0], ax) || !onBorder(to, pts[3], ax)) continue;
      const [l1, h1] = slideRange(from, ax);
      const [l2, h2] = slideRange(to, ax);
      const lo = Math.max(l1, l2);
      const hi = Math.min(h1, h2);
      if (hi < lo) continue;
      const want = (pts[0][ax] + pts[3][ax]) / 2;
      const c = Math.min(hi, Math.max(lo, want));
      /** @type {Point} */
      const p0 = [pts[0][0], pts[0][1]];
      /** @type {Point} */
      const p3 = [pts[3][0], pts[3][1]];
      p0[ax] = c;
      p3[ax] = c;
      if (crowded(ctx, e, from, p0, ax) || crowded(ctx, e, to, p3, ax)) continue;
      const next = [p0, p3];
      if (hitsNode(ctx, next, [0]) || isCovering(ctx, e, next, pts)) continue;
      e.points = next;
      break;
    }
  }
}

/**
 * Snap near-equal coordinates, drop zero-length segments and merge collinear
 * ones so later passes see clean orthogonal routes.
 * @param {Point[]} pts
 * @returns {Point[]}
 */
export function normalizeRoute(pts) {
  /** @type {Point[]} */
  const snapped = pts.map((p) => [p[0], p[1]]);
  for (let i = 1; i < snapped.length; i++) {
    for (const k of [0, 1]) {
      if (Math.abs(snapped[i][k] - snapped[i - 1][k]) < 1.5) snapped[i][k] = snapped[i - 1][k];
    }
  }
  /** @type {Point[]} */
  const out = [];
  for (const p of snapped) {
    const prev = out[out.length - 1];
    if (prev && prev[0] === p[0] && prev[1] === p[1]) continue;
    const before = out[out.length - 2];
    if (
      before &&
      prev &&
      ((before[0] === prev[0] &&
        prev[0] === p[0] &&
        (prev[1] - before[1]) * (p[1] - prev[1]) > 0) ||
        (before[1] === prev[1] && prev[1] === p[1] && (prev[0] - before[0]) * (p[0] - prev[0]) > 0))
    )
      out.pop();
    out.push(p);
  }
  return out.length >= 2 ? out : pts;
}

/**
 * Remove short jogs (a short segment between two parallel ones) by sliding
 * one of the neighbours onto the other.
 * @param {Ctx} ctx
 */
function removeJogs(ctx) {
  for (const e of ctx.edges) {
    if (e.from === e.to) continue;
    for (let guard = 0; guard < 4; guard++) {
      const pts = e.points;
      let changed = false;
      for (let i = 1; i < pts.length - 2 && !changed; i++) {
        const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        if (len > 40) continue;
        const vertical = Math.abs(pts[i][0] - pts[i + 1][0]) < 0.5;
        const ax = vertical ? 1 : 0;
        // The neighbours run along the jog's perpendicular; they must be parallel.
        if (
          Math.abs(pts[i - 1][ax] - pts[i][ax]) > 0.5 ||
          Math.abs(pts[i + 1][ax] - pts[i + 2][ax]) > 0.5
        )
          continue;
        for (const [seg, to] of [
          [i + 1, pts[i][ax]],
          [i - 1, pts[i + 1][ax]],
        ]) {
          const moved = shiftSegment(ctx, e, pts, seg, to, true);
          if (moved) {
            e.points = normalizeRoute(moved);
            changed = true;
            break;
          }
        }
      }
      if (!changed) break;
    }
  }
}

/**
 * Tidy all routes of a laid-out model.
 * @param {GraphModel} model
 */
export function tidyRoutes(model) {
  const ctx = context(model);
  for (const e of ctx.edges) e.points = normalizeRoute(e.points);
  straighten(ctx);
  removeJogs(ctx);
  if (model.direction === "LR") leaveTabs(ctx);
  clearTitles(ctx);
  makeHeadRoom(ctx);
}
