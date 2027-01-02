/**
 * Orthogonal routes between nodes that already have a position. ELK can only
 * route while it places the nodes itself, so a layout that keeps positions
 * needs this router for new connections and for those whose ends moved.
 *
 * A route is the cheapest path on a sparse grid: lines beside the nodes, beside
 * the routes that exist, and through the possible end points. Length, bends,
 * crossings and running along another line cost; nodes are never crossed.
 * @module diagrams/graph/router
 */

import { segmentInBox } from "../../layout/labels.mjs";
import { SpatialIndex } from "../../layout/spatial.mjs";
import {
  LOOP_GAP,
  LOOP_REACH,
  loopHalves,
  loopLabel,
  loopRange,
  loopRoute,
  loopSide,
  loopsOf,
} from "./loops.mjs";
import { HEAD_ROOM, normalizeRoute, slideRange, tabWidth } from "./route.mjs";

/** @typedef {import("../../layout/labels.mjs").Box} Box */
/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {[number, number]} Point */
/** @typedef {"N" | "S" | "E" | "W"} Side */

/**
 * A place where a route can start or end.
 * @typedef {object} Port
 * @property {number} axis Axis of the constant coordinate of the first segment (0 = x).
 * @property {number} dir Direction away from the node along the other axis.
 * @property {Point} at
 * @property {number} clear Distance to the border of the node, for icons narrower than their label.
 * @property {number} cost
 */

/** Something a line must not enter. Bounds by axis. @typedef {{ lo: Point, hi: Point, own: boolean }} Wall */
/** An axis-parallel line at `c` to keep apart from. @typedef {{ axis: number, c: number, lo: number, hi: number, along: number, reach: number, cross: number }} Rail */
/** An area that is better left free. @typedef {{ lo: Point, hi: Point }} Patch */

/** Distance that every route keeps from other nodes. */
const HARD = 8;
const BEND = 45;
const CROSSING = 35;
/** Crossing the border of a group that holds both ends. */
const LEAVING = 120;
/** Running along another line, or over a label, head or title, per px. */
const COVERED = 5;
/** Distance of parallel lines. */
const TRACK = 12;
const CROWDED = 60;
const SHORT_END = 120;
/** An end on a side that the flow does not use. */
const SIDEWAYS = 20;
/** An end next to a corner of its node instead of in the middle of the side. */
const CORNER = 50;

/**
 * How carefully to search. The first one finds the cheapest routes. The others
 * are for a diagram that would use up the work: a search heads for its goal more
 * directly (`greed` weighs the remaining way, so a route costs at most that much
 * more than the best one), on fewer grid lines and in a smaller window.
 * @typedef {object} Effort
 * @property {number} cost Measured work, as a share of the first one.
 * @property {number} greed
 * @property {number} lines Grid lines per axis. A larger grid is thinned out.
 * @property {number} window Largest second window around the two ends.
 */
/** @type {readonly Effort[]} */
const EFFORTS = Object.freeze([
  { cost: 1, greed: 1, lines: 320, window: Infinity },
  { cost: 0.85, greed: 1.1, lines: 320, window: Infinity },
  { cost: 0.65, greed: 1.25, lines: 320, window: Infinity },
  { cost: 0.35, greed: 1.5, lines: 160, window: 250 },
  { cost: 0.06, greed: 1.5, lines: 60, window: 90 },
  { cost: 0.03, greed: 1.5, lines: 24, window: 90 },
]);

/** Work that is left when enough is used to tell how much the routes need. */
const MEASURED = 0.9;
/** The estimate has to be so much above the work that is left before routes get worse. */
const TOLERANCE = 1.3;

/** Shapes whose outline leaves the corners of their box empty. */
const ROUNDED = new Set(["cloud", "database", "queue", "storage"]);

/** Search windows around the two ends of an edge. */
const MARGINS = [90, 700];

/**
 * How to search for a route.
 * @typedef {object} Attempt
 * @property {number} margin Space around the two ends that the route may use.
 * @property {number} hard Distance to other nodes.
 * @property {boolean} enterGroups Whether it may run through groups that hold neither end.
 * @property {number} [below] Only a cheaper route is of use.
 */

/** @param {GraphNode} n @returns {Box} */
export const boxOf = (n) => ({ x: n.x, y: n.y, w: n.width, h: n.height });

/** Space between two boxes by axis, negative where they overlap. @param {Box} a @param {Box} b @returns {[number, number]} */
export const gapsBetween = (a, b) => [
  Math.max(b.x - a.x - a.w, a.x - b.x - b.w),
  Math.max(b.y - a.y - a.h, a.y - b.y - b.h),
];

/** @param {Box} b @param {number} by @returns {Box} */
export const inflate = (b, by) => ({ x: b.x - by, y: b.y - by, w: b.w + 2 * by, h: b.h + 2 * by });

/** @param {GraphNode} outer @param {GraphNode | null} inner */
export function encloses(outer, inner) {
  for (let p = inner?.parent; p; p = p.parent) if (p === outer) return true;
  return false;
}

/** Nodes, groups and finished routes that new routes have to respect. */
export class Router {
  /**
   * @param {GraphModel} model Nodes and groups with their final position.
   * @param {{ left: number, spend: (steps: number) => void }} work
   */
  constructor(model, work) {
    this.model = model;
    this.work = work;
    this.lr = model.direction === "LR";
    this.effort = EFFORTS[0];
    /** Work and length of what {@link plan} looks after, `done` as if all of it was searched with the first effort. */
    this.progress = { limit: 0, ahead: 0, done: 0 };
    /** @type {SpatialIndex<GraphNode>} */
    this.leaves = new SpatialIndex();
    /** @type {SpatialIndex<GraphNode>} */
    this.groups = new SpatialIndex();
    /** @type {SpatialIndex<{ a: Point, b: Point, edge: GraphEdge }>} */
    this.lines = new SpatialIndex();
    /** Labels and heads of the finished routes. @type {SpatialIndex<Patch>} */
    this.marks = new SpatialIndex();
    /** Ends of the finished routes by node. @type {Map<string, Point[]>} */
    this.ends = new Map();
    /** Finished edges from a node to itself. @type {Map<GraphNode, GraphEdge[]>} */
    this.loops = new Map();
    /** Edges from a node to itself, also open ones. @type {Map<string, number> | null} */
    this.counts = null;
    /** Nodes with earlier loops at the right, or for LR at the bottom. @type {Set<GraphNode>} */
    this.after = new Set();
    for (const n of model.nodes.values()) {
      if (n.removed) continue;
      (n.container ? this.groups : this.leaves).add(boxOf(n), n);
    }
  }

  /**
   * Later routes keep apart from this one.
   * @param {GraphEdge} edge
   */
  add(edge) {
    const pts = edge.points;
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      this.lines.add(spanBox(a, b), { a, b, edge });
    }
    for (const [id, p] of /** @type {const} */ ([
      [edge.from, pts[0]],
      [edge.to, pts[pts.length - 1]],
    ])) {
      const list = this.ends.get(id);
      if (list) list.push(p);
      else this.ends.set(id, [p]);
    }
    const node = edge.from === edge.to && this.model.nodes.get(edge.from);
    if (node) {
      const loops = this.loops.get(node);
      if (loops) loops.push(edge);
      else this.loops.set(node, [edge]);
    }
    const l = edge.labelBox;
    if (l) this.mark({ x: l.x, y: l.y, w: l.width, h: l.height });
    for (const [head, tip, next] of /** @type {const} */ ([
      [edge.startHead, pts[0], pts[1]],
      [edge.endHead, pts[pts.length - 1], pts[pts.length - 2]],
    ])) {
      if (!head || (tip[0] !== next[0] && tip[1] !== next[1])) continue;
      const axis = tip[0] === next[0] ? 1 : 0;
      const dir = Math.sign(next[axis] - tip[axis]);
      const end = [...tip];
      end[axis] += dir * HEAD_ROOM;
      this.mark(inflate(spanBox(tip, /** @type {Point} */ (end)), 5));
    }
  }

  /** @param {Box} b */
  mark(b) {
    this.marks.add(b, { lo: [b.x, b.y], hi: [b.x + b.w, b.y + b.h] });
  }

  /**
   * Whether a route runs through a node, or through a group that holds neither
   * end. Nodes in `changed` came near an existing route, so they need more
   * distance than the others had when the route was made.
   * @param {GraphEdge} edge
   * @param {Point[]} pts
   * @param {Set<GraphNode>} changed
   */
  blocked(edge, pts, changed) {
    const from = this.model.nodes.get(edge.from);
    const to = this.model.nodes.get(edge.to);
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      const area = inflate(spanBox(a, b), HARD);
      const nodes = this.leaves.query(area);
      this.work.spend(1 + nodes.length);
      for (const n of nodes) {
        if (n === from || n === to) continue;
        if (segmentInBox(a, b, inflate(boxOf(n), changed.has(n) ? 6 : -1.5)) > 0.5) return true;
      }
      if (!changed.size) continue;
      for (const g of this.groups.query(area)) {
        if (!changed.has(g) || g === from || g === to) continue;
        if (encloses(g, from) || encloses(g, to)) {
          const tab = tabOf(g);
          if (tab && segmentInBox(a, b, tab) > 0.5) return true;
        } else if (segmentInBox(a, b, inflate(boxOf(g), 2)) > 0.5) return true;
      }
    }
    return false;
  }

  /**
   * Whether a route lies on top of another one for a visible length.
   * @param {Point[]} pts
   * @param {(edge: GraphEdge) => boolean} [isWanted] Whether it may lie on the route of this edge.
   */
  overlaps(pts, isWanted) {
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      const axis = a[0] === b[0] ? 0 : 1;
      const m = 1 - axis;
      for (const s of this.lines.query(inflate(spanBox(a, b), 5))) {
        if (s.a[axis] !== s.b[axis]) continue;
        const shared =
          Math.min(Math.max(a[m], b[m]), Math.max(s.a[m], s.b[m])) -
          Math.max(Math.min(a[m], b[m]), Math.min(s.a[m], s.b[m]));
        if (shared > 8 && !isWanted?.(s.edge)) return true;
      }
    }
    return false;
  }

  /**
   * Start with a list of routes that share the work that is left.
   * @param {number} length Length of all of them.
   */
  begin(length) {
    this.effort = EFFORTS[0];
    this.progress = { limit: this.work.left, ahead: length, done: 0 };
  }

  /**
   * Choose how carefully the next route is searched: as well as possible, until
   * what the routes so far needed for their length shows that the work that is
   * left is not enough for the others.
   * @param {number} ahead Length of the routes that are still missing.
   */
  plan(ahead) {
    const { progress: p } = this;
    const { left } = this.work;
    p.done += (p.ahead - ahead) * this.effort.cost;
    p.ahead = ahead;
    if (left >= p.limit * MEASURED) return;
    const need = ((p.limit - left) / p.done) * ahead;
    if (need <= left * TOLERANCE) this.effort = EFFORTS[0];
    else this.effort = EFFORTS.find((e) => need * e.cost <= left) ?? EFFORTS[EFFORTS.length - 1];
  }

  /**
   * How many finished routes a route crosses.
   * @param {Point[]} pts
   */
  crossings(pts) {
    let count = 0;
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      const axis = a[0] === b[0] ? 0 : 1;
      for (const s of this.lines.query(spanBox(a, b))) if (s.a[axis] !== s.b[axis]) count++;
    }
    return count;
  }

  /**
   * Find a route.
   * @param {GraphEdge} edge
   * @returns {Point[] | null} null when nodes enclose one of the ends.
   */
  route(edge) {
    const from = /** @type {GraphNode} */ (this.model.nodes.get(edge.from));
    const to = /** @type {GraphNode} */ (this.model.nodes.get(edge.to));
    if (from === to) return this.loop(edge, from);
    const starts = this.ports(edge, from, to, "from");
    const goals = this.ports(edge, to, from, "to");
    const search = (
      /** @type {number} */ margin,
      hard = HARD,
      enterGroups = false,
      below = Infinity,
    ) => this.search(from, to, starts, goals, { margin, hard, enterGroups, below });
    const gap = gapsBetween(boxOf(from), boxOf(to)).reduce((sum, g) => sum + Math.max(0, g), 0);
    for (const margin of MARGINS) {
      const near = search(margin);
      if (!near) continue;
      // A way that leaves the window and comes back is longer by twice the margin.
      const wide = Math.min((near.cost - gap) / 2, this.effort.window);
      const best = wide > margin ? search(wide, HARD, false, near.cost) : null;
      return normalizeRoute((best ?? near).pts);
    }
    // Closer to nodes, and through groups that hold neither end.
    const last = search(Infinity, 3, true);
    return last && normalizeRoute(last.pts);
  }

  /**
   * Possible ends of an edge at `node`.
   * @param {GraphEdge} edge
   * @param {GraphNode} node
   * @param {GraphNode} other
   * @param {"from" | "to"} end
   * @returns {Port[]}
   */
  ports(edge, node, other, end) {
    const kind = node.data.ports;
    const [IN, OUT, A, B] = /** @type {Side[]} */ (
      this.lr ? ["W", "E", "S", "N"] : ["N", "S", "E", "W"]
    );
    // Reversed edges point against the flow, so they leave where others arrive.
    const leaves = (end === "from") !== (!kind && !!edge.data.reversed);
    /** @type {[Side, number][]} */
    let sides;
    if (kind === "bar") sides = [[leaves ? OUT : IN, 0]];
    else if (kind === "decision")
      sides = leaves
        ? [
            [OUT, 0],
            [A, 5],
            [B, 5],
          ]
        : [[IN, 0]];
    else {
      sides = [
        [leaves ? OUT : IN, 0],
        [A, SIDEWAYS],
        [B, SIDEWAYS],
        [leaves ? IN : OUT, 2 * SIDEWAYS],
      ];
    }
    // Inside its own group an edge meets the border from within.
    const outward = node.container && encloses(node, other) ? -1 : 1;

    const icon = node.data.geo?.placement === "below" ? node.data.geo.icon : null;
    const target = [other.x + other.width / 2, other.y + other.height / 2];
    /** @type {Port[]} */
    const out = [];
    for (const [side, sideCost] of sides) {
      const axis = side === "N" || side === "S" ? 0 : 1;
      const first = side === "N" || side === "W";
      const m = 1 - axis;
      let edgeAt = m === 0 ? node.x : node.y;
      let clear = 0;
      if (icon && axis === 1) {
        clear = (node.width - icon[0]) / 2;
        edgeAt += first ? clear : node.width - clear;
      } else if (!first) edgeAt += m === 0 ? node.width : node.height;
      let [lo, hi] = endRange(node, axis, side === "E");
      const centre = (lo + hi) / 2;
      if (kind === "decision" || node.shape === "port") lo = hi = centre;
      const taken = (this.ends.get(node.id) ?? [])
        .filter((p) => Math.abs(p[m] - edgeAt) < 2)
        .map((p) => p[axis]);
      const wanted = new Set([centre, Math.min(hi, Math.max(lo, target[axis]))]);
      const seen = new Set();
      for (const want of wanted) {
        const free = freeSlot(want, lo, hi, taken, Math.sign(target[axis] - want) || 1);
        const c = free ?? want;
        if (seen.has(c)) continue;
        seen.add(c);
        /** @type {Point} */
        const at = axis === 0 ? [c, edgeAt] : [edgeAt, c];
        out.push({
          axis,
          dir: (first ? -1 : 1) * outward,
          at,
          clear: outward < 0 ? 0 : clear,
          cost: sideCost + offCentre(c, lo, hi) + (free === null ? CROWDED : 0),
        });
      }
    }
    return out;
  }

  /**
   * What lies between and around the two ends.
   * @param {GraphNode} from
   * @param {GraphNode} to
   * @param {Attempt} attempt
   */
  surroundings(from, to, attempt) {
    const area = unionBox(boxOf(from), boxOf(to));
    const window = Number.isFinite(attempt.margin)
      ? inflate(area, attempt.margin)
      : { x: -1e9, y: -1e9, w: 2e9, h: 2e9 };
    /** @type {Wall[]} */
    const walls = [];
    /** @param {Box} b @param {number} by @param {boolean} [own] */
    const wall = (b, by, own = false) =>
      walls.push({ lo: [b.x - by, b.y - by], hi: [b.x + b.w + by, b.y + b.h + by], own });
    /** @type {Rail[]} */
    const rails = [];
    /** @type {Patch[]} */
    const patches = [];

    /** Groups that a route may not enter. @type {Set<GraphNode>} */
    const closed = new Set();
    for (const g of this.groups.query(window)) {
      if (g === from || g === to) {
        if (encloses(g, g === from ? to : from)) this.title(g, attempt.hard, walls, patches);
        else {
          closed.add(g);
          wall(boxOf(g), attempt.hard, true);
        }
        continue;
      }
      if (attempt.enterGroups || encloses(g, from) || encloses(g, to)) {
        this.title(g, attempt.hard, walls, patches);
        rails.push(...outline(g, encloses(g, from) && encloses(g, to) ? LEAVING : 0));
      } else {
        closed.add(g);
        // An exact group can lie outside of the one that it belongs to.
        if (!inClosed(g, closed)) wall(boxOf(g), attempt.hard);
      }
    }
    for (const n of this.leaves.query(window)) {
      if (inClosed(n, closed)) continue;
      wall(boxOf(n), attempt.hard, n === from || n === to);
    }
    for (const { a, b } of this.lines.query(window)) {
      const axis = a[0] === b[0] ? 0 : 1;
      if (a[axis] !== b[axis]) continue;
      const m = 1 - axis;
      const [lo, hi] = a[m] < b[m] ? [a[m], b[m]] : [b[m], a[m]];
      rails.push({ axis, c: a[axis], lo, hi, along: COVERED, reach: TRACK - 3, cross: CROSSING });
    }
    patches.push(...this.marks.query(window));
    this.work.spend(walls.length + rails.length + patches.length);
    const tracks = [0, 1].map((axis) =>
      rails.filter((r) => r.axis === axis).sort((a, b) => a.c - b.c),
    );
    return { window, walls, tracks, patches };
  }

  /**
   * Keep routes off the title of a group they run through.
   * @param {GraphNode} group
   * @param {number} hard
   * @param {Wall[]} walls
   * @param {Patch[]} patches
   */
  title(group, hard, walls, patches) {
    const tab = tabOf(group);
    if (tab) {
      walls.push({
        lo: [tab.x, tab.y - hard],
        hi: [tab.x + tab.w + hard, tab.y + tab.h],
        own: false,
      });
      return;
    }
    const t = group.data.titleBox;
    if (t)
      patches.push({
        lo: [group.x + t.dx - 4, group.y + t.dy - 4],
        hi: [group.x + t.dx + t.w + 4, group.y + t.dy + t.h + 4],
      });
  }

  /**
   * The cheapest route in a window.
   * @param {GraphNode} from
   * @param {GraphNode} to
   * @param {Port[]} starts
   * @param {Port[]} goals
   * @param {Attempt} attempt
   * @returns {{ pts: Point[], cost: number } | null}
   */
  search(from, to, starts, goals, attempt) {
    const scene = this.surroundings(from, to, attempt);
    const direct = this.straight(from, to, starts, goals, scene, attempt.hard);

    /** Grid positions by axis. */
    const grid = [0, 1].map((axis) => {
      /** @type {number[]} */
      const pinned = [];
      for (const p of [...starts, ...goals]) {
        if (p.axis === axis) pinned.push(p.at[axis]);
        else pinned.push(p.at[axis] + p.dir * Math.max(HEAD_ROOM, p.clear + attempt.hard));
      }
      const lo = axis === 0 ? scene.window.x : scene.window.y;
      const hi = lo + (axis === 0 ? scene.window.w : scene.window.h);
      /** @type {number[]} */
      const lines = [];
      for (const w of scene.walls)
        for (const d of [attempt.hard, 16]) lines.push(w.lo[axis] - d, w.hi[axis] + d);
      for (const r of scene.tracks[axis]) lines.push(r.c - TRACK - 0.5, r.c + TRACK + 0.5);
      return gridLines(
        pinned,
        lines.filter((v) => v >= lo && v <= hi),
        this.effort.lines,
      );
    });
    const [xs, ys] = grid;
    const nx = xs.length;
    const ny = ys.length;
    const states = nx * ny * 2;
    this.work.spend(states >> 4);

    /** Cost of the steps along each grid line, by axis of the constant coordinate. */
    const steps = [new Array(nx), new Array(ny)];
    /** @param {number} axis @param {number} i @returns {Float64Array} */
    const stepsOf = (axis, i) => {
      let s = steps[axis][i];
      if (!s) {
        s = steps[axis][i] = this.costs(scene, axis, grid[axis][i], grid[1 - axis], false);
      }
      return s;
    };

    const cost = new Float64Array(states).fill(Infinity);
    const back = new Int32Array(states).fill(-1);
    const heap = new Heap();
    const { greed } = this.effort;
    /** Lower bound of the remaining way, by grid position. With `greed` it can be more. */
    const restX = xs.map((x) => greed * Math.max(0, to.x - x, x - to.x - to.width));
    const restY = ys.map((y) => greed * Math.max(0, to.y - y, y - to.y - to.height));

    /**
     * Grid points on the first straight segment of a port, with their cost.
     * @param {Port} p
     * @param {(cell: number, axis: number, cost: number) => void} visit
     */
    const leave = (p, visit) => {
      const m = 1 - p.axis;
      const line = indexOf(grid[p.axis], p.at[p.axis]);
      const base = p.at[m];
      const first = p.clear + attempt.hard;
      let k = indexOf(grid[m], base + p.dir * first);
      if (p.dir > 0) while (k < grid[m].length && grid[m][k] < base + first - 0.01) k++;
      else {
        k = Math.min(k, grid[m].length - 1);
        while (k >= 0 && grid[m][k] > base - first + 0.01) k--;
      }
      for (; k >= 0 && k < grid[m].length; k += p.dir) {
        const at = grid[m][k];
        const d = Math.abs(at - base);
        if (d > HEAD_ROOM + p.clear + 0.01 && d > first + 0.01) break;
        const [way] = this.costs(
          scene,
          p.axis,
          p.at[p.axis],
          p.dir > 0 ? [base, at] : [at, base],
          true,
        );
        if (way === Infinity) break;
        const cell = p.axis === 0 ? k * nx + line : line * nx + k;
        visit(cell, p.axis, way + p.cost + (d < HEAD_ROOM - 0.5 ? SHORT_END : 0));
      }
    };

    /** @type {Map<number, { axis: number, cost: number, port: Port }[]>} */
    const ends = new Map();
    const isEnd = new Uint8Array(nx * ny);
    for (const port of goals)
      leave(port, (cell, axis, c) => {
        const list = ends.get(cell);
        if (list) list.push({ axis, cost: c, port });
        else ends.set(cell, [{ axis, cost: c, port }]);
        isEnd[cell] = 1;
      });
    /** @type {Map<number, Port>} */
    const origins = new Map();
    const isOrigin = new Uint8Array(states);
    for (const port of starts)
      leave(port, (cell, axis, c) => {
        const s = cell * 2 + axis;
        if (c >= cost[s]) return;
        cost[s] = c;
        origins.set(s, port);
        isOrigin[s] = 1;
        heap.push(c + (restX[cell % nx] + restY[Math.floor(cell / nx)]), s);
      });

    const known = direct && direct.cost < (attempt.below ?? Infinity) ? direct : null;
    let best = known ? known.cost : (attempt.below ?? Infinity);
    let bestState = -1;
    /** @type {Port | null} */
    let bestPort = null;
    let visited = 0;
    while (heap.size) {
      const key = heap.keys[0];
      const s = heap.pop();
      if (key >= best) break;
      const g = cost[s];
      const axis = s & 1;
      const cell = s >> 1;
      const ix = cell % nx;
      const iy = (cell - ix) / nx;
      if (g + (restX[ix] + restY[iy]) < key - 1e-6) continue; // A cheaper way was found meanwhile.
      visited++;
      if (isEnd[cell])
        for (const e of ends.get(cell) ?? []) {
          const total = g + e.cost + (e.axis === axis ? 0 : BEND);
          if (total < best) {
            best = total;
            bestState = s;
            bestPort = e.port;
          }
        }
      for (let next = 0; next < 2; next++) {
        const turn = next === axis ? 0 : BEND;
        // Moving along the line with constant x (axis 0) changes iy.
        const at = next === 0 ? iy : ix;
        const last = next === 0 ? ny : nx;
        const along = stepsOf(next, next === 0 ? ix : iy);
        for (let to2 = at + 1; to2 >= at - 1; to2 -= 2) {
          if (to2 < 0 || to2 >= last) continue;
          const c = g + turn + along[to2 > at ? at : to2];
          const n = (next === 0 ? to2 * nx + ix : iy * nx + to2) * 2 + next;
          if (c >= cost[n] - 1e-9 || c >= best) continue;
          cost[n] = c;
          back[n] = s;
          if (isOrigin[n]) {
            isOrigin[n] = 0;
            origins.delete(n);
          }
          heap.push(c + (next === 0 ? restX[ix] + restY[to2] : restX[to2] + restY[iy]), n);
        }
      }
    }
    this.work.spend(visited);
    if (!bestPort) return known;
    /** @type {Point[]} */
    const pts = [bestPort.at];
    let s = bestState;
    for (;;) {
      const cell = s >> 1;
      pts.push([xs[cell % nx], ys[Math.floor(cell / nx)]]);
      if (origins.has(s)) break;
      s = back[s];
    }
    pts.push(/** @type {Port} */ (origins.get(s)).at);
    return { pts: collinear(pts.reverse()), cost: best };
  }

  /**
   * A single straight line, when the two nodes face each other.
   * @param {GraphNode} from
   * @param {GraphNode} to
   * @param {Port[]} starts
   * @param {Port[]} goals
   * @param {ReturnType<Router["surroundings"]>} scene
   * @param {number} hard
   * @returns {{ pts: Point[], cost: number } | null}
   */
  straight(from, to, starts, goals, scene, hard) {
    /** @type {{ pts: Point[], cost: number } | null} */
    let best = null;
    const tried = new Set();
    for (const p of starts) {
      for (const q of goals) {
        const m = 1 - p.axis;
        const gap = (q.at[m] - p.at[m]) * p.dir;
        if (p.axis !== q.axis || p.dir === q.dir || gap < p.clear + q.clear + hard) continue;
        const key = `${p.axis}${p.dir}`;
        if (tried.has(key)) continue;
        tried.add(key);
        const a = slots(from, p);
        const b = slots(to, q);
        const lo = Math.max(a[0], b[0]);
        const hi = Math.min(a[1], b[1]);
        if (lo > hi) continue;
        const [ca, cb] = [(a[0] + a[1]) / 2, (b[0] + b[1]) / 2];
        const taken = [
          ...(this.ends.get(from.id) ?? []).filter((e) => Math.abs(e[m] - p.at[m]) < 2),
          ...(this.ends.get(to.id) ?? []).filter((e) => Math.abs(e[m] - q.at[m]) < 2),
        ].map((e) => e[p.axis]);
        const span = gap > 0 && p.dir > 0 ? [p.at[m], q.at[m]] : [q.at[m], p.at[m]];
        for (const want of [ca, cb]) {
          const c = freeSlot(
            Math.min(hi, Math.max(lo, want)),
            lo,
            hi,
            taken,
            Math.sign(cb - ca) || 1,
          );
          if (c === null) continue;
          const [way] = this.costs(scene, p.axis, c, span, true);
          if (way === Infinity) continue;
          const cost =
            way +
            sideCost(p, starts) +
            sideCost(q, goals) +
            offCentre(c, a[0], a[1]) +
            offCentre(c, b[0], b[1]) +
            (gap < HEAD_ROOM ? SHORT_END : 0);
          if (best && cost >= best.cost) continue;
          /** @type {Point} */
          const s = p.axis === 0 ? [c, p.at[1]] : [p.at[0], c];
          /** @type {Point} */
          const e = p.axis === 0 ? [c, q.at[1]] : [q.at[0], c];
          best = { pts: [s, e], cost };
        }
      }
    }
    return best;
  }

  /**
   * Cost of the steps between neighbouring `stops` on one line.
   * @param {ReturnType<Router["surroundings"]>} scene
   * @param {number} axis Axis of the constant coordinate.
   * @param {number} c The constant coordinate.
   * @param {number[]} stops Ascending positions along the line.
   * @param {boolean} ends Whether the line starts or ends at a node, so that the walls of both ends do not count.
   * @returns {Float64Array}
   */
  costs(scene, axis, c, stops, ends) {
    const m = 1 - axis;
    const n = stops.length - 1;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = stops[i + 1] - stops[i];
    /** Add a cost per unit for the overlap with lo…hi. @param {number} lo @param {number} hi @param {number} weight */
    const along = (lo, hi, weight) => {
      if (hi <= stops[0] || lo >= stops[n]) return;
      for (let i = Math.max(0, indexOf(stops, lo) - 1); i < n && stops[i] < hi; i++) {
        const shared = Math.min(hi, stops[i + 1]) - Math.max(lo, stops[i]);
        if (shared > 0.01) out[i] += shared * weight;
      }
    };
    for (const w of scene.walls) {
      if (c <= w.lo[axis] - 8 || c >= w.hi[axis] + 8) continue;
      if (ends && w.own) continue;
      const inside = c > w.lo[axis] + 0.01 && c < w.hi[axis] - 0.01;
      along(w.lo[m], w.hi[m], inside ? Infinity : 0.3);
    }
    const beside = scene.tracks[axis];
    const first = firstRail(beside, c - TRACK);
    let i = first;
    for (; i < beside.length && beside[i].c < c + TRACK; i++) {
      const r = beside[i];
      if (Math.abs(r.c - c) < r.reach) along(r.lo, r.hi, r.along);
    }
    const across = scene.tracks[m];
    const start = firstRail(across, stops[0]);
    let k = start;
    let at = 0;
    for (; k < across.length && across[k].c <= stops[n]; k++) {
      const r = across[k];
      if (!r.cross || c <= r.lo || c >= r.hi || r.c <= stops[0]) continue;
      while (stops[at] < r.c - 1e-6) at++;
      out[Math.max(0, at - 1)] += r.cross;
    }
    this.work.spend((scene.walls.length + scene.patches.length + i - first + k - start + n) >> 4);
    for (const p of scene.patches)
      if (c > p.lo[axis] && c < p.hi[axis]) along(p.lo[m], p.hi[m], COVERED);
    return out;
  }

  /**
   * An edge from a node to itself, on the first side with room, or with the most
   * room. It lies around the loops that this side already has, as ELK leads them.
   * @param {GraphEdge} edge
   * @param {GraphNode} node
   * @param {(node: GraphNode) => boolean} [canMove] Which nodes and groups can make way for the loop.
   * @returns {Point[]}
   */
  loop(edge, node, canMove = () => false) {
    const others = this.loops.get(node) ?? [];
    this.counts ??= new Map([...loopsOf(this.model)].map(([id, list]) => [id, list.length]));
    const count = this.counts.get(node.id) ?? 1;
    this.work.spend(others.length);
    /** @type {Point[][]} */
    const options = [];
    const crowded = new Set();
    for (const axis of this.lr ? [0, 1] : [1, 0]) {
      const m = 1 - axis;
      const border = m === 0 ? [node.x, node.x + node.width] : [node.y, node.y + node.height];
      for (const isAfter of [false, true]) {
        const dir = isAfter ? 1 : -1;
        const [lo, hi] = loopRange(node, axis, isAfter, count);
        const middle = (lo + hi) / 2;
        const inside = others.filter((e) => dir * (e.points[1][m] - border[Number(isAfter)]) > 0);
        let reach = LOOP_REACH;
        let taken = 0;
        for (const { points, labelBox: l } of inside) {
          const far = [points[1][m]];
          if (l) far.push(...(m === 0 ? [l.x, l.x + l.width] : [l.y, l.y + l.height]));
          for (const v of far)
            reach = Math.max(reach, dir * (v - border[Number(isAfter)]) + LOOP_GAP);
          for (const p of points) taken = Math.max(taken, Math.abs(p[axis] - middle));
        }
        const halves = loopHalves(Math.max(count, inside.length + 1), hi - lo);
        const half = halves.find((h) => !inside.length || h > taken + 8);
        // A side without room for one more end is the last choice.
        const pts = loopRoute(
          axis,
          loopSide(node, axis, isAfter),
          border[Number(isAfter)] + dir * reach,
          middle,
          half ?? halves[halves.length - 1],
        );
        if (half === undefined) crowded.add(pts);
        options.push(pts);
      }
    }
    // The first two options are the left and right, or for LR the top and bottom.
    if (this.after.has(node)) options.unshift(...options.splice(1, 1));
    const text = edge.label ? edge.data.labelLayout : null;
    /**
     * Length inside other nodes, inside groups that do not hold the node, whether it lies on
     * other lines, whether nodes have to move, and crossings with the loop or its label.
     * @param {Point[]} pts
     */
    const faults = (pts) => {
      let [nodes, groups, moved] = [0, 0, 0];
      let crossings = this.crossings(pts);
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const near = [...this.leaves.query(spanBox(a, b)), ...this.groups.query(spanBox(a, b))];
        this.work.spend(1 + near.length);
        for (const n of near) {
          if (n === node || encloses(n, node) || encloses(node, n)) continue;
          const length = Math.max(0, segmentInBox(a, b, inflate(boxOf(n), -1.5)) - 0.5);
          if (canMove(n)) moved ||= Number(length > 0);
          else if (n.container) groups += length;
          else nodes += length;
        }
      }
      if (text) {
        const { x, y, w, h } = loopLabel(pts, text.width, text.height);
        for (const n of this.leaves.query({ x, y, w, h }))
          if (n !== node && canMove(n)) moved = 1;
          else if (n !== node) nodes += 1;
        crossings += this.lines.query({ x, y, w, h }).length;
      }
      const isOnLine = crowded.has(pts) || this.overlaps(pts);
      return [nodes, groups, Number(isOnLine), moved, crossings];
    };
    let best = options[0];
    let least = faults(best);
    for (const pts of options.slice(1)) {
      const next = faults(pts);
      const i = next.findIndex((v, k) => v !== least[k]);
      if (i >= 0 && next[i] < least[i]) [best, least] = [pts, next];
    }
    return best;
  }
}

/**
 * Where an end may sit on a side of a node.
 * @param {GraphNode} node
 * @param {number} axis
 * @param {boolean} isRight
 * @returns {[number, number]}
 */
function endRange(node, axis, isRight) {
  if (!ROUNDED.has(node.shape)) return slideRange(node, axis, isRight);
  const [at, size] = axis === 0 ? [node.x, node.width] : [node.y, node.height];
  return [at + size * 0.2, at + size * 0.8];
}

/** The tab of a package or folder. @param {GraphNode} group @returns {Box | null} */
function tabOf(group) {
  if (group.shape !== "package" && group.shape !== "folder") return null;
  return { x: group.x, y: group.y, w: tabWidth(group), h: group.data.geo.headerHeight };
}

/** Whether a group that routes do not enter covers a node. Exact nodes can lie outside of their group. @param {GraphNode} node @param {Set<GraphNode>} closed */
function inClosed(node, closed) {
  for (let p = node.parent; p; p = p.parent)
    if (closed.has(p) && covers(boxOf(p), boxOf(node))) return true;
  return false;
}

/** @param {Box} a @param {Box} b */
const covers = (a, b) =>
  a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;

/** Lines should not run on the border of a group. @param {GraphNode} g @param {number} cross @returns {Rail[]} */
function outline(g, cross) {
  const along = 1.5;
  const reach = 7;

  const [x2, y2] = [g.x + g.width, g.y + g.height];
  return [
    { axis: 0, c: g.x, lo: g.y, hi: y2, along, reach, cross },
    { axis: 0, c: x2, lo: g.y, hi: y2, along, reach, cross },
    { axis: 1, c: g.y, lo: g.x, hi: x2, along, reach, cross },
    { axis: 1, c: y2, lo: g.x, hi: x2, along, reach, cross },
  ];
}

/** Cost of an end at `c` on a side from `lo` to `hi`. @param {number} c @param {number} lo @param {number} hi */
function offCentre(c, lo, hi) {
  return hi > lo ? CORNER * ((2 * c - lo - hi) / (hi - lo)) ** 2 : 0;
}

/** Smallest cost among the ports on the side of `p`. @param {Port} p @param {Port[]} ports */
function sideCost(p, ports) {
  let cost = Infinity;
  for (const q of ports) if (q.axis === p.axis && q.dir === p.dir) cost = Math.min(cost, q.cost);
  return cost >= CROWDED ? cost - CROWDED : cost;
}

/**
 * Range along the side of `p` where a straight line can start.
 * @param {GraphNode} node
 * @param {Port} p
 * @returns {[number, number]}
 */
function slots(node, p) {
  if (node.data.ports === "decision" || node.shape === "port") return [p.at[p.axis], p.at[p.axis]];
  return endRange(node, p.axis, p.at[0] > node.x + node.width / 2);
}

/**
 * The position nearest to `want` that keeps its distance from other ends.
 * @param {number} want
 * @param {number} lo
 * @param {number} hi
 * @param {number[]} taken
 * @param {number} dir Side to try first.
 * @returns {number | null}
 */
function freeSlot(want, lo, hi, taken, dir) {
  const free = (/** @type {number} */ c) => taken.every((t) => Math.abs(t - c) >= TRACK - 1);
  if (free(want)) return want;
  for (let d = TRACK / 2; d <= hi - lo; d += TRACK / 2) {
    for (const c of [want + dir * d, want - dir * d]) if (c >= lo && c <= hi && free(c)) return c;
  }
  return null;
}

/** @param {Point} a @param {Point} b @returns {Box} */
export function spanBox(a, b) {
  return {
    x: Math.min(a[0], b[0]),
    y: Math.min(a[1], b[1]),
    w: Math.abs(a[0] - b[0]),
    h: Math.abs(a[1] - b[1]),
  };
}

/** @param {Box} a @param {Box} b @returns {Box} */
export function unionBox(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

/** First rail that is not before `v`. @param {Rail[]} rails Ascending. @param {number} v */
function firstRail(rails, v) {
  let lo = 0;
  let hi = rails.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rails[mid].c < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose value is not smaller than `v`. @param {number[]} list @param {number} v */
function indexOf(list, v) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < v - 1e-6) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Sorted grid lines. All pinned lines stay, others keep a distance that grows
 * until the grid is small enough.
 * @param {number[]} pinned
 * @param {number[]} lines
 * @param {number} most Lines that are few enough.
 * @returns {number[]}
 */
function gridLines(pinned, lines, most) {
  const fixed = [...pinned]
    .sort((a, b) => a - b)
    .filter((v, i, all) => !i || v - all[i - 1] > 1e-6);
  const free = lines.sort((a, b) => a - b);
  for (let gap = 3; ; gap *= 2) {
    /** @type {number[]} */
    const out = [];
    let f = 0;
    for (const v of free) {
      while (f < fixed.length && fixed[f] <= v) out.push(fixed[f++]);
      if (out.length && v - out[out.length - 1] < gap) continue;
      if (f < fixed.length && fixed[f] - v < gap) continue;
      out.push(v);
    }
    while (f < fixed.length) out.push(fixed[f++]);
    if (out.length <= most || gap > 200) return out;
  }
}

/** Drop points on a straight line. @param {Point[]} pts @returns {Point[]} */
function collinear(pts) {
  return pts.filter(
    (p, i) =>
      i === 0 ||
      i === pts.length - 1 ||
      !(
        (pts[i - 1][0] === p[0] && p[0] === pts[i + 1][0]) ||
        (pts[i - 1][1] === p[1] && p[1] === pts[i + 1][1])
      ),
  );
}

/** Binary heap that returns equal keys in the order they were added. */
class Heap {
  constructor() {
    this.size = 0;
    this.n = 0;
    this.keys = new Float64Array(1024);
    this.order = new Int32Array(1024);
    this.values = new Int32Array(1024);
  }

  /** @param {number} key @param {number} value */
  push(key, value) {
    if (this.size === this.keys.length) this.grow();
    const { keys, order, values } = this;
    let i = this.size++;
    // Added last, so it stays behind equal keys.
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (key >= keys[p]) break;
      keys[i] = keys[p];
      order[i] = order[p];
      values[i] = values[p];
      i = p;
    }
    keys[i] = key;
    order[i] = this.n++;
    values[i] = value;
  }

  /** Remove the first one, whose key is `keys[0]`. @returns {number} Its value. */
  pop() {
    const { keys, order, values } = this;
    const top = values[0];
    const n = --this.size;
    const [key, number, value] = [keys[n], order[n], values[n]];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (
        c + 1 < n &&
        (keys[c + 1] < keys[c] || (keys[c + 1] === keys[c] && order[c + 1] < order[c]))
      )
        c++;
      if (key < keys[c] || (key === keys[c] && number < order[c])) break;
      keys[i] = keys[c];
      order[i] = order[c];
      values[i] = values[c];
      i = c;
    }
    keys[i] = key;
    order[i] = number;
    values[i] = value;
    return top;
  }

  grow() {
    for (const name of /** @type {const} */ (["keys", "order", "values"])) {
      const old = this[name];
      const next =
        name === "keys" ? new Float64Array(old.length * 2) : new Int32Array(old.length * 2);
      next.set(old);
      /** @type {any} */ (this)[name] = next;
    }
  }
}
