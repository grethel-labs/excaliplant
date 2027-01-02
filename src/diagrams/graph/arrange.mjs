/**
 * Place new nodes and routes around nodes that keep their position.
 *
 * ELK lays out whole graphs and has no way to fix coordinates, so this module
 * works the other way round: what the caller holds stays, new parts go into free
 * space near what they are connected to, groups grow around their content, and
 * only what would overlap moves away. ELK still arranges each new part that has
 * several nodes.
 *
 * All decisions follow source order and fixed costs, never time, so the same
 * input gives the same result. Work is counted, and a diagram that needs too
 * much of it is given back to the regular layout.
 * @module diagrams/graph/arrange
 */

import { ARRANGE_LIMITS } from "../../core/limits.mjs";
import { isLoopBeside } from "../../model/layout_snapshot.mjs";
import { alongPolyline, nearEnd, segmentInBox } from "../../layout/labels.mjs";
import { SpatialIndex } from "../../layout/spatial.mjs";
import {
  GROUP_PADDING,
  HEAD_ROOM,
  groupMinimum,
  groupTop,
  hasTab,
  slideRange,
  titleCandidates,
} from "./route.mjs";
import { isLoop, loopLabel, loopsOf } from "./loops.mjs";
import { lanesTo, lookOf, nextPlace } from "./row_places.mjs";
import { Router, boxOf, encloses, gapsBetween, inflate, unionBox } from "./router.mjs";

/** @typedef {import("../../layout/labels.mjs").Box} Box */
/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {[number, number]} Point */

/**
 * Position that a node or group should have.
 * @typedef {object} HeldNode
 * @property {number} x
 * @property {number} y
 * @property {number} [width] Earlier size, also of an element that was a node and is a group now
 *   or the other way round. A group keeps at least this size, the size of a node comes from its text.
 * @property {number} [height]
 * @property {number} [title] Index of the title position of a group.
 * @property {number} [titleWidth] Space that the title of a group needed. A group
 *   only gets wider for a title that needs more than that.
 * @property {number} [titleHeight]
 * @property {boolean} [exact] Chosen by a person: never moves, may overlap other
 *   exact nodes, and does not stretch its group. An exact group keeps its upper
 *   left corner; the caller moves its content along.
 * @property {boolean} [moved] The caller put it somewhere else than where it was
 *   when the routes were made, so they have to be checked against it.
 * @property {{ x: number, y: number }} [node] A group that was a node before: where that was.
 * @property {boolean} [fresh] It was not drawn like this before, because a group was collapsed or expanded.
 * @property {{ x: number, y: number }} [from] Where it was then. Without it, everything makes way for what is exact.
 */

/**
 * Route that an edge should keep while its ends allow it.
 * @typedef {object} HeldRoute
 * @property {Point[]} points
 * @property {Box | null} label
 * @property {Box} from Box of the start node that the route belongs to.
 * @property {Box} to
 * @property {boolean} [direct] There was no way around the nodes, so it is a line between the middles of its ends.
 */

/**
 * @typedef {object} ArrangeInput
 * @property {Map<GraphNode, HeldNode>} nodes Every other node and group is free.
 * @property {Map<GraphEdge, HeldRoute>} routes Every other edge gets a new route.
 * @property {(nodes: Map<string, GraphNode>, edges: GraphEdge[]) => Promise<void>} layoutPart
 *   Regular layout of some nodes with the edges between them, at any position.
 * @property {number} nodeSpacing
 * @property {number} layerSpacing
 * @property {boolean} [rows] `false` places new nodes without looking for rows of similar ones.
 * @property {number} [maxWork]
 * @property {boolean} [isReduced] The held layout had more elements, so there can be more room now.
 */

/** Space beside a label along its line. */
const LABEL_GAP = 8;

/** New nodes that move as one. @typedef {{ roots: GraphNode[], nodes: Set<GraphNode>, box: Box }} Part */
/**
 * Connection of a part to a node that is already placed.
 * @typedef {object} Link
 * @property {GraphNode} inner
 * @property {GraphNode} outer
 * @property {boolean} after The part comes after the outer node in the flow.
 * @property {boolean} beside A note belongs next to its node.
 * @property {number} gap Distance of the two along the flow.
 * @property {[number, number]} room Space for a head and a label between the two, by axis.
 */
/**
 * Held edge between two siblings or their content.
 * @typedef {object} Bond
 * @property {GraphNode} inner
 * @property {GraphNode} outer
 * @property {[number, number]} least Distance of the two that leaves room for head and label, by axis.
 *   It is enough on one axis. An edge that had less room before does not ask for more.
 */

/** Distances at the left, top, right and bottom. @typedef {[number, number, number, number]} Space */

/** Planned way of nodes along one axis. @typedef {Map<GraphNode, number>} Moves */

/** Nearby siblings that offer positions to a new part. */
const NEAREST = 12;
const MAX_STOPS = 40;
/** What covering an existing route costs, in pixels of distance. */
const COVERED_ROUTE = 150;
const WRONG_WAY = 80;
/** Neighbours that are still this far apart need not move. Those that do get the regular distance. */
const CLOSE = 24;
/** Pushing a neighbour away, and per pixel and node that moves. */
const PUSH = 150;
const PUSH_DISTANCE = 3;
/** Each route needs some work beside that for its length, as if it was this much longer. */
const ROUTE_LENGTH = 600;
/** For lines that found no way before, when something else changed. */
const RETRY_WORK = 1_000_000;
/** Kept for the titles of groups when the routes use up everything else. */
const TITLE_WORK = 100_000;
/** @type {Space} */
const NO_SPACE = [0, 0, 0, 0];
/** Right, down, left, up. */
const SIDES = [0, 1, 2, 3];

/** The arrangement cannot be finished, or a new layout is clearly better. */
class GiveUp extends Error {}

class Work {
  /** @param {number} limit */
  constructor(limit) {
    this.left = limit;
  }

  /** @param {number} steps */
  spend(steps) {
    this.left -= steps;
    if (this.left < 0) throw new GiveUp("it needs too much work for a diagram of this size");
  }
}

/**
 * Give every node a position and every edge a route. Sizes of nodes and labels
 * must be known.
 * @param {GraphModel} model
 * @param {ArrangeInput} input
 * @returns {Promise<string | null>} Why it failed, or null. After a failure the geometry in the model is undefined.
 */
export async function arrangeGraph(model, input) {
  try {
    await new Arrangement(model, input).run();
    return null;
  } catch (err) {
    if (err instanceof GiveUp) return err.message;
    throw err;
  }
}

class Arrangement {
  /**
   * @param {GraphModel} model
   * @param {ArrangeInput} input
   */
  constructor(model, input) {
    this.model = model;
    this.input = input;
    this.held = input.nodes;
    this.gap = input.nodeSpacing;
    this.work = new Work(input.maxWork ?? ARRANGE_LIMITS.maxWork);
    this.lr = model.direction === "LR";
    this.nodes = [...model.nodes.values()].filter((n) => !n.removed);
    /** Position in the source. @type {Map<GraphNode | GraphEdge, number>} */
    this.order = new Map([...this.nodes, ...model.edges].map((x, i) => [x, i]));
    /** Held geometry with the size it had. @type {Map<GraphNode, Box>} */
    this.before = new Map();
    /** Groups that are held or enclose something held. @type {Set<GraphNode>} */
    this.open = new Set();
    /** @type {Set<GraphNode>} */
    this.placed = new Set();
    /** @type {Map<GraphNode | null, Part[]>} */
    this.parts = new Map();
    /** @type {Map<GraphNode, GraphEdge[]>} */
    this.edgesOf = new Map();
    /** @type {Map<GraphNode | null, SpatialIndex<GraphNode>>} */
    this.siblings = new Map();
    /** Held routes and labels. @type {SpatialIndex<GraphEdge>} */
    this.lines = new SpatialIndex();
    /** Held nodes. @type {SpatialIndex<GraphNode>} */
    this.leaves = new SpatialIndex();
    /** Held edges by the siblings that they connect. @type {Map<GraphNode, Map<GraphNode, Bond[]>>} */
    this.bonds = new Map();
    /** Held edges whose label is new or longer and has no room. @type {Set<GraphEdge>} */
    this.crowded = new Set();
    /** New nodes that continue the rows of others. @type {Map<GraphNode, GraphNode[]>} */
    this.peers = new Map();
    /** @type {Map<GraphNode, { type: string, links: string[] } | null>} */
    this.kinds = new Map();
    /** What loops need beside their node. @type {Map<GraphNode, Space>} */
    this.spaces = new Map();
    /** Held nodes with a new loop, which need more room than before. @type {Set<GraphNode>} */
    this.looped = new Set();
    this.hasNewLoops = false;
    /** Those with earlier loops at the right, or for LR at the bottom. @type {Set<GraphNode>} */
    this.after = new Set();
    this.exact = this.nodes.filter((n) => this.isExact(n));
    /** Box around everything the caller holds. */
    this.area = NO_BOX;
    /** How often groups had to be cleared of exact nodes. */
    this.attempts = 0;
  }

  async run() {
    this.takeHeld();
    this.reserveLoops();
    await this.collectParts();
    if (!this.isSettled()) {
      this.settle(null);
      this.clearExact();
    }
    // From here on the nodes count as they are.
    this.looped.clear();
    this.checkSize();
    this.routeEdges();
    this.setBounds();
  }

  /**
   * Remember the space of the loops of held nodes, so that neighbours and groups
   * leave room for them. All loops of a node with a new one get a new route,
   * because they lie around each other. It is laid here, before anything moves,
   * so that the room is where the loops are.
   */
  reserveLoops() {
    /** @type {{ node: GraphNode, loops: GraphEdge[] }[]} */
    const open = [];
    for (const [id, all] of loopsOf(this.model)) {
      const node = /** @type {GraphNode} */ (this.model.nodes.get(id));
      const loops = all.filter((e) => !e.hidden);
      if (!this.held.has(node) || !loops.length) continue;
      const kept = loops.filter((e) => this.input.routes.has(e) && !this.crowded.has(e));
      this.reserveRoutes(kept);
      if (kept.length === loops.length) continue;
      for (const e of loops) this.input.routes.delete(e);
      if (this.isExact(node)) continue;
      const [left, top, right, bottom] = this.spaces.get(node) ?? NO_SPACE;
      if (this.lr ? bottom > top : right > left) this.after.add(node);
      open.push({ node, loops });
    }
    if (!open.length) return;
    this.hasNewLoops = true;
    const router = new Router(this.model, this.work);
    router.after = this.after;
    this.work.spend(this.input.routes.size);
    for (const [edge, { points, label: l }] of this.input.routes) {
      const labelBox = l && { x: l.x, y: l.y, width: l.w, height: l.h };
      router.add({ ...edge, points, labelBox });
    }
    for (const { node, loops } of open) {
      const box = boxOf(node);
      for (const edge of loops) {
        const points = router.loop(edge, node, (n) => !this.isExact(n));
        const size = labelSize(edge);
        const l = size && loopLabel(points, size[0], size[1]);
        const labelBox = l && { x: l.x, y: l.y, width: l.w, height: l.h };
        router.add({ ...edge, points, labelBox });
        this.input.routes.set(edge, { points, label: l, from: box, to: box });
        this.crowded.delete(edge);
      }
      this.spaces.delete(node);
      this.reserveRoutes(loops);
      this.looped.add(node);
    }
  }

  /**
   * Remember how far loops with a route go away from their node.
   * @param {GraphEdge[]} edges
   */
  reserveRoutes(edges) {
    for (const e of edges) {
      const route = this.input.routes.get(e);
      const node = this.model.nodes.get(e.from);
      if (!route || !node || e.from !== e.to || this.isExact(node)) continue;
      const { from: b, points, label: l } = route;
      const old = this.spaces.get(node) ?? NO_SPACE;
      const xs = points.map((p) => p[0]).concat(l ? [l.x, l.x + l.w] : []);
      const ys = points.map((p) => p[1]).concat(l ? [l.y, l.y + l.h] : []);
      this.spaces.set(node, [
        Math.max(old[0], b.x - Math.min(...xs)),
        Math.max(old[1], b.y - Math.min(...ys)),
        Math.max(old[2], Math.max(...xs) - b.x - b.w),
        Math.max(old[3], Math.max(...ys) - b.y - b.h),
      ]);
    }
  }

  /** Box of a node with its loops. @param {GraphNode} n @param {Box} [b] */
  spaceOf(n, b = boxOf(n)) {
    const s = this.spaces.get(n);
    return s ? { x: b.x - s[0], y: b.y - s[1], w: b.w + s[0] + s[2], h: b.h + s[1] + s[3] } : b;
  }

  /** @param {GraphNode | null} parent */
  childrenOf(parent) {
    return parent ? parent.children.filter((c) => !c.removed) : this.nodes.filter((n) => !n.parent);
  }

  takeHeld() {
    for (const n of this.nodes) {
      const h = this.held.get(n);
      if (!h) continue;
      if (n.container) {
        const { minWidth, headerHeight } = n.data.geo;
        const [w, height] = groupMinimum(n);
        const fits = (h.titleWidth ?? 0) >= minWidth && (h.titleHeight ?? 0) >= headerHeight;
        n.width = fits && h.width ? h.width : Math.max(w, h.width ?? 0);
        n.height = fits && h.height ? h.height : Math.max(height, h.height ?? 0);
      }
      n.x = h.x;
      n.y = h.y;
      if (h.width !== undefined && h.height !== undefined)
        this.before.set(n, { x: h.x, y: h.y, w: h.width, h: h.height });
      this.placed.add(n);
      if (!n.container) this.leaves.add(boxOf(n), n);
      if (n.container) this.open.add(n);
      for (let p = n.parent; p && !this.open.has(p); p = p.parent) this.open.add(p);
    }
    if (!this.placed.size) throw new GiveUp("no node of this diagram is in it");
    this.area = [...this.placed].map(boxOf).reduce(unionBox);
    for (const [e, r] of this.input.routes) {
      if (e.label && r.label) this.lines.add(r.label, e);
      for (let i = 1; i < r.points.length; i++) {
        const [a, b] = [r.points[i - 1], r.points[i]];
        this.lines.add(
          {
            x: Math.min(a[0], b[0]),
            y: Math.min(a[1], b[1]),
            w: Math.abs(a[0] - b[0]),
            h: Math.abs(a[1] - b[1]),
          },
          e,
        );
      }
    }
    for (const e of this.model.edges) {
      const [a, b] = [this.model.nodes.get(e.from), this.model.nodes.get(e.to)];
      if (!a || !b) continue;
      for (const n of new Set([a, b])) {
        const list = this.edgesOf.get(n);
        if (list) list.push(e);
        else this.edgesOf.set(n, [e]);
      }
      this.keepLabel(e);
      if (this.before.has(a) && this.before.has(b)) this.connect(e, a, b);
    }
  }

  /**
   * Remember an edge between two held nodes for the two siblings that hold its
   * ends, because the distance of those decides how much room the edge has.
   * @param {GraphEdge} edge
   * @param {GraphNode} from
   * @param {GraphNode} to
   */
  connect(edge, from, to) {
    if (from === to || encloses(from, to) || encloses(to, from)) return;
    let [a, b] = [from, to];
    // Exact nodes do not follow their group, so moving it would not help them.
    for (; a.parent && !encloses(a.parent, to); a = a.parent) if (this.isExact(a)) return;
    for (; b.parent && b.parent !== a.parent; b = b.parent) if (this.isExact(b)) return;
    const room = roomOf(edge);
    const [p, q] = [from, to].map((n) => /** @type {Box} */ (this.before.get(n)));
    const crowded = this.crowded.has(edge);
    const least = /** @type {[number, number]} */ (
      gapsBetween(p, q).map((gap, axis) =>
        gap < 0 || crowded ? room[axis] : Math.min(gap, room[axis]),
      )
    );
    for (const [own, other, inner, outer] of [
      [a, b, from, to],
      [b, a, to, from],
    ]) {
      let map = this.bonds.get(own);
      if (!map) this.bonds.set(own, (map = new Map()));
      const list = map.get(other);
      if (list) list.push({ inner, outer, least });
      else map.set(other, [{ inner, outer, least }]);
    }
  }

  /**
   * Find a place for a new or changed label of a held edge.
   * @param {GraphEdge} edge
   */
  keepLabel(edge) {
    const held = this.input.routes.get(edge);
    const size = labelSize(edge);
    if (!held || !size || isSize(held.label, size)) return;
    const [w, h] = size;
    const old = held.label;
    if (old && w <= old.w && h <= old.h) {
      held.label = { x: old.x + (old.w - w) / 2, y: old.y + (old.h - h) / 2, w, h };
      return;
    }
    const isShort =
      held.points.length === 2 &&
      gapsBetween(held.from, held.to).every((gap, axis) => gap < roomOf(edge)[axis]);
    const isFree = (/** @type {Box} */ s) =>
      !this.lines.query(s).some((e) => e !== edge) && !isOnNode(s, this.leaves);
    const line = alongPolyline(held.points, w, h);
    const all = isLoop(edge) ? [{ ...loopLabel(held.points, w, h), penalty: 0 }, ...line] : line;
    const spots = isShort ? [] : all.filter(isFree);
    if (spots.length) held.label = { x: spots[0].x, y: spots[0].y, w, h };
    else {
      held.label = null;
      this.crowded.add(edge);
    }
  }

  /** Group the free nodes into connected parts and arrange each one. */
  async collectParts() {
    /** The outermost free node around each free node. @type {Map<GraphNode, GraphNode>} */
    const rootOf = new Map();
    const isFree = (/** @type {GraphNode} */ n) => !this.held.has(n) && !this.open.has(n);
    for (const parent of [null, ...this.open]) {
      const children = this.childrenOf(parent);
      const free = children.filter(isFree);
      if (!free.length) continue;
      for (const root of free) {
        const pending = [root];
        for (const n of pending) {
          rootOf.set(n, root);
          for (const c of n.children) if (!c.removed) pending.push(c);
        }
      }
      /** @type {Map<GraphNode, GraphNode>} */
      const joined = new Map(free.map((n) => [n, n]));
      const find = (/** @type {GraphNode} */ n) => {
        while (joined.get(n) !== n) {
          const up = /** @type {GraphNode} */ (joined.get(n));
          joined.set(n, /** @type {GraphNode} */ (joined.get(up)));
          n = up;
        }
        return n;
      };
      // A group without any earlier content is arranged as a whole.
      if (parent && free.length === children.length)
        for (const n of free) joined.set(find(n), find(free[0]));
      /** @type {Map<GraphNode, Part>} */
      const parts = new Map();
      for (const [n, root] of rootOf) {
        if (!joined.has(root)) continue;
        for (const e of this.edgesOf.get(n) ?? []) {
          const [a, b] = this.endsOf(e).map((x) => rootOf.get(x));
          if (a && b && joined.has(a) && joined.has(b)) joined.set(find(b), find(a));
        }
      }
      for (const n of free) {
        const key = find(n);
        const part = parts.get(key) ?? { roots: [], nodes: new Set(), box: NO_BOX };
        part.roots.push(n);
        parts.set(key, part);
      }
      for (const [n, root] of rootOf) if (joined.has(root)) parts.get(find(root))?.nodes.add(n);
      const list = [...parts.values()];
      for (const part of list) await this.arrangePart(part);
      this.parts.set(parent, list);
    }
  }

  /** @param {Part} part */
  async arrangePart(part) {
    const edges = this.inOrder(
      [...part.nodes]
        .flatMap((n) => this.edgesOf.get(n) ?? [])
        .filter((e) => this.endsOf(e).every((n) => part.nodes.has(n))),
    );
    const [first] = part.roots;
    if (part.nodes.size > 1 || edges.length || first.container) {
      const nodes = this.inOrder(part.nodes);
      await this.input.layoutPart(new Map(nodes.map((n) => [n.id, n])), edges);
      for (const e of edges) {
        if (e.points.length < 2) continue;
        const [from, to] = this.endsOf(e);
        const l = e.labelBox;
        this.input.routes.set(e, {
          points: e.points,
          label: l ? { x: l.x, y: l.y, w: l.width, h: l.height } : null,
          from: boxOf(from),
          to: boxOf(to),
        });
      }
      this.reserveRoutes(edges);
    } else first.x = first.y = 0;
    let box = null;
    for (const n of part.roots) box = box ? unionBox(box, boxOf(n)) : boxOf(n);
    for (const e of edges) {
      for (const [x, y] of e.points) box = unionBox(box, { x, y, w: 0, h: 0 });
      const l = e.labelBox;
      if (l) box = unionBox(box, { x: l.x, y: l.y, w: l.width, h: l.height });
    }
    part.box = /** @type {Box} */ (box);
  }

  /**
   * The given nodes or edges without repetition, in source order.
   * @template {GraphNode | GraphEdge} T
   * @param {Iterable<T>} items
   * @returns {T[]}
   */
  inOrder(items) {
    return [...new Set(items)].sort((a, b) => this.indexOf(a) - this.indexOf(b));
  }

  /** @param {GraphNode | GraphEdge} item */
  indexOf(item) {
    return this.order.get(item) ?? 0;
  }

  /** @param {GraphEdge} e @returns {[GraphNode, GraphNode]} */
  endsOf(e) {
    return /** @type {[GraphNode, GraphNode]} */ ([
      this.model.nodes.get(e.from),
      this.model.nodes.get(e.to),
    ]);
  }

  /**
   * Finish the content of a group from the inside out: make room for what has
   * grown, add the new parts, then fit the group around it.
   * @param {GraphNode | null} parent
   */
  settle(parent) {
    const items = this.childrenOf(parent).filter((c) => this.held.has(c) || this.open.has(c));
    for (const c of items) if (this.open.has(c)) this.settle(c);
    if (parent && this.isExact(parent)) {
      const { x, y } = this.inner(parent);
      // The group cannot grow towards what lies before its corner.
      for (const c of items)
        if ((c.x < parent.x || c.y < parent.y) && !this.isExact(c) && !this.isAccepted(parent, c))
          this.shift(c, Math.max(0, x - c.x), Math.max(0, y - c.y));
    }
    this.separate(parent, items);
    const parts = this.parts.get(parent) ?? [];
    if (parts.length) {
      /** @type {SpatialIndex<Box>} */
      const taken = new SpatialIndex();
      for (const b of [...items, ...this.strays(parent)].map((n) => this.spaceOf(n)))
        taken.add(b, b);
      for (const part of parts) this.place(parent, part, items, taken);
    }
    if (parent) this.fit(parent);
  }

  /** Exact nodes do not move with their group, so other content of a group can end up below one. */
  clearExact() {
    /** @type {SpatialIndex<GraphNode>} */
    const exact = new SpatialIndex();
    for (const n of this.exact) exact.add(boxOf(n), n);
    if (!exact.entries.length) return;
    const isCovered = (/** @type {GraphNode} */ n) =>
      !n.container &&
      !this.isExact(n) &&
      exact
        .query(boxOf(n))
        .some(
          (s) =>
            !encloses(s, n) &&
            !this.isApart(s, n.parent) &&
            gapBetween(boxOf(s), boxOf(n)) < -0.01 &&
            !this.isAccepted(s, n),
        );
    for (;;) {
      const groups = new Set(this.nodes.filter(isCovered).map((n) => n.parent));
      if (!groups.size) return;
      if (this.attempts++ > 5) throw new GiveUp("the nodes cannot be kept apart");
      for (const group of groups) {
        for (let g = group; g; g = g.parent) {
          this.separate(g, this.childrenOf(g));
          this.fit(g);
        }
      }
      this.separate(null, this.childrenOf(null));
    }
  }

  /**
   * Exact nodes and groups that belong elsewhere but can lie in the way. For one
   * at the top level the whole group makes way, unless that is exact as well.
   * @param {GraphNode | null} parent
   */
  strays(parent) {
    let top = parent;
    while (top?.parent) top = top.parent;
    const stays = !!top && this.isExact(top);
    return this.exact.filter(
      (n) =>
        n.parent !== parent &&
        (n.parent || stays) &&
        n !== parent &&
        !(parent && encloses(n, parent)) &&
        !this.isApart(n, parent),
    );
  }

  /**
   * Whether an exact group and the content of another group do not make way for
   * each other: when that is in an exact group too, somebody put one group on
   * the other as they are. Otherwise each would grow around the content of the
   * other, and grow again with the next render.
   * @param {GraphNode} stray
   * @param {GraphNode | null} group
   */
  isApart(stray, group) {
    if (!stray.container) return false;
    for (let g = group; g; g = g.parent)
      if (this.isExact(g) && g !== stray && !encloses(g, stray)) return true;
    return false;
  }

  /**
   * Whether the held layout is the one of these exact positions, with nothing
   * new. Overlaps that people asked for leave more than one way to make room,
   * so arranging it again could find another one with every render.
   */
  isSettled() {
    return (
      this.exact.length > 0 &&
      !this.crowded.size &&
      !this.looped.size &&
      this.nodes.every((n) => {
        const h = this.held.get(n);
        return !!h?.from && isClose(n.x, h.from.x) && isClose(n.y, h.from.y) && isSameSize(n, h);
      })
    );
  }

  /**
   * Whether an exact node and another one lie as they did in the held layout.
   * That layout has found the best place already, and looking for another one
   * would change the drawing with every render.
   * @param {GraphNode} a
   * @param {GraphNode} b
   */
  isAccepted(a, b) {
    if (!this.isExact(a) && !this.isExact(b)) return false;
    if (this.looped.has(a) || this.looped.has(b)) return false;
    const [p, q] = [this.held.get(a), this.held.get(b)];
    if (!p?.from || !q?.from) return false;
    return (
      isClose(a.x - b.x, p.from.x - q.from.x) &&
      isClose(a.y - b.y, p.from.y - q.from.y) &&
      isSameSize(a, p) &&
      isSameSize(b, q)
    );
  }

  /**
   * Let a group grow around its content. A group that is not held gets the box
   * that its content needs.
   * @param {GraphNode} group
   */
  fit(group) {
    const held = this.held.get(group);
    const children = this.childrenOf(group);
    if (!held) {
      if (!children.length) return;
      const need = this.outer(group, children.map((c) => this.spaceOf(c)).reduce(unionBox));
      const old = children.flatMap((c) => this.before.get(c) ?? []);
      if (old.length) this.before.set(group, old.reduce(unionBox));
      const [w, h] = groupMinimum(group);
      setBox(group, { ...need, w: Math.max(need.w, w), h: Math.max(need.h, h) });
      return;
    }
    const own = boxOf(group);
    let all = own;
    for (const c of children) {
      if (this.isExact(c)) continue;
      // What did not change may keep a smaller distance to the border.
      const box = this.spaceOf(c);
      all = unionBox(all, this.isChanged(c) ? this.outer(group, box) : box);
    }
    if (all.w - own.w < 0.01 && all.h - own.h < 0.01) return;
    setBox(
      group,
      held.exact ? { x: own.x, y: own.y, w: all.x + all.w - own.x, h: all.y + all.h - own.y } : all,
    );
  }

  /** Box of a group around `content`. @param {GraphNode} group @param {Box} content @returns {Box} */
  outer(group, content) {
    const top = groupTop(group);
    return {
      x: content.x - GROUP_PADDING,
      y: content.y - top,
      w: content.w + 2 * GROUP_PADDING,
      h: content.h + top + GROUP_PADDING,
    };
  }

  // Making room -------------------------------------------------------------

  /** @param {GraphNode} n */
  isExact(n) {
    return !!this.held.get(n)?.exact;
  }

  /** @param {GraphNode} n */
  isChanged(n) {
    if (this.looped.has(n)) return true;
    const b = this.before.get(n);
    return !b || b.x !== n.x || b.y !== n.y || b.w !== n.width || b.h !== n.height;
  }

  /** Gap between two nodes with their loops in the held layout. @param {GraphNode} a @param {GraphNode} b */
  earlierGap(a, b) {
    const [p, q] = [a, b].map((n) => {
      const box = this.before.get(n);
      return box && (this.looped.has(n) ? box : this.spaceOf(n, box));
    });
    return p && q ? gapBetween(p, q) : null;
  }

  /**
   * Distance that two siblings get when one of them moves. They need not get
   * further apart than they were.
   * @param {GraphNode} a
   * @param {GraphNode} b
   */
  distance(a, b) {
    const earlier = this.earlierGap(a, b) ?? this.gap;
    return earlier > 0 ? Math.min(this.gap, earlier) : this.gap;
  }

  /**
   * Distance that two siblings may keep that did not move: loops can lie as they
   * did, but the nodes must not touch.
   * @param {GraphNode} a
   * @param {GraphNode} b
   */
  accepted(a, b) {
    if (!this.spaces.has(a) && !this.spaces.has(b)) return 0;
    return gapBetween(boxOf(a), boxOf(b)) < 0 ? 0 : Math.min(0, this.earlierGap(a, b) ?? 0);
  }

  /**
   * Move siblings apart that came too close, as little as possible.
   * @param {GraphNode | null} parent
   * @param {GraphNode[]} items
   */
  separate(parent, items) {
    const all = [...items, ...this.strays(parent)];
    if (all.every((n) => this.isExact(n))) return;
    /** @type {SpatialIndex<GraphNode>} */
    const near = new SpatialIndex();
    for (const n of all) near.add(this.spaceOf(n), n);
    const queue = new Set(items.filter((n) => this.isChanged(n)));
    for (const n of all) {
      const others = [...near.query(this.spaceOf(n)), ...(this.bonds.get(n)?.keys() ?? [])];
      this.work.spend(others.length);
      // The one further down or to the right makes way.
      if (others.some((o) => o !== n && n.x + n.y <= o.x + o.y && this.isTight(n, o))) queue.add(n);
    }

    for (const a of queue) {
      for (let round = 0; ; round++) {
        this.work.spend(all.length);
        const hits = all.filter((b) => b !== a && this.isTight(a, b));
        if (!hits.length) break;
        if (round > all.length) throw new GiveUp("the nodes cannot be kept apart");
        // What cannot move pushes the other one.
        const fixed = this.isExact(a) ? undefined : hits.find((b) => this.isExact(b));
        const [pusher, target] = fixed ? [fixed, a] : [a, hits[0]];
        let best = null;
        const sides = this.attempts > 1 ? SIDES : this.sidesOf(pusher, target);
        for (const dirs of [sides, SIDES]) {
          if (best) break;
          for (const dir of dirs) {
            const plan = this.push(parent, all, pusher, target, dir);
            if (plan && (!best || plan.cost < best.cost - 0.01)) best = plan;
          }
        }
        if (!best) throw new GiveUp("the nodes cannot be kept apart");
        for (const [n, d] of best.moves) this.shift(n, best.axis === 0 ? d : 0, best.axis ? d : 0);
      }
    }
  }

  /**
   * Directions in which `b` may move away from `a`: those in which it already
   * was, so that a growing group does not end up on the other side of a neighbour.
   * @param {GraphNode} a
   * @param {GraphNode} b
   * @returns {number[]}
   */
  sidesOf(a, b) {
    const [p, q] = [this.before.get(a), this.before.get(b)];
    if (!p || !q) return SIDES;
    const gaps = [q.x - p.x - p.w, q.y - p.y - p.h, p.x - q.x - q.w, p.y - q.y - q.h];
    const sides = SIDES.filter((dir) => gaps[dir] > -1);
    return sides.length ? sides : SIDES;
  }

  /**
   * Whether two siblings need to get further apart. Those that did not change
   * may stay as close as they are.
   * @param {GraphNode} a
   * @param {GraphNode} b
   * @param {Moves} [moves] Planned moves.
   */
  isTight(a, b, moves) {
    return this.clearance(a, b, 0, moves) > 0 || this.clearance(a, b, 1, moves) > 0;
  }

  /**
   * How far `b` has to move away from `a` to leave enough room between them.
   * @param {GraphNode} a
   * @param {GraphNode} b
   * @param {number} dir One of {@link SIDES}.
   * @param {Moves} [moves] Planned moves along the same axis.
   * @returns {number} Not above 0 when there is enough room.
   */
  clearance(a, b, dir, moves) {
    // What is exact lies on top of another group on purpose, only nodes make way for it.
    if (a.parent !== b.parent && (this.isExact(a) ? b : a).container) return 0;
    if (this.isExact(a) && this.isExact(b)) return 0;
    const axis = dir % 2;
    const sign = dir < 2 ? 1 : -1;
    const [da, db] = [moves?.get(a) ?? 0, moves?.get(b) ?? 0];
    if (da === db && this.isAccepted(a, b)) return 0;
    // It takes along what stands in its way, so that the order stays.
    const p = (da * sign > 0 ? swept : shifted)(this.spaceOf(a), axis, da);
    const isMoved = da || db || this.isChanged(a) || this.isChanged(b);
    const distance = this.distance(a, b);
    const enough = isMoved ? Math.min(CLOSE, distance) : this.accepted(a, b);
    const bonds = this.bonds.get(a)?.get(b) ?? [];
    // Making room for one thing can bring them too close in another place.
    for (let need = 0; ;) {
      const at = db + sign * need;
      const q = shifted(this.spaceOf(b), axis, at);
      let more = 0;
      this.work.spend(bonds.length);
      if (gapBetween(p, q) < enough - 0.01) more = distance + depth(p, q, dir);
      for (const { inner, outer, least } of bonds) {
        const [from, to] = [shifted(boxOf(inner), axis, da), shifted(boxOf(outer), axis, at)];
        if (gapsBetween(from, to).some((gap, i) => gap > least[i] - 0.01)) continue;
        more = Math.max(more, least[axis] + depth(from, to, dir));
      }
      if (!(more > 0)) return need;
      need += more;
    }
  }

  /**
   * Push `target` away from `pusher` in one direction, and whatever it hits.
   * @param {GraphNode | null} parent
   * @param {GraphNode[]} items
   * @param {GraphNode} pusher
   * @param {GraphNode} target
   * @param {number} dir One of {@link Arrangement#sidesOf}.
   * @returns {{ moves: Moves, axis: number, cost: number } | null}
   */
  push(parent, items, pusher, target, dir) {
    const axis = dir % 2;
    const sign = dir < 2 ? 1 : -1;
    /** @type {Moves} */
    const moves = new Map();
    const queue = [pusher];
    for (let i = 0; i < queue.length; i++) {
      const a = queue[i];
      this.work.spend(items.length);
      for (const b of i === 0 ? [target] : items) {
        if (b === a || b === pusher) continue;
        const isFixed = this.isExact(b);
        // It only gets further away from what is behind it. What has grown kept its corner.
        const ahead = axis === 0 ? b.x - a.x : b.y - a.y;
        if (i > 0 && !isFixed && ahead * sign <= 0) continue;
        // What cannot move is jumped over.
        const [stays, goes] = isFixed ? [b, a] : [a, b];
        const d = this.clearance(stays, goes, dir, moves);
        if (!(d > 0)) continue;
        moves.set(goes, (moves.get(goes) ?? 0) + sign * d);
        queue.push(goes);
      }
    }
    let cost = 0;
    const area = parent ? boxOf(parent) : null;
    const exactParent = parent && this.isExact(parent);
    let grown = 0;
    for (const [n, d] of moves) {
      cost += Math.abs(d) * this.weight(n);
      if (!area || !parent) continue;
      const b = this.outer(parent, shifted(this.spaceOf(n), axis, d));
      if (exactParent && (b.x < area.x - 0.01 || b.y < area.y - 0.01)) return null;
      const out =
        axis === 0
          ? Math.max(area.x - b.x, b.x + b.w - area.x - area.w)
          : Math.max(area.y - b.y, b.y + b.h - area.y - area.h);
      grown = Math.max(grown, out);
    }
    // A group that grows towards an exact node would be pushed back again and again.
    return { moves, axis, cost: cost + 10 * this.attempts * grown };
  }

  /** Number of nodes that move with `n`. @param {GraphNode} n */
  weight(n) {
    let count = 1;
    if (n.container) {
      const pending = [...n.children];
      for (const c of pending) {
        count++;
        pending.push(...c.children);
      }
      this.work.spend(count);
    }
    return count;
  }

  /** @param {GraphNode} node @param {number} dx @param {number} dy */
  shift(node, dx, dy) {
    const pending = [node];
    for (const n of pending) {
      if (n !== node && this.isExact(n)) continue;
      n.x += dx;
      n.y += dy;
      pending.push(...n.children);
    }
  }

  // New parts ---------------------------------------------------------------

  /**
   * @param {Part} part
   * @returns {Link[]}
   */
  linksOf(part) {
    /** @type {Link[]} */
    const links = [];
    for (const inner of part.nodes) {
      for (const e of this.edgesOf.get(inner) ?? []) {
        const [from, to] = this.endsOf(e);
        const outer = from === inner ? to : from;
        if (part.nodes.has(outer) || !this.placed.has(outer) || encloses(outer, inner)) continue;
        const [w, h] = labelSize(e) ?? [0, 0];
        links.push({
          inner,
          outer,
          after: (to === inner) !== !!e.data.reversed,
          beside: !!e.data.note,
          gap: this.input.layerSpacing + (this.lr ? w : h),
          room: roomOf(e),
        });
      }
    }

    return links;
  }

  /**
   * Find a free place for a new part and put it there.
   * @param {GraphNode | null} parent
   * @param {Part} part
   * @param {GraphNode[]} items Siblings that have their position.
   * @param {SpatialIndex<Box>} taken Boxes of the siblings, and of nodes from elsewhere.
   */
  place(parent, part, items, taken) {
    const links = this.linksOf(part);
    const size = [part.box.w, part.box.h];
    const area = parent && this.held.has(parent) ? this.inner(parent) : null;
    let at;
    const next = this.nextInRows(parent, part, links, items, taken);
    if (!taken.entries.length) at = area ? [area.x, area.y] : this.beside(links, size);
    else if (next) at = next;
    else {
      const axes = [0, 1].map((axis) => this.axisCost(axis, part, links, items, area));
      at = this.search(parent, part, links, taken, area, axes);
    }
    const [dx, dy] = [Math.round(at[0]) - part.box.x, Math.round(at[1]) - part.box.y];
    for (const n of part.nodes) {
      n.x += dx;
      n.y += dy;
      this.placed.add(n);
    }
    for (const n of part.roots) items.push(n);
    const box = { x: part.box.x + dx, y: part.box.y + dy, w: size[0], h: size[1] };
    taken.add(box, box);
  }

  /**
   * Where a new part continues rows of nodes like it.
   * @param {GraphNode | null} parent
   * @param {Part} part
   * @param {Link[]} links
   * @param {GraphNode[]} items
   * @param {SpatialIndex<Box>} taken
   * @returns {Point | null}
   */
  nextInRows(parent, part, links, items, taken) {
    // The one that is connected to the others stands in the row, the rest beside it.
    const mains = part.roots.filter(
      (n) => part.roots.length === 1 || links.some((l) => l.inner === n),
    );
    if (mains.length !== 1 || this.input.rows === false) return null;
    const [node] = mains;
    const own = this.kindOf(node);
    if (!own) return null;
    this.work.spend(items.length);
    /** Siblings by what they are connected to. @type {Map<string, GraphNode[]>} */
    const byLink = new Map(["", ...own.links].map((link) => [link, []]));
    for (const n of items) {
      const kind = this.isExact(n) ? null : this.kindOf(n);
      if (!kind || kind.type !== own.type) continue;
      if (kind.links.join() === own.links.join()) byLink.get("")?.push(n);
      for (const link of kind.links) byLink.get(link)?.push(n);
    }
    // Those with the same connections first, then those that share one.
    const [same, ...others] = byLink.values();
    const sets = [same, ...others.sort((a, b) => b.length - a.length)];
    const near = Math.min(CLOSE, this.gap) - 0.01;
    // Lines need room for their heads, also at a larger node.
    const [front, back] = [true, false].map((after) =>
      links.some((l) => l.after === after && !l.beside) ? HEAD_ROOM : 10,
    );
    const side = front > 10 ? 1 : back > 10 ? -1 : 0;
    const hasLine = (/** @type {Box} */ box) => !!this.lines.query(box).length;
    const isFree = (/** @type {Box} */ { x, y, w, h }) => {
      this.work.spend(1);
      const others = [...taken.query(inflate({ x, y, w, h }, near))];
      if (others.some((b) => gapBetween(b, { x, y, w, h }) < near)) return false;
      const long = front + back;
      return !hasLine(
        this.lr
          ? { x: x - front, y: y - 10, w: w + long, h: h + 20 }
          : { x: x - 10, y: y - front, w: w + 20, h: h + long },
      );
    };
    const growth = (/** @type {Box} */ box) => this.growth(parent, box);
    for (const peers of sets) {
      const at = nextPlace(node, part.box, peers, {
        lr: this.lr,
        side,
        isFree,
        hasLine,
        growth,
      });
      if (!at) continue;
      this.peers.set(node, peers);
      return at;
    }
    return null;
  }

  /**
   * What a node is and what it is connected to. Nodes with the same kind could
   * change places. Null when parts of a group have connections of their own.
   * @param {GraphNode} node
   * @returns {{ type: string, links: string[] } | null}
   */
  kindOf(node) {
    const known = this.kinds.get(node);
    if (known !== undefined) return known;
    const isNote = node.shape === "note";
    /** @type {string[]} */
    const links = [];
    const pending = [node];
    let isOpen = false;
    for (const n of pending) {
      pending.push(...n.children);
      for (const e of this.edgesOf.get(n) ?? []) {
        const [from, to] = this.endsOf(e);
        const other = from === n ? to : from;
        if ((e.data.note && !isNote) || other === n || encloses(node, other)) continue;
        if (n !== node) isOpen = true;
        links.push(JSON.stringify([other.id, from === n]));
      }
    }
    const type = isNote ? "note" : node.container ? "group" : "node";
    const kind = isOpen ? null : { type, links: links.sort() };
    this.kinds.set(node, kind);
    return kind;
  }

  /** Space for content in a group. @param {GraphNode} group @returns {Box} */
  inner(group) {
    const top = groupTop(group);
    return {
      x: group.x + GROUP_PADDING,
      y: group.y + top,
      w: group.width - 2 * GROUP_PADDING,
      h: group.height - top - GROUP_PADDING,
    };
  }

  /** @param {Link[]} links @param {number[]} size */
  beside(links, size) {
    if (!links.length) return [0, 0];
    const b = boxOf(links[0].outer);
    return [b.x + (b.w - size[0]) / 2, b.y + b.h + links[0].gap];
  }

  /**
   * What a position of the part on one axis costs, and the positions that are
   * good for its connections.
   * @param {number} axis
   * @param {Part} part
   * @param {Link[]} links
   * @param {GraphNode[]} items
   * @param {Box | null} area Space in the group.
   * @returns {{ cost: (v: number) => number, wanted: number[] }}
   */
  axisCost(axis, part, links, items, area) {
    const flow = axis === (this.lr ? 0 : 1);
    const lo = (/** @type {Box} */ b) => (axis === 0 ? b.x : b.y);
    const len = (/** @type {Box} */ b) => (axis === 0 ? b.w : b.h);
    if (!links.length) {
      // Next to the node before it in the source, as the regular layout would.
      const own = this.indexOf(part.roots[0]);
      const earlier = items.filter((n) => this.indexOf(n) < own);
      const near = earlier[earlier.length - 1] ?? items[items.length - 1];
      const last = near ? boxOf(near) : (area ?? this.area);
      // The first in its group, with only nodes from elsewhere around.
      const want = flow || !near ? lo(last) : lo(last) + len(last) + this.gap;
      return { cost: (v) => 0.4 * Math.abs(v - want), wanted: [want] };
    }
    /** @type {((v: number) => number)[]} */
    const costs = [];
    /** @type {number[]} */
    const wanted = [];
    for (const l of links) {
      const outer = boxOf(l.outer);
      const inner = boxOf(l.inner);
      const offset = lo(inner) - lo(part.box);
      const own = len(inner);
      const middle = lo(outer) + len(outer) / 2 - own / 2 - offset;
      const after = lo(outer) + len(outer) - offset;
      const before = lo(outer) - own - offset;
      const wide = Math.max(this.gap, l.room[axis]);
      if (l.beside) {
        if (flow) {
          wanted.push(middle);
          costs.push((v) => 0.8 * Math.abs(v - middle));
        } else {
          const sides = [after + wide, before - wide];
          wanted.push(...sides);
          costs.push((v) => Math.min(...sides.map((s) => Math.abs(v - s))));
        }
      } else if (flow) {
        const border = l.after ? after : before;
        const row = this.rowOf(l, part, border);
        const want = row === null ? border + (l.after ? l.gap : -l.gap) : row - own / 2 - offset;
        wanted.push(want);
        costs.push((v) => {
          const room = l.after ? v - border : border - v;
          return Math.abs(v - want) + (room < 20 ? WRONG_WAY : 0);
        });
      } else {
        wanted.push(middle, after + wide, before - wide);
        costs.push((v) => Math.abs(v - middle));
      }
    }
    return { cost: (v) => costs.reduce((sum, c) => sum + c(v), 0), wanted };
  }

  /**
   * Middle of the row (or column) in which the other nodes stand that are
   * connected in the same way, such as further devices at the same switch.
   * @param {Link} link
   * @param {Part} part
   * @param {number} border Where the row of the part can start or has to end.
   * @returns {number | null}
   */
  rowOf(link, part, border) {
    const group = part.roots[0].parent;
    const { outer, after } = link;
    let best = null;
    let least = Infinity;
    for (const e of this.edgesOf.get(outer) ?? []) {
      const [from, to] = this.endsOf(e);
      const other = from === outer ? to : from;
      if (other.parent !== group || other.container || part.nodes.has(other)) continue;
      if (!this.placed.has(other)) continue;
      if (((to === other) !== !!e.data.reversed) !== after) continue;
      const b = boxOf(other);
      const middle = this.lr ? b.x + b.w / 2 : b.y + b.h / 2;
      const d = after ? middle - border : border - middle;
      if (d > 0 && d < least) {
        best = middle;
        least = d;
      }
    }
    return best;
  }

  /**
   * The cheapest position that touches nothing. Candidates are the wanted
   * positions and those beside or in line with nearby siblings.
   * @param {GraphNode | null} parent
   * @param {Part} part
   * @param {Link[]} links
   * @param {SpatialIndex<Box>} taken
   * @param {Box | null} area
   * @param {{ cost: (v: number) => number, wanted: number[] }[]} axes
   * @returns {number[]}
   */
  search(parent, part, links, taken, area, axes) {
    const { gap } = this;
    const size = [part.box.w, part.box.h];
    const others = taken.entries.map((e) => e.item);
    const ideal = axes.map((a) => cheapest(a.wanted, a.cost));
    const spot = { x: ideal[0], y: ideal[1], w: size[0], h: size[1] };
    this.work.spend(others.length);
    const local = others
      .map((box, i) => ({ box, i, d: gapBetween(spot, box) }))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .slice(0, NEAREST)
      .map((o) => o.box);
    const all = others.reduce(unionBox);
    const stops = axes.map((a, axis) => {
      const lo = (/** @type {Box} */ b) => (axis === 0 ? b.x : b.y);
      const len = (/** @type {Box} */ b) => (axis === 0 ? b.w : b.h);
      const own = size[axis];
      const values = new Set(a.wanted);
      for (const b of local) {
        values.add(lo(b) + len(b) + gap);
        values.add(lo(b) - own - gap);
        values.add(lo(b) + (len(b) - own) / 2);
        values.add(lo(b));
      }
      if (area) values.add(lo(area)).add(lo(area) + len(area) - own);
      const list = [...values]
        .map((v) => ({ v, cost: a.cost(v) }))
        .sort((p, q) => p.cost - q.cost || p.v - q.v)
        .slice(0, MAX_STOPS);
      // Outside of everything there is always room.
      for (const v of [lo(all) + len(all) + gap, lo(all) - own - gap])
        list.push({ v, cost: a.cost(v) });
      return list;
    });
    const spots = stops[0].flatMap((x) =>
      stops[1].map((y) => ({ x: x.v, y: y.v, cost: x.cost + y.cost })),
    );
    this.work.spend(spots.length);
    spots.sort((a, b) => a.cost - b.cost || a.y - b.y || a.x - b.x);
    let best = null;
    let bestCost = Infinity;
    for (const s of spots) {
      if (s.cost >= bestCost) break;
      const box = { x: s.x, y: s.y, w: size[0], h: size[1] };
      this.work.spend(10);
      if (taken.query(inflate(box, gap)).some((b) => gapBetween(b, box) < gap - 0.01)) continue;
      let cost = s.cost + squeeze(links, part, box) + this.growth(parent, box);
      if (cost >= bestCost) continue;
      const covered = new Set(this.lines.query(inflate(box, 10)));
      cost += covered.size * COVERED_ROUTE;
      if (cost >= bestCost) continue;
      best = s;
      bestCost = cost;
    }
    if (!best) throw new GiveUp("there is no free place for a new node");
    return [best.x, best.y];
  }

  /**
   * What it costs that groups grow around a new part: the added size, and the
   * way that their neighbours have to move.
   * @param {GraphNode | null} parent
   * @param {Box} box
   */
  growth(parent, box) {
    let cost = 0;
    let content = box;
    for (let g = parent; g; g = g.parent) {
      if (!this.held.has(g)) return cost; // It gets its size from its content.
      const own = boxOf(g);
      const next = unionBox(own, this.outer(g, content));
      const [dw, dh] = [next.w - own.w, next.h - own.h];
      if (dw < 0.01 && dh < 0.01) return cost;
      // Growing to the left or top is allowed, but the title moves with it.
      const back = own.x - next.x + (own.y - next.y);
      if (back > 0.01 && this.isExact(g)) return Infinity;
      cost += dw + dh + back;
      for (const n of this.siblingsOf(g).query(inflate(next, this.gap))) {
        if (n === g) continue;
        const b = this.spaceOf(n);
        const gap = gapBetween(b, next);
        if (gap >= CLOSE || gapBetween(b, own) < CLOSE - 0.01) continue;
        cost += PUSH + PUSH_DISTANCE * (this.gap - gap) * this.weight(n);
      }
      content = next;
    }
    const all = this.area;
    const next = unionBox(all, content);
    return cost + 0.3 * (next.w - all.w + (next.h - all.h));
  }

  /** @param {GraphNode} group @returns {SpatialIndex<GraphNode>} */
  siblingsOf(group) {
    let index = this.siblings.get(group.parent);
    if (!index) {
      index = new SpatialIndex();
      for (const n of this.childrenOf(group.parent))
        if (this.held.has(n)) index.add(this.spaceOf(n), n);
      this.siblings.set(group.parent, index);
    }
    return index;
  }

  /** Give up when the drawing became much larger than its content explains. */
  checkSize() {
    let box = null;
    let added = 0;
    for (const n of this.nodes) box = box ? unionBox(box, boxOf(n)) : boxOf(n);
    for (const list of this.parts.values())
      for (const { box: b } of list) added += (b.w + 200) * (b.h + 200);
    const all = /** @type {Box} */ (box);
    const { w, h } = this.area;
    if (all.w * all.h > 4 * ((w + 200) * (h + 200) + added))
      throw new GiveUp("the diagram would become much larger than with a new layout");
  }

  // Routes ------------------------------------------------------------------

  routeEdges() {
    const changed = new Set(this.nodes.filter((n) => this.held.get(n)?.moved || this.isChanged(n)));
    for (const g of this.nodes) {
      if (!g.container || !g.data.geo?.blocks?.length) continue;
      const { boxes } = titleCandidates(g);
      const index = this.held.has(g) ? (this.held.get(g)?.title ?? 0) : (g.data.title ?? 0);
      g.data.title = Math.min(index, boxes.length - 1);
      g.data.titleBox = boxes[g.data.title];
    }
    const router = new Router(this.model, this.work);
    router.after = this.after;
    /** @type {{ edge: GraphEdge, held: HeldRoute, from: Point, to: Point }[]} */
    const moved = [];
    /** @type {{ edge: GraphEdge, length: number }[]} */
    const open = [];
    /** Direct lines, for which there may be a way now. @type {typeof open} */
    const retry = [];
    const isNew = new Set();
    const again = (/** @type {GraphEdge} */ edge, list = open) => {
      const [a, b] = this.endsOf(edge).map(boxOf);
      list.push({
        edge,
        length: Math.abs(a.x + a.w / 2 - b.x - b.w / 2) + Math.abs(a.y + a.h / 2 - b.y - b.h / 2),
      });
    };
    const isSame =
      !this.input.isReduced &&
      !this.hasNewLoops &&
      !changed.size &&
      !this.crowded.size &&
      this.model.edges.every((e) => e.hidden || this.input.routes.has(e));
    for (const edge of this.model.edges) {
      edge.data.direct = false;
      const [from, to] = this.endsOf(edge);
      if (!from || !to || edge.hidden) {
        edge.points = [];
        continue;
      }
      const held = this.input.routes.get(edge);
      const start = held && endShift(from, held.from, held.points[0]);
      const end = held && endShift(to, held.to, held.points[held.points.length - 1]);
      if (!held || !start || !end) again(edge);
      else if (
        isBesideTab(from, held.from, held.points[0], start) ||
        isBesideTab(to, held.to, held.points[held.points.length - 1], end)
      )
        again(edge);
      else if (start[0] || start[1] || end[0] || end[1])
        moved.push({ edge, held, from: start, to: end });
      else if (!isSame && this.isDirect(edge, held)) again(edge, retry);
      else if (
        this.crowded.has(edge) ||
        // Nobody would see a direct line from a node to itself.
        (from === to && held.direct) ||
        (!this.isDirect(edge, held) && router.blocked(edge, held.points, changed)) ||
        (held.label && isOnNode(held.label, router.leaves, changed))
      )
        again(edge);
      else {
        edge.points = held.points.map((p) => [p[0], p[1]]);
        edge.data.direct = this.isDirect(edge, held);
        this.setLabels(edge, held.label, router);
        router.add(edge);
      }
    }
    for (const { edge, held, from, to } of moved) {
      const pts = this.isDirect(edge, held) ? null : stretch(held.points, from, to);
      const isShared = (/** @type {GraphEdge} */ other) => this.shareLane(edge, other);
      const isInside = pts && isLoop(edge) && !isLoopBeside(pts, boxOf(this.endsOf(edge)[0]));
      if (
        !pts ||
        isInside ||
        router.blocked(edge, pts, changed) ||
        router.overlaps(pts, isShared)
      ) {
        again(edge);
        continue;
      }
      edge.points = pts;
      const l = from[0] === to[0] && from[1] === to[1] ? held.label : null;
      this.setLabels(edge, l && { ...l, x: l.x + from[0], y: l.y + from[1] }, router);
      router.add(edge);
      isNew.add(edge);
    }
    this.findRoutes(open, router, changed, isNew);
    // Only what the others leave, so that a small change stays fast in a large diagram.
    const kept = Math.max(0, this.work.left - RETRY_WORK);
    this.work.left -= kept;
    this.findRoutes(retry, router, changed, isNew);
    this.work.left += kept;
    this.settleTitles(isNew);
  }

  /**
   * @param {{ edge: GraphEdge, length: number }[]} open
   * @param {Router} router
   * @param {Set<GraphNode>} changed
   * @param {Set<GraphEdge>} isNew Gets the edges.
   */
  findRoutes(open, router, changed, isNew) {
    // Short connections first, they have the fewest alternatives.
    open.sort((a, b) => a.length - b.length);
    let ahead = open.reduce((sum, o) => sum + o.length + ROUTE_LENGTH, 0);
    let isUsedUp = false;
    router.begin(ahead);
    const attempt = (/** @type {GraphEdge} */ edge, /** @type {() => Point[] | null} */ way) => {
      if (isUsedUp && edge.from !== edge.to) return null;
      try {
        return way();
      } catch (err) {
        // Chosen positions have no other layout to go back to, so all that is done stays.
        if (!this.exact.length || !(err instanceof GiveUp)) throw err;
        isUsedUp = true;
        this.work.left = TITLE_WORK;
        return null;
      }
    };
    for (const { edge, length } of open) {
      if (this.exact.length) router.plan(ahead);
      ahead -= length + ROUTE_LENGTH;
      const lane = attempt(edge, () => this.laneFor(edge, router, changed));
      const pts = lane ?? attempt(edge, () => router.route(edge));
      if (!pts && !this.exact.length)
        throw new GiveUp("a connection has no free way between the nodes");
      edge.points = pts ?? this.direct(edge);
      edge.data.direct = !pts;
      this.setLabels(edge, lane && this.labelInRow(edge, lane), router);
      router.add(edge);
      isNew.add(edge);
    }
  }

  /**
   * Whether two lines to the same node already lay on top of each other before
   * something moved, as those of elements in rows do.
   * @param {GraphEdge} a
   * @param {GraphEdge} b
   */
  shareLane(a, b) {
    const [p, q] = [this.input.routes.get(a), this.input.routes.get(b)];
    if (!p || !q || (a.from === b.from) === (a.to === b.to)) return false;
    const isStart = a.from === b.from;
    const [[at, next], [otherAt, otherNext]] = [p.points, q.points].map((points) =>
      isStart ? points : [points[points.length - 1], points[points.length - 2]],
    );
    return [0, 1].every(
      (k) => at[k] === otherAt[k] && Math.sign(next[k] - at[k]) === Math.sign(otherNext[k] - at[k]),
    );
  }

  /**
   * The way through the lanes of the rows that a new node continues.
   * @param {GraphEdge} edge
   * @param {Router} router
   * @param {Set<GraphNode>} changed
   * @returns {Point[] | null}
   */
  laneFor(edge, router, changed) {
    const node = this.endsOf(edge).find((n) => this.peers.has(n));
    if (!node) return null;
    const peers = this.peers.get(node) ?? [];
    this.work.spend(peers.length);
    const edgesOf = (/** @type {GraphNode} */ n) => this.edgesOf.get(n) ?? [];
    const ways = lanesTo(edge, node, peers, { lr: this.lr, edgesOf });
    const hub = node.id === edge.from ? edge.to : edge.from;
    const isShared = (/** @type {GraphEdge} */ e) =>
      (edge.from === hub ? e.from : e.to) === hub && lookOf(e, hub) === lookOf(edge, hub);
    return (
      ways.find((p) => !router.blocked(edge, p, changed) && !router.overlaps(p, isShared)) ?? null
    );
  }

  /**
   * Place of a label at the part of a line that belongs to it alone.
   * @param {GraphEdge} edge
   * @param {Point[]} points
   * @returns {Box | null}
   */
  labelInRow(edge, points) {
    const size = labelSize(edge);
    if (!size) return null;
    const own = this.peers.has(this.endsOf(edge)[0]) ? points.slice(0, 2) : points.slice(-2);
    return alongPolyline(own, size[0], size[1])[0];
  }

  /** Nodes that people put on top of each other leave no way around. @param {GraphEdge} edge @returns {Point[]} */
  direct(edge) {
    const [a, b] = this.endsOf(edge).map(boxOf);
    return [middleOf(a), middleOf(b)];
  }

  /**
   * Whether a held route is the line that {@link direct} drew. What a snapshot
   * says about it is not enough.
   * @param {GraphEdge} edge
   * @param {HeldRoute} held
   */
  isDirect(edge, held) {
    if (!held.direct || !this.exact.length || held.points.length !== 2) return false;
    if (edge.from === edge.to) return false;
    const line = [middleOf(held.from), middleOf(held.to)];
    return held.points.every((p, i) => p.every((v, axis) => isClose(v, line[i][axis])));
  }

  /**
   * @param {GraphEdge} edge
   * @param {Box | null} at Earlier box of the label.
   * @param {Router} router
   */
  setLabels(edge, at, router) {
    const size = labelSize(edge);
    const pts = edge.points;
    edge.labelBox = edge.fromLabelBox = edge.toLabelBox = null;
    if (size) {
      let box = at;
      if (!box) {
        const spots = alongPolyline(pts, size[0], size[1]);
        if (isLoop(edge)) spots.unshift({ ...loopLabel(pts, size[0], size[1]), penalty: 0 });
        box = spots.find((s) => !isOnNode(s, router.leaves)) ?? spots[0];
      }
      edge.labelBox = { x: box.x, y: box.y, width: size[0], height: size[1] };
    }
    for (const which of /** @type {const} */ (["from", "to"])) {
      const text = edge.data[`${which}LabelLayout`];
      if (!text || !edge[`${which}Label`]) continue;
      const [tip, next] = which === "from" ? pts : [pts[pts.length - 1], pts[pts.length - 2]];
      const [b] = nearEnd(tip, next, text.width + 4, text.height);
      edge[`${which}LabelBox`] = { x: b.x, y: b.y, width: b.w, height: b.h };
    }
  }

  /**
   * Titles stay where they are unless a new line runs through one.
   * @param {Set<GraphEdge>} isNew
   */
  settleTitles(isNew) {
    for (const g of this.nodes) {
      const own = g.data.titleBox;
      if (!g.container || !own) continue;
      const { boxes, fixed } = titleCandidates(g);
      if (fixed) continue;
      if (this.exact.length && this.work.left < isNew.size) return;
      this.work.spend(isNew.size);
      const crossings = (
        /** @type {{ dx: number, dy: number, w: number, h: number }} */ t,
        /** @type {Iterable<GraphEdge>} */ edges,
      ) => {
        const box = { x: g.x + t.dx, y: g.y + t.dy, w: t.w, h: t.h };
        let count = 0;
        for (const e of edges)
          if (e.points.some((p, i) => i > 0 && segmentInBox(e.points[i - 1], p, box) > 0.5))
            count++;
        return count;
      };
      if (!crossings(own, this.isChanged(g) ? this.model.edges : isNew)) continue;
      let best = g.data.title;
      let least = Infinity;
      boxes.forEach((box, i) => {
        const n = crossings(box, this.model.edges);
        if (n < least) [best, least] = [i, n];
      });
      g.data.title = best;
      g.data.titleBox = boxes[best];
    }
  }

  setBounds() {
    let box = null;
    for (const n of this.nodes) box = box ? unionBox(box, boxOf(n)) : boxOf(n);
    this.model.width = box?.w ?? 0;
    this.model.height = box?.h ?? 0;
  }
}

/** Box of a part until it is arranged. @type {Box} */
const NO_BOX = Object.freeze({ x: 0, y: 0, w: 0, h: 0 });

/** @param {GraphNode} n @param {Box} b */
function setBox(n, b) {
  n.x = b.x;
  n.y = b.y;
  n.width = b.w;
  n.height = b.h;
}

/** @param {number} a @param {number} b */
const isClose = (a, b) => Math.abs(a - b) < 0.01;

/** @param {GraphNode} n @param {HeldNode} held */
const isSameSize = (n, held) =>
  isClose(n.width, held.width ?? NaN) && isClose(n.height, held.height ?? NaN);

/** @param {Box} b @returns {Point} */
const middleOf = (b) => [b.x + b.w / 2, b.y + b.h / 2];

/** Free space between two boxes, negative when they overlap. @param {Box} a @param {Box} b */
const gapBetween = (a, b) => Math.max(...gapsBetween(a, b));

/**
 * Whether a label would cover a node.
 * @param {Box} label
 * @param {SpatialIndex<GraphNode>} nodes
 * @param {Set<GraphNode>} [only]
 */
const isOnNode = (label, nodes, only) =>
  nodes.query(label).some((n) => (!only || only.has(n)) && gapBetween(boxOf(n), label) < 0);

/** How far `b` has to move until it touches `a` from outside. @param {Box} a @param {Box} b @param {number} dir */
const depth = (a, b, dir) =>
  [a.x + a.w - b.x, a.y + a.h - b.y, b.x + b.w - a.x, b.y + b.h - a.y][dir];

/** @param {Box} b @param {number} axis @param {number} d @returns {Box} */
const shifted = (b, axis, d) => (axis === 0 ? { ...b, x: b.x + d } : { ...b, y: b.y + d });

/** The box together with the way that it moves. @param {Box} b @param {number} axis @param {number} d */
const swept = (b, axis, d) => unionBox(b, shifted(b, axis, d));

/** Size of the box of an edge label. @param {GraphEdge} edge @returns {[number, number] | null} */
export function labelSize(edge) {
  const laid = edge.label ? edge.data.labelLayout : null;
  return laid && [laid.width + 8 + (edge.data.labelArrow ? 14 : 0), laid.height + 2];
}

/** @param {Box | null} box @param {[number, number]} size */
const isSize = (box, [w, h]) => !!box && Math.abs(box.w - w) < 0.5 && Math.abs(box.h - h) < 0.5;

/**
 * Space that a straight edge needs for a head and its labels, by axis.
 * @param {GraphEdge} edge
 * @returns {[number, number]}
 */
function roomOf(edge) {
  const room = HEAD_ROOM + 10;
  const label = labelSize(edge);
  /** @type {[number, number]} */
  const out = label ? [room + label[0] + LABEL_GAP, room + label[1] + LABEL_GAP] : [room, room];
  for (const which of /** @type {const} */ (["from", "to"])) {
    const text = edge[`${which}Label`] && edge.data[`${which}LabelLayout`];
    if (!text) continue;
    out[0] += text.width + LABEL_GAP;
    out[1] += text.height + LABEL_GAP;
  }
  return out;
}

/**
 * What it costs that a part at `box` leaves too little room for the heads and
 * labels of its connections.
 * @param {Link[]} links
 * @param {Part} part
 * @param {Box} box
 */
function squeeze(links, part, box) {
  let cost = 0;
  for (const { inner, outer, room } of links) {
    const x = inner.x + box.x - part.box.x;
    const y = inner.y + box.y - part.box.y;
    const dx = Math.max(x - outer.x - outer.width, outer.x - x - inner.width);
    const dy = Math.max(y - outer.y - outer.height, outer.y - y - inner.height);
    const missing = Math.min(room[0] - dx, room[1] - dy);
    if (missing > 0) cost += 40 + 2 * missing;
  }
  return cost;
}

/** @param {number[]} values @param {(v: number) => number} cost */
function cheapest(values, cost) {
  let best = values[0];
  for (const v of values) if (cost(v) < cost(best)) best = v;
  return best;
}

/**
 * Whether a node got a tab and the end of a route would be beside it.
 * @param {GraphNode} node
 * @param {Box} old Box of the node that the route belongs to.
 * @param {Point} p
 * @param {Point} shift
 */
function isBesideTab(node, old, p, shift) {
  if (!hasTab(node) || (isClose(old.w, node.width) && isClose(old.h, node.height))) return false;
  const isRight = isClose(p[0] + shift[0], node.x + node.width);
  return isRight && p[1] + shift[1] < slideRange(node, 1, true)[0];
}

/**
 * How far the end of a route moves with its node.
 * @param {GraphNode} node
 * @param {Box} old
 * @param {Point} p
 * @returns {Point | null} null when the end does not belong to the node.
 */
function endShift(node, old, p) {
  const now = boxOf(node);
  const inside =
    p[0] > old.x - 1.5 &&
    p[0] < old.x + old.w + 1.5 &&
    p[1] > old.y - 1.5 &&
    p[1] < old.y + old.h + 1.5;
  if (!inside) return null;
  if (now.x === old.x && now.y === old.y && now.w === old.w && now.h === old.h) return [0, 0];
  const near = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) < 1.5;
  /** @type {Point} */
  const d = [now.x - old.x, now.y - old.y];
  if (now.w === old.w && now.h === old.h) return d;
  const [left, right] = [near(p[0], old.x), near(p[0], old.x + old.w)];
  const [top, bottom] = [near(p[1], old.y), near(p[1], old.y + old.h)];
  if (!left && !right && !top && !bottom) return null;
  const axis = top || bottom ? 0 : 1;
  if (bottom) d[1] += now.h - old.h;
  if (axis === 1 && right) d[0] += now.w - old.w;
  const [lo, hi] = slideRange(node, axis);
  const at = p[axis] + d[axis];
  // The end may have been closer to a corner than new ends would be.
  if (at < lo || at > hi) {
    const [from, size] = axis === 0 ? [now.x, now.w] : [now.y, now.h];
    if (at < from + 4 || at > from + size - 4) d[axis] += Math.min(hi, Math.max(lo, at)) - at;
  }
  return d;
}

/**
 * Follow the ends of a route: the first and last segment move along, their
 * neighbours get longer or shorter.
 * @param {Point[]} points
 * @param {Point} from
 * @param {Point} to
 * @returns {Point[] | null} null when the shape of the route would change.
 */
function stretch(points, from, to) {
  /** @type {Point[]} */
  const pts = points.map((p) => [p[0], p[1]]);
  const n = pts.length;
  if (from[0] === to[0] && from[1] === to[1])
    return pts.map((p) => [p[0] + from[0], p[1] + from[1]]);
  /** @param {number} end @param {number} next @param {Point} d */
  const follow = (end, next, d) => {
    const axis = points[end][0] === points[next][0] ? 0 : 1;
    if (points[end][axis] !== points[next][axis]) return false;
    pts[end][0] += d[0];
    pts[end][1] += d[1];
    pts[next][axis] += d[axis];
    return true;
  };
  if (n < 3) {
    // A straight line only gets longer or shorter.
    const axis = points[0][0] === points[1][0] ? 0 : 1;
    if (points[0][axis] !== points[1][axis] || from[axis] !== to[axis]) return null;
    pts[0] = [pts[0][0] + from[0], pts[0][1] + from[1]];
    pts[1] = [pts[1][0] + to[0], pts[1][1] + to[1]];
  } else if (!follow(0, 1, from) || !follow(n - 1, n - 2, to)) return null;
  for (let i = 1; i < n; i++) {
    for (const axis of [0, 1]) {
      const was = points[i][axis] - points[i - 1][axis];
      const now = pts[i][axis] - pts[i - 1][axis];
      if (was === 0 ? now !== 0 : Math.sign(was) !== Math.sign(now)) return null;
      // Short segments look like mistakes, and heads need room at the ends.
      const least = i === 1 || i === n - 1 ? 30 : 10;
      if (was !== 0 && Math.abs(now) < Math.min(least, Math.abs(was))) return null;
    }
  }
  return pts;
}
