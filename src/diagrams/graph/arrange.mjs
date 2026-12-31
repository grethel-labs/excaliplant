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
import { Obstacles, alongPolyline, nearEnd, segmentInBox } from "../../layout/labels.mjs";
import { SpatialIndex } from "../../layout/spatial.mjs";
import {
  GROUP_PADDING,
  HEAD_ROOM,
  groupMinimum,
  groupTop,
  slideRange,
  titleCandidates,
} from "./route.mjs";
import { Router, boxOf, encloses, inflate, unionBox } from "./router.mjs";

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
 * @property {boolean} [exact] Chosen by a person: never moves, may overlap other
 *   exact nodes, and does not stretch its group. An exact group keeps its upper
 *   left corner; the caller moves its content along.
 */

/**
 * Route that an edge should keep while its ends allow it.
 * @typedef {object} HeldRoute
 * @property {Point[]} points
 * @property {Point | null} label Upper left corner of the label.
 * @property {Box} from Box of the start node that the route belongs to.
 * @property {Box} to
 */

/**
 * @typedef {object} ArrangeInput
 * @property {Map<GraphNode, HeldNode>} nodes Every other node and group is free.
 * @property {Map<GraphEdge, HeldRoute>} routes Every other edge gets a new route.
 * @property {(nodes: Map<string, GraphNode>, edges: GraphEdge[]) => Promise<void>} layoutPart
 *   Regular layout of some nodes with the edges between them, at any position.
 * @property {number} nodeSpacing
 * @property {number} layerSpacing
 * @property {number} [maxWork]
 */

/** New nodes that move as one. @typedef {{ roots: GraphNode[], nodes: Set<GraphNode>, box: Box }} Part */
/**
 * Connection of a part to a node that is already placed.
 * @typedef {object} Link
 * @property {GraphNode} inner
 * @property {GraphNode} outer
 * @property {boolean} after The part comes after the outer node in the flow.
 * @property {boolean} beside It belongs next to the outer node: notes, and connections in both directions.
 * @property {number} gap Distance of the two along the flow.
 * @property {[number, number]} room Space for a head and a label between the two, by axis.
 */

/** Nearby siblings that offer positions to a new part. */
const NEAREST = 24;
const MAX_STOPS = 60;
/** What covering an existing route costs, in pixels of distance. */
const COVERED_ROUTE = 150;
const WRONG_WAY = 80;
const JOG = 40;
/** Neighbours that are still this far apart need not move. Those that do get the regular distance. */
const CLOSE = 24;
/** Pushing a neighbour away, and per pixel and node that moves. */
const PUSH = 150;
const PUSH_DISTANCE = 3;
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
    /** @type {SpatialIndex<GraphEdge>} */
    this.lines = new SpatialIndex();
    this.exact = this.nodes.filter((n) => this.held.get(n)?.exact);
  }

  async run() {
    this.takeHeld();
    await this.collectParts();
    this.settle(null);
    this.checkSize();
    this.routeEdges();
    this.setBounds();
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
        const [w, height] = groupMinimum(n);
        n.width = Math.max(w, h.width ?? 0);
        n.height = Math.max(height, h.height ?? 0);
      }
      n.x = h.x;
      n.y = h.y;
      if (h.width !== undefined && h.height !== undefined)
        this.before.set(n, { x: h.x, y: h.y, w: h.width, h: h.height });
      this.placed.add(n);
      if (n.container) this.open.add(n);
      for (let p = n.parent; p && !this.open.has(p); p = p.parent) this.open.add(p);
    }
    if (!this.placed.size) throw new GiveUp("no node of this diagram is in it");
    for (const [e, r] of this.input.routes) {
      const l = e.label && r.label && e.data.labelLayout;
      if (l) this.lines.add({ x: r.label[0], y: r.label[1], w: l.width, h: l.height }, e);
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
          label: l ? [l.x, l.y] : null,
          from: boxOf(from),
          to: boxOf(to),
        });
      }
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
    if (parent && this.held.get(parent)?.exact) {
      const { x, y } = this.inner(parent);
      // The group cannot grow towards what lies before its corner.
      for (const c of items)
        if ((c.x < parent.x || c.y < parent.y) && !this.held.get(c)?.exact)
          this.shift(c, Math.max(0, x - c.x), Math.max(0, y - c.y));
    }
    this.separate(parent, items);
    const parts = this.parts.get(parent) ?? [];
    if (parts.length) {
      /** @type {SpatialIndex<Box>} */
      const taken = new SpatialIndex();
      for (const b of [...items, ...this.strays(parent)].map(boxOf)) taken.add(b, b);
      const linked = parts.map((part) => ({ part, links: this.linksOf(part) }));
      for (const { part } of linked.filter((p) => p.links.length))
        this.place(parent, part, items, taken);
      for (const { part } of linked.filter((p) => !p.links.length))
        this.place(parent, part, items, taken);
    }
    if (parent) this.fit(parent);
  }

  /** Exact nodes that belong elsewhere but can lie in the way. @param {GraphNode | null} parent */
  strays(parent) {
    return this.exact.filter((n) => !n.container && n.parent && n.parent !== parent);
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
      const need = this.outer(group, children.map(boxOf).reduce(unionBox));
      const old = children.flatMap((c) => this.before.get(c) ?? []);
      if (old.length) this.before.set(group, old.reduce(unionBox));
      const [w, h] = groupMinimum(group);
      setBox(group, { ...need, w: Math.max(need.w, w), h: Math.max(need.h, h) });
      return;
    }
    const own = boxOf(group);
    let all = own;
    for (const c of children) {
      if (this.held.get(c)?.exact) continue;
      // What did not change may keep a smaller distance to the border.
      all = unionBox(all, this.isChanged(c) ? this.outer(group, boxOf(c)) : boxOf(c));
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
  isChanged(n) {
    const b = this.before.get(n);
    return !b || b.x !== n.x || b.y !== n.y || b.w !== n.width || b.h !== n.height;
  }

  /**
   * Distance two siblings must have. Those that did not change may stay as
   * close as they are, and others need not get further apart than they were.
   * @param {GraphNode} a
   * @param {GraphNode} b
   */
  distance(a, b) {
    if (this.held.get(a)?.exact && this.held.get(b)?.exact) return -Infinity;
    return this.isChanged(a) || this.isChanged(b) ? this.distanceIfMoved(a, b) : 0;
  }

  /** The same when one of the two is about to move. @param {GraphNode} a @param {GraphNode} b */
  distanceIfMoved(a, b) {
    const [p, q] = [this.before.get(a), this.before.get(b)];
    const earlier = p && q ? gapBetween(p, q) : this.gap;
    return earlier > 0 ? Math.min(this.gap, earlier) : this.gap;
  }

  /**
   * Move siblings apart that came too close, as little as possible.
   * @param {GraphNode | null} parent
   * @param {GraphNode[]} items
   */
  separate(parent, items) {
    const strays = this.strays(parent).filter((s) =>
      items.some((n) => !n.container && gapBetween(boxOf(s), boxOf(n)) < 0),
    );
    const all = strays.length ? [...items, ...strays] : items;
    const isExact = (/** @type {GraphNode} */ n) => !!this.held.get(n)?.exact;
    /** @type {Set<GraphNode>} */
    const queue = new Set(all.filter(isExact));
    for (const n of items) if (this.isChanged(n)) queue.add(n);
    /** @type {SpatialIndex<GraphNode>} */
    const near = new SpatialIndex();
    for (const n of items) near.add(boxOf(n), n);
    for (const n of items)
      if (near.query(boxOf(n)).some((o) => o !== n && gapBetween(boxOf(o), boxOf(n)) < -0.01))
        queue.add(n);

    for (const a of queue) {
      for (let round = 0; ; round++) {
        this.work.spend(all.length);
        const hits = all.filter((b) => b !== a && this.tooClose(a, b));
        if (!hits.length) break;
        if (round > all.length) throw new GiveUp("the nodes cannot be kept apart");
        // What cannot move pushes the other one.
        const fixed = isExact(a) ? undefined : hits.find(isExact);
        const [pusher, target] = fixed ? [fixed, a] : [a, hits[0]];
        let best = null;
        for (const dirs of [this.sidesOf(pusher, target), SIDES]) {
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

  /** @param {GraphNode} a @param {GraphNode} b */
  tooClose(a, b) {
    const gap = gapBetween(boxOf(a), boxOf(b));
    if (gap >= CLOSE) return false;
    // A stray lies on top of these nodes on purpose, only nodes make way for it.
    if (a.parent !== b.parent && (a.container || b.container)) return false;
    return gap < this.distance(a, b) - 0.01;
  }

  /**
   * Push `target` away from `pusher` in one direction, and whatever it hits.
   * @param {GraphNode | null} parent
   * @param {GraphNode[]} items
   * @param {GraphNode} pusher
   * @param {GraphNode} target
   * @param {number} dir One of {@link Arrangement#sidesOf}.
   * @returns {{ moves: Map<GraphNode, number>, axis: number, cost: number } | null}
   */
  push(parent, items, pusher, target, dir) {
    const axis = dir % 2;
    const sign = dir < 2 ? 1 : -1;
    /** @type {Map<GraphNode, number>} */
    const moves = new Map();
    const boxAt = (/** @type {GraphNode} */ n) => {
      const b = boxOf(n);
      const d = moves.get(n) ?? 0;
      return axis === 0 ? { ...b, x: b.x + d } : { ...b, y: b.y + d };
    };
    /** Distance `b` has to move to be clear of `a`. @param {GraphNode} a @param {GraphNode} b */
    const clearance = (a, b) => {
      const [p, q] = [boxAt(a), boxAt(b)];
      const need = this.distanceIfMoved(a, b);
      const [lo, size] = axis === 0 ? [p.x, p.w] : [p.y, p.h];
      const [at, own] = axis === 0 ? [q.x, q.w] : [q.y, q.h];
      return sign > 0 ? lo + size + need - at : at + own + need - lo;
    };
    const queue = [pusher];
    for (let i = 0; i < queue.length; i++) {
      const a = queue[i];
      this.work.spend(items.length);
      for (const b of i === 0 ? [target] : items) {
        if (b === a || b === pusher) continue;
        const [p, q] = [boxAt(a), boxAt(b)];
        if (i > 0 && gapBetween(p, q) >= Math.min(CLOSE, this.distanceIfMoved(a, b)) - 0.01)
          continue;
        if (i > 0 && a.parent !== b.parent && (a.container || b.container)) continue;
        if (this.held.get(b)?.exact) {
          // Jump over what cannot move.
          const d = clearance(b, a);
          if (!(d > 0)) continue;
          moves.set(a, (moves.get(a) ?? 0) + sign * d);
          queue.push(a);
          continue;
        }
        const d = clearance(a, b);
        if (!(d > 0)) continue;
        moves.set(b, (moves.get(b) ?? 0) + sign * d);
        queue.push(b);
      }
    }
    let cost = 0;
    const area = parent ? boxOf(parent) : null;
    const exactParent = parent && this.held.get(parent)?.exact;
    let grown = 0;
    for (const [n, d] of moves) {
      // Few nodes that move far are better than many that move a little.
      cost += (Math.abs(d) + 60) * this.weight(n);
      if (!area || !parent) continue;
      const b = this.outer(parent, boxAt(n));
      if (exactParent && (b.x < area.x - 0.01 || b.y < area.y - 0.01)) return null;
      const out =
        axis === 0
          ? Math.max(area.x - b.x, b.x + b.w - area.x - area.w)
          : Math.max(area.y - b.y, b.y + b.h - area.y - area.h);
      grown = Math.max(grown, out);
    }
    return { moves, axis, cost: cost + 2 * grown };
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
      if (n !== node && this.held.get(n)?.exact) continue;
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
        const l = e.label ? e.data.labelLayout : null;
        const [w, h] = l ? [l.width + 12, l.height + 12] : [0, 0];
        links.push({
          inner,
          outer,
          after: (to === inner) !== !!e.data.reversed,
          beside: !!e.data.note,
          gap: this.input.layerSpacing + (this.lr ? w : h),
          room: [HEAD_ROOM + 10 + w, HEAD_ROOM + 10 + h],
        });
      }
    }
    for (const a of links)
      if (links.some((b) => b.inner === a.inner && b.outer === a.outer && b.after !== a.after))
        a.beside = true;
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
    if (!taken.entries.length) at = area ? [area.x, area.y] : this.beside(links, size);
    else {
      const axes = [0, 1].map((axis) => this.axisCost(axis, part, links, items));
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
   * @returns {{ cost: (v: number) => number, wanted: number[] }}
   */
  axisCost(axis, part, links, items) {
    const flow = axis === (this.lr ? 0 : 1);
    const lo = (/** @type {Box} */ b) => (axis === 0 ? b.x : b.y);
    const len = (/** @type {Box} */ b) => (axis === 0 ? b.w : b.h);
    if (!links.length) {
      // Next to the node before it in the source, as the regular layout would.
      const own = this.indexOf(part.roots[0]);
      const earlier = items.filter((n) => this.indexOf(n) < own);
      const last = boxOf(earlier[earlier.length - 1] ?? items[items.length - 1]);
      const want = flow ? lo(last) : lo(last) + len(last) + this.gap;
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
          costs.push((v) => Math.min(...sides.map((s, i) => Math.abs(v - s) + 15 * i)));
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
        costs.push((v) => {
          // Nodes that hardly overlap would be connected by a line with a tiny jog.
          const at = v + offset;
          const shared = Math.min(at + own, lo(outer) + len(outer)) - Math.max(at, lo(outer));
          return 0.6 * Math.abs(v - middle) + (Math.abs(shared) < 24 ? JOG : 0);
        });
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
      if (!this.placed.has(other) || !!e.data.note !== link.beside) continue;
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
      if (back > 0.01 && this.held.get(g)?.exact) return Infinity;
      cost += dw + dh + back;
      for (const n of this.siblingsOf(g).query(inflate(next, this.gap))) {
        if (n === g) continue;
        const b = boxOf(n);
        const gap = gapBetween(b, next);
        if (gap >= CLOSE || gapBetween(b, own) < CLOSE - 0.01) continue;
        const far = Math.min(this.gap - gap, this.gap * 4);
        cost += PUSH + PUSH_DISTANCE * far * Math.min(6, this.weight(n));
      }
      content = next;
    }
    const all = this.bounds();
    const next = unionBox(all, content);
    return cost + 0.3 * (next.w - all.w + (next.h - all.h));
  }

  /** @param {GraphNode} group @returns {SpatialIndex<GraphNode>} */
  siblingsOf(group) {
    let index = this.siblings.get(group.parent);
    if (!index) {
      index = new SpatialIndex();
      for (const n of this.childrenOf(group.parent)) if (this.held.has(n)) index.add(boxOf(n), n);
      this.siblings.set(group.parent, index);
    }
    return index;
  }

  /** Box around everything the caller holds. */
  bounds() {
    if (!this.heldBounds) {
      let box = null;
      for (const n of this.held.keys()) box = box ? unionBox(box, boxOf(n)) : boxOf(n);
      this.heldBounds = /** @type {Box} */ (box);
    }
    return this.heldBounds;
  }

  /** Give up when the drawing became much larger than its content explains. */
  checkSize() {
    let box = null;
    let added = 0;
    for (const n of this.nodes) box = box ? unionBox(box, boxOf(n)) : boxOf(n);
    for (const list of this.parts.values())
      for (const { box: b } of list) added += (b.w + 200) * (b.h + 200);
    const all = /** @type {Box} */ (box);
    const before = this.bounds();
    if (all.w * all.h > 4 * ((before.w + 200) * (before.h + 200) + added))
      throw new GiveUp("the diagram would become much larger than with a new layout");
  }

  // Routes ------------------------------------------------------------------

  routeEdges() {
    const changed = new Set(this.nodes.filter((n) => this.isChanged(n)));
    for (const g of this.nodes) {
      if (!g.container || !g.data.geo?.blocks?.length) continue;
      const { boxes } = titleCandidates(g);
      const index = this.held.has(g) ? (this.held.get(g)?.title ?? 0) : (g.data.title ?? 0);
      g.data.title = Math.min(index, boxes.length - 1);
      g.data.titleBox = boxes[g.data.title];
    }
    const router = new Router(this.model, this.work);
    /** @type {{ edge: GraphEdge, held: HeldRoute, from: Point, to: Point }[]} */
    const moved = [];
    /** @type {{ edge: GraphEdge, length: number }[]} */
    const open = [];
    const isNew = new Set();
    const again = (/** @type {GraphEdge} */ edge) => {
      const [a, b] = this.endsOf(edge).map(boxOf);
      open.push({
        edge,
        length: Math.abs(a.x + a.w / 2 - b.x - b.w / 2) + Math.abs(a.y + a.h / 2 - b.y - b.h / 2),
      });
    };
    for (const edge of this.model.edges) {
      const [from, to] = this.endsOf(edge);
      if (!from || !to || edge.hidden) {
        edge.points = [];
        continue;
      }
      const held = this.input.routes.get(edge);
      const start = held && endShift(from, held.from, held.points[0]);
      const end = held && endShift(to, held.to, held.points[held.points.length - 1]);
      if (!held || !start || !end) again(edge);
      else if (start[0] || start[1] || end[0] || end[1])
        moved.push({ edge, held, from: start, to: end });
      else if (router.blocked(edge, held.points, changed)) again(edge);
      else {
        edge.points = held.points.map((p) => [p[0], p[1]]);
        this.setLabels(edge, held.label);
        router.add(edge);
      }
    }
    for (const { edge, held, from, to } of moved) {
      const pts = stretch(held.points, from, to);
      if (!pts || router.blocked(edge, pts, changed) || router.overlaps(pts)) {
        again(edge);
        continue;
      }
      edge.points = pts;
      const same = from[0] === to[0] && from[1] === to[1];
      this.setLabels(
        edge,
        same && held.label ? [held.label[0] + from[0], held.label[1] + from[1]] : null,
        router,
      );
      router.add(edge);
      isNew.add(edge);
    }
    // Short connections first, they have the fewest alternatives.
    open.sort((a, b) => a.length - b.length);
    for (const { edge } of open) {
      const pts = router.route(edge) ?? (this.exact.length ? this.direct(edge) : null);
      if (!pts) throw new GiveUp("a connection has no free way between the nodes");
      edge.points = pts;
      this.setLabels(edge, null, router);
      router.add(edge);
      isNew.add(edge);
    }
    for (const edge of this.model.edges) {
      const l = edge.labelBox;
      if (!l || isNew.has(edge)) continue;
      const box = { x: l.x, y: l.y, w: l.width, h: l.height };
      const covers = (/** @type {GraphNode} */ n) =>
        changed.has(n) && gapBetween(boxOf(n), box) < 0;
      if (router.leaves.query(box).some(covers)) this.setLabels(edge, null, router);
    }
    this.settleTitles(isNew);
  }

  /** Nodes that people put on top of each other leave no way around. @param {GraphEdge} edge @returns {Point[]} */
  direct(edge) {
    const [a, b] = this.endsOf(edge).map(boxOf);
    return [
      [a.x + a.w / 2, a.y + a.h / 2],
      [b.x + b.w / 2, b.y + b.h / 2],
    ];
  }

  /**
   * @param {GraphEdge} edge
   * @param {Point | null} at Known position of the label.
   * @param {Router} [router] Needed to find a position.
   */
  setLabels(edge, at, router) {
    const laid = edge.data.labelLayout;
    const pts = edge.points;
    edge.labelBox = edge.fromLabelBox = edge.toLabelBox = null;
    if (edge.label && laid) {
      const width = laid.width + 8 + (edge.data.labelArrow ? 14 : 0);
      const height = laid.height + 2;
      if (!at) {
        const spots = alongPolyline(pts, width, height);
        const spot = router ? this.surroundings(router, spots).place(spots) : spots[0];
        at = [spot.x, spot.y];
      }
      edge.labelBox = { x: at[0], y: at[1], width, height };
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
   * What a label near `spots` has to avoid.
   * @param {Router} router
   * @param {Box[]} spots
   */
  surroundings(router, spots) {
    const area = spots.map(({ x, y, w, h }) => ({ x, y, w, h })).reduce(unionBox);
    const obstacles = new Obstacles();
    for (const n of router.leaves.query(area)) obstacles.addBox(boxOf(n), { weight: 3 });
    for (const { lo, hi } of router.marks.query(area))
      obstacles.addBox({ x: lo[0], y: lo[1], w: hi[0] - lo[0], h: hi[1] - lo[1] }, { weight: 2 });
    for (const { a, b } of router.lines.query(area)) obstacles.addPolyline([a, b]);
    this.work.spend(spots.length * (obstacles.boxes.length + obstacles.segments.length));
    return obstacles;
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

/** Free space between two boxes, negative when they overlap. @param {Box} a @param {Box} b */
export function gapBetween(a, b) {
  return Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);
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
