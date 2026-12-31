/**
 * The part of a layout snapshot about collapsed groups. When a group is
 * collapsed, the places of everything in it move from the tables of the snapshot
 * into an entry of `collapsed`. When it is expanded, they move back. The entry
 * keeps the coordinates of that time and the place that the collapsed node got.
 * Nothing is computed again, so nothing drifts, however often this happens.
 * @module model/collapsed_layout
 */

import { SNAPSHOT_LIMITS } from "../core/limits.mjs";
import { Invalid, box, coordinate, has, own, point, preview, record } from "./snapshot_values.mjs";

/** @typedef {import("./graph.mjs").GraphModel} GraphModel */
/** @typedef {import("./graph.mjs").GraphNode} GraphNode */
/** @typedef {import("./graph.mjs").GraphEdge} GraphEdge */
/** @typedef {import("./layout_snapshot.mjs").NodeGeometry} NodeGeometry */
/** @typedef {import("./layout_snapshot.mjs").GroupGeometry} GroupGeometry */
/** @typedef {import("./layout_snapshot.mjs").EdgeGeometry} EdgeGeometry */
/** @typedef {import("../layout/labels.mjs").Box} Box */
/** @typedef {{ x: number, y: number, width: number, height: number }} SizedBox */

/**
 * An edge of something hidden. `outer` is the box of the end that is not hidden.
 * @typedef {EdgeGeometry & { outer?: SizedBox }} HiddenEdge
 */

/**
 * What a collapsed group looked like before, by public ID. All coordinates are
 * those of that time.
 * @typedef {Omit<GroupGeometry, "parent"> & {
 *   at: { x: number, y: number },
 *   nodes: Record<string, NodeGeometry>,
 *   groups: Record<string, GroupGeometry>,
 *   edges: Record<string, HiddenEdge>,
 * }} CollapsedLayout `at` is the place of the collapsed node.
 */

/**
 * @typedef {object} Tables
 * @property {object} nodes
 * @property {object} groups
 * @property {object} edges
 * @property {Map<string, { from: Box, to: Box }>} ends Boxes that a restored route belongs to, by internal edge number.
 * @property {Record<string, CollapsedLayout> | null} hidden Entries for the next snapshot.
 * @property {Map<string, { x: number, y: number }>} expanded Where the collapsed node of each group was that is expanded now, by public ID.
 * @property {Set<string>} fresh Public IDs of what this call brought into the tables.
 */

/**
 * Bring the tables of a snapshot to the groups that are collapsed now.
 * @param {{ nodes: object, groups: object, edges: object, collapsed: unknown }} stored
 * @param {GraphModel} model Sized model.
 * @param {ReturnType<typeof import("./identity.mjs").identifyGraph>} ids
 * @returns {Tables}
 * @throws {Invalid}
 */
export function openTables({ nodes, groups, edges, collapsed }, model, ids) {
  /** @type {Tables} */
  const tables = {
    nodes,
    groups,
    edges,
    ends: new Map(),
    hidden: null,
    expanded: new Map(),
    fresh: new Set(),
  };
  const isStored = collapsed !== undefined && collapsed !== null;
  if (!isStored && !model.collapsed?.hidden.size) return tables;
  // The object of the host stays as it is.
  for (const key of /** @type {const} */ (["nodes", "groups", "edges"]))
    tables[key] = Object.assign(Object.create(null), tables[key]);
  const run = new Folding(tables, isStored ? record(collapsed, "collapsed") : {}, model, ids);
  run.expand();
  run.collapse();
  run.keep();
  return tables;
}

class Folding {
  /**
   * @param {Tables} tables
   * @param {object} entries
   * @param {GraphModel} model
   * @param {ReturnType<typeof import("./identity.mjs").identifyGraph>} ids
   */
  constructor(tables, entries, model, ids) {
    this.tables = tables;
    this.entries = entries;
    this.model = model;
    this.ids = ids;
    /** @type {Map<GraphNode, GraphNode[]>} */
    this.hidden = model.collapsed?.hidden ?? new Map();
    /** @type {Map<GraphNode, GraphNode>} */
    this.within = model.collapsed?.within ?? new Map();
    this.groups = [
      ...(model.collapsed?.groups ?? [...model.nodes.values()].filter((n) => n.container)),
    ];
    /** Public IDs of everything in the source. */
    this.known = new Set([...ids.nodes.values()].map((i) => i.element.id));
    this.knownEdges = new Set([...ids.edges.values()].map((i) => i.element.id));
    /** @type {[string, CollapsedLayout][]} */
    this.out = [];
    /**
     * Routes from groups that are expanded now to something in a group that is
     * still collapsed, with the boxes of both ends.
     * @type {[string, HiddenEdge, SizedBox, SizedBox][]}
     */
    this.waiting = [];
  }

  /** @param {GraphNode} n @returns {string} */
  idOf(n) {
    return /** @type {any} */ (this.ids.nodes.get(n.id)).element.id;
  }

  /** @param {string} id */
  isPlaced(id) {
    return has(this.tables.nodes, id) || has(this.tables.groups, id);
  }

  /** Put the content of groups back that are not collapsed any more, outer groups first. */
  expand() {
    const { nodes, groups, edges, ends, expanded, fresh } = this.tables;
    /** @type {Map<string, GraphEdge>} */
    const edgeOf = new Map();
    for (const e of this.model.edges) {
      const id = this.ids.edges.get(e.id)?.element.id;
      if (id !== undefined) edgeOf.set(id, e);
    }
    const open = this.groups
      .filter((g) => !this.hidden.has(g) && !this.within.has(g))
      .map((g) => ({ id: this.idOf(g), depth: g.depth }))
      .sort((a, b) => a.depth - b.depth);
    for (const { id } of open) {
      const raw = own(this.entries, id);
      if (raw === undefined || !has(nodes, id) || has(groups, id)) continue;
      const entry = this.read(raw, id);
      const now = record(own(nodes, id), `nodes entry ${preview(id)}`);
      const { x, y } = box(now, `nodes entry ${preview(id)}`);
      const [dx, dy] = [x - entry.at.x, y - entry.at.y];
      const moved = (/** @type {any} */ item) => ({ ...item, x: item.x + dx, y: item.y + dy });
      const { at, nodes: innerNodes, groups: innerGroups, edges: innerEdges, ...geometry } = entry;
      expanded.set(id, { x, y });
      fresh.add(id);
      delete (/** @type {any} */ (nodes)[id]);
      /** @type {any} */ (groups)[id] = { ...moved(geometry), parent: own(now, "parent") ?? null };
      for (const [from, to] of [
        [innerNodes, nodes],
        [innerGroups, groups],
      ])
        // What has another place by now, outside of the group, keeps that one.
        for (const [key, item] of Object.entries(from))
          if (!this.isPlaced(key)) {
            /** @type {any} */ (to)[key] = moved(item);
            fresh.add(key);
          }
      for (const [key, item] of Object.entries(innerEdges)) {
        const [from, to] = [item.from, item.to].map((end) =>
          end === id ? entry : (own(innerNodes, end) ?? own(innerGroups, end) ?? item.outer),
        );
        if (!from || !to) continue;
        const edge = edgeOf.get(key);
        const element = edge && this.ids.edges.get(edge.id)?.element;
        if (edge && element && item.from === element.from && item.to === element.to) {
          /** @type {any} */ (edges)[key] = item;
          ends.set(edge.id, { from: boxOf(from), to: boxOf(to) });
        }
        this.waiting.push([key, item, from, to]);
      }
    }
  }

  /** Move the content of groups that are collapsed now out of the tables. */
  collapse() {
    const { nodes, groups } = this.tables;
    /** @type {Map<GraphNode, CollapsedLayout>} */
    const taken = new Map();
    for (const [group, parts] of this.hidden) {
      const id = this.idOf(group);
      const raw = own(groups, id);
      if (raw === undefined || has(nodes, id)) continue;
      const geometry = readGroup(raw, `groups entry ${preview(id)}`);
      const inside = parts.map((n) => this.idOf(n));
      const at = placeOf(group, geometry);
      const entry = { at, ...geometry, ...this.copy(nodes, groups, inside), edges: {} };
      taken.set(group, entry);
      this.out.push([id, entry]);
    }
    this.takeEdges(taken);
    for (const [group, { at }] of taken) {
      const id = this.idOf(group);
      const parent = own(own(groups, id), "parent") ?? null;
      const { width, height } = group;
      delete (/** @type {any} */ (groups)[id]);
      /** @type {any} */ (nodes)[id] = { ...at, width, height, parent };
      this.tables.fresh.add(id);
    }
  }

  /**
   * Store the routes that end in groups that are collapsed now.
   * @param {Map<GraphNode, CollapsedLayout>} taken
   */
  takeEdges(taken) {
    if (!taken.size) return;
    const { nodes, groups, edges } = this.tables;
    /** @type {Map<string, GraphNode>} */
    const byId = new Map(this.model.nodes);
    for (const n of this.within.keys()) byId.set(n.id, n);
    /** What showed a node in the earlier drawing: itself or a group around it. @param {string} id */
    const shown = (id) => {
      for (let n = byId.get(id) ?? null; n; n = n.parent) {
        const publicId = this.idOf(n);
        if (this.isPlaced(publicId)) return { node: n, id: publicId };
      }
      return null;
    };
    /** @type {Map<GraphNode, [string, HiddenEdge][]>} */
    const lists = new Map([...taken.keys()].map((g) => [g, []]));
    const seen = new Set();
    for (const edge of this.model.collapsed?.edges ?? []) {
      const real = this.model.collapsed?.ends.get(edge.id);
      const ownId = this.model.collapsed?.ids.get(edge.id);
      const [from, to] = [real && shown(real.from), real && shown(real.to)];
      if (!from || !to || ownId === undefined) continue;
      const targets = [from, to].map(({ node }) =>
        this.hidden.has(node) ? node : this.within.get(node),
      );
      if (!targets.some((g) => g && lists.has(g))) continue;
      const isWhole = from.node.id === real?.from && to.node.id === real?.to;
      for (const id of [ownId, ...(isWhole ? [] : mergedIds(from.id, to.id))]) {
        const raw = own(edges, id);
        if (raw === undefined || seen.has(id)) continue;
        seen.add(id);
        const item = readEdge(raw, `edges entry ${preview(id)}`);
        const straight = item.from === from.id && item.to === to.id;
        if (!straight && !(item.from === to.id && item.to === from.id)) continue;
        const inner = straight ? targets : [targets[1], targets[0]];
        inner.forEach((g, end) => {
          const list = g && lists.get(g);
          if (!list || (end === 1 && inner[0] === g)) return;
          if (inner[1 - end] === g) return void list.push([id, item]);
          const outerId = end === 0 ? item.to : item.from;
          const outer = own(nodes, outerId) ?? own(groups, outerId);
          list.push([id, { ...item, outer: readBox(outer, `the entry of ${preview(outerId)}`) }]);
        });
      }
    }
    for (const [group, list] of lists)
      /** @type {CollapsedLayout} */ (taken.get(group)).edges = Object.fromEntries(list);
  }

  /** Hand on the entries of groups that stay collapsed or hidden, without what is not in the source any more. */
  keep() {
    const done = new Set(this.out.map(([id]) => id));
    for (const g of this.groups) {
      const id = this.idOf(g);
      const raw = own(this.entries, id);
      if (raw === undefined || done.has(id) || (!this.hidden.has(g) && !this.within.has(g)))
        continue;
      this.out.push([id, this.read(raw, id)]);
    }
    this.handOver();
    this.tables.hidden = this.out.length ? Object.fromEntries(this.out) : null;
  }

  /** Keep the waiting routes with the groups that hide their other end. */
  handOver() {
    if (!this.waiting.length || !this.out.length) return;
    /** @type {Map<string, CollapsedLayout>} */
    const holders = new Map();
    for (const [, entry] of this.out)
      for (const table of [entry.nodes, entry.groups])
        for (const id of Object.keys(table)) holders.set(id, entry);
    const entries = new Map(this.out);
    /** @param {string} id @param {SizedBox} box */
    const holderOf = (id, box) => {
      const holder = holders.get(id);
      if (holder) return holder;
      // A line to a collapsed group itself, if it belongs to the size from before.
      const entry = entries.get(id);
      return entry && isSame(entry, box) ? entry : undefined;
    };
    /** @type {Map<CollapsedLayout, [string, HiddenEdge][]>} */
    const added = new Map();
    const give = (
      /** @type {CollapsedLayout} */ entry,
      /** @type {string} */ key,
      /** @type {HiddenEdge} */ edge,
    ) => {
      const list = added.get(entry);
      if (list) list.push([key, edge]);
      else added.set(entry, [[key, edge]]);
    };
    for (const [key, { from, to, points, label }, start, end] of this.waiting) {
      const edge = { from, to, points, ...(label && { label }) };
      const [a, b] = [holderOf(from, start), holderOf(to, end)];
      if (a && a === b) give(a, key, edge);
      else {
        if (a) give(a, key, { ...edge, outer: sizedBox(end) });
        if (b) give(b, key, { ...edge, outer: sizedBox(start) });
      }
    }
    for (const [entry, list] of added)
      entry.edges = Object.fromEntries([...Object.entries(entry.edges), ...list]);
  }

  /**
   * Checked copy of an entry, with the parts that the source still has.
   * @param {unknown} raw
   * @param {string} id
   * @returns {CollapsedLayout}
   */
  read(raw, id) {
    const where = `collapsed entry ${preview(id)}`;
    const item = record(raw, where);
    const at = record(own(item, "at"), where);
    const [nodes, groups, edges] = ["nodes", "groups", "edges"].map((key) =>
      record(own(item, key), where),
    );
    /** @type {[string, HiddenEdge][]} */
    const list = [];
    for (const key of Object.keys(edges)) {
      const isOfSource = this.knownEdges.has(key);
      if (!isOfSource && !key.endsWith(MERGED)) continue;
      const edge = readEdge(own(edges, key), where);
      if (!this.known.has(edge.from) || !this.known.has(edge.to)) continue;
      if (isOfSource || mergedIds(edge.from, edge.to).includes(key)) list.push([key, edge]);
    }
    return {
      at: { x: coordinate(at, "x", where), y: coordinate(at, "y", where) },
      ...readGroup(item, where),
      ...this.copy(nodes, groups, [...Object.keys(nodes), ...Object.keys(groups)]),
      edges: Object.fromEntries(list),
    };
  }

  /**
   * Checked copies of some nodes and groups. One whose group is gone belongs to
   * the next group around that.
   * @param {object} nodes
   * @param {object} groups
   * @param {string[]} ids
   */
  copy(nodes, groups, ids) {
    /** @type {[string, NodeGeometry][]} */
    const outNodes = [];
    /** @type {[string, GroupGeometry][]} */
    const outGroups = [];
    for (const id of ids) {
      if (!this.known.has(id)) continue;
      const isNode = has(nodes, id);
      const raw = own(isNode ? nodes : groups, id);
      if (raw === undefined) continue;
      const where = `the entry of ${preview(id)}`;
      let parent = own(record(raw, where), "parent") ?? null;
      for (let steps = 0; parent !== null && !this.known.has(parent); steps++) {
        if (typeof parent !== "string" || steps > SNAPSHOT_LIMITS.maxDepth)
          throw new Invalid(`${where} has an invalid parent`);
        const group = own(groups, parent);
        parent = group === undefined ? null : (own(record(group, where), "parent") ?? null);
      }
      if (isNode) outNodes.push([id, { ...readBox(raw, where), parent }]);
      else outGroups.push([id, { ...readGroup(raw, where), parent }]);
    }
    return { nodes: Object.fromEntries(outNodes), groups: Object.fromEntries(outGroups) };
  }
}

/**
 * Where the collapsed node goes: to the title of the group, so that its control
 * stays about where it was.
 * @param {GraphNode} group Sized as a node.
 * @param {Omit<GroupGeometry, "parent">} before
 */
function placeOf({ shape, width }, { x, y, width: space, title }) {
  const isLeft = ["package", "folder", "frame"].includes(shape) || title === 1;
  const free = Math.round(space - width);
  return { x: isLeft ? x : x + (title === 2 ? free : Math.round(free / 2)), y };
}

/**
 * Where hidden elements will be when their group is expanded, from the corner of
 * the group, by public ID. A collapsed group inside is the place of its node.
 * @param {string} id Of a collapsed group.
 * @param {Record<string, CollapsedLayout>} entries Checked, as in `model.hiddenLayouts`.
 * @returns {Map<string, { x: number, y: number }>}
 */
export function offsetsIn(id, entries) {
  /** @type {Map<string, { x: number, y: number }>} */
  const out = new Map();
  const seen = new Set([id]);
  const pending = [{ id, x: 0, y: 0 }];
  for (const { id: group, x, y } of pending) {
    if (!has(entries, group)) continue;
    const entry = entries[group];
    for (const table of [entry.nodes, entry.groups])
      for (const [key, item] of Object.entries(table)) {
        if (seen.has(key)) continue;
        seen.add(key);
        const at = { x: x + item.x - entry.x, y: y + item.y - entry.y };
        out.set(key, at);
        const inner = own(entries, key);
        if (inner && table === entry.nodes)
          pending.push({
            id: key,
            x: at.x + inner.x - inner.at.x,
            y: at.y + inner.y - inner.at.y,
          });
      }
  }
  return out;
}

/** End of the ID of a merged line. */
const MERGED = "#merged";

/** IDs that a merged line between two nodes can have. @param {string} a @param {string} b */
const mergedIds = (a, b) =>
  ["->", "--", "<->"].flatMap((arrow) => [
    `${a}${arrow}${b}${MERGED}`,
    `${b}${arrow}${a}${MERGED}`,
  ]);

/** @param {SizedBox} box @returns {Box} */
const boxOf = ({ x, y, width, height }) => ({ x, y, w: width, h: height });

/** Only the box of a node or group. @param {SizedBox} box @returns {SizedBox} */
const sizedBox = ({ x, y, width, height }) => ({ x, y, width, height });

/** @param {SizedBox} a @param {SizedBox} b */
const isSame = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** @param {unknown} raw @param {string} where */
function readBox(raw, where) {
  const { x, y, w: width, h: height } = box(record(raw, where), where);
  return { x, y, width, height };
}

/** @param {unknown} raw @param {string} where */
function readGroup(raw, where) {
  const item = record(raw, where);
  const title = own(item, "title");
  return {
    ...readBox(item, where),
    title: title === 1 || title === 2 ? title : 0,
    titleWidth: coordinate(item, "titleWidth", where, 0),
    titleHeight: coordinate(item, "titleHeight", where, 0),
  };
}

/** @param {unknown} raw @param {string} where @returns {HiddenEdge} */
function readEdge(raw, where) {
  const item = record(raw, where);
  const [from, to, points, label, outer] = ["from", "to", "points", "label", "outer"].map((key) =>
    own(item, key),
  );
  if (typeof from !== "string" || typeof to !== "string")
    throw new Invalid(`${where} has an edge without ends`);
  if (!Array.isArray(points) || points.length < 2 || points.length > SNAPSHOT_LIMITS.maxPoints)
    throw new Invalid(`${where} has no usable route`);
  return {
    from,
    to,
    points: Array.from(points, (p) => point(p, where)),
    ...(label && { label: readBox(label, where) }),
    ...(outer && { outer: readBox(outer, where) }),
  };
}
