/**
 * Plain JSON snapshot of a graph layout. A host stores it and passes it to the
 * next render, so it is untrusted when it comes back.
 * @module model/layout_snapshot
 */

import { SNAPSHOT_LIMITS } from "../core/limits.mjs";
import { segmentInBox } from "../layout/labels.mjs";
import { identifyGraph } from "./identity.mjs";
import { openTables } from "./collapsed_layout.mjs";
import { Invalid, box, coordinate, has, own, point, preview, record } from "./snapshot_values.mjs";

/** @typedef {import("./graph.mjs").GraphModel} GraphModel */
/** @typedef {import("./graph.mjs").GraphNode} GraphNode */
/** @typedef {import("./graph.mjs").GraphEdge} GraphEdge */

/**
 * Box of a node or group and the group that holds it.
 * @typedef {object} NodeGeometry
 * @property {number} x Left edge in layout coordinates.
 * @property {number} y Top edge in layout coordinates.
 * @property {number} width
 * @property {number} height
 * @property {string | null} parent ID of the group around it.
 */

/**
 * @typedef {NodeGeometry & { title: number, titleWidth: number, titleHeight: number }} GroupGeometry
 *   `title` is the number of the title position. The other two are the space that the title needs.
 */

/**
 * @typedef {object} EdgeGeometry
 * @property {string} from ID of the node or group where the edge starts.
 * @property {string} to
 * @property {[number, number][]} points
 * @property {{ x: number, y: number, width: number, height: number }} [label] Box of the label.
 * @property {true} [direct] No way around the nodes was found, so the line goes straight through them.
 */

/**
 * Geometry of a rendered graph by public ID. Add `origin` to get scene
 * coordinates.
 * @typedef {object} LayoutSnapshot
 * @property {1} version
 * @property {"TB" | "LR"} direction
 * @property {{ x: number, y: number }} origin
 * @property {Record<string, NodeGeometry>} nodes
 * @property {Record<string, GroupGeometry>} groups
 * @property {Record<string, EdgeGeometry>} edges
 * @property {Record<string, import("./collapsed_layout.mjs").CollapsedLayout>} [collapsed]
 *   What collapsed groups hide, for the render that expands them. Only there when a group is collapsed.
 * @public
 */

const VERSION = 1;

/**
 * @param {GraphModel} model Laid-out model.
 * @param {{ x: number, y: number }} origin Scene position of the layout's 0,0.
 * @returns {LayoutSnapshot}
 */
export function snapshotLayout(model, origin) {
  const ids = identifyGraph(model);
  const idOf = (/** @type {string} */ id) => /** @type {any} */ (ids.nodes.get(id)).element.id;
  /** @type {[string, NodeGeometry][]} */
  const nodes = [];
  /** @type {[string, GroupGeometry][]} */
  const groups = [];
  for (const n of model.nodes.values()) {
    if (n.removed) continue;
    const { x, y, width, height } = n;
    const parent = n.parent ? idOf(n.parent.id) : null;
    if (n.container) {
      const { minWidth: titleWidth, headerHeight: titleHeight } = n.data.geo;
      const title = n.data.title ?? 0;
      groups.push([idOf(n.id), { x, y, width, height, parent, title, titleWidth, titleHeight }]);
    } else nodes.push([idOf(n.id), { x, y, width, height, parent }]);
  }
  /** @type {[string, EdgeGeometry][]} */
  const edges = [];
  for (const e of model.edges) {
    const id = ids.edges.get(e.id)?.element.id;
    if (id === undefined || e.hidden || e.points.length < 2) continue;
    /** @type {EdgeGeometry} */
    const edge = { from: idOf(e.from), to: idOf(e.to), points: e.points.map(([x, y]) => [x, y]) };
    if (e.labelBox) edge.label = { ...e.labelBox };
    if (e.data.direct) edge.direct = true;
    edges.push([id, edge]);
  }
  // `fromEntries` defines own properties, also for a node called `__proto__`.
  return {
    version: VERSION,
    direction: model.direction,
    origin: { x: origin.x, y: origin.y },
    nodes: Object.fromEntries(nodes),
    groups: Object.fromEntries(groups),
    edges: Object.fromEntries(edges),
    ...(model.hiddenLayouts && { collapsed: model.hiddenLayouts }),
  };
}

/**
 * Read a snapshot for the elements that `model` has. Only their IDs are looked
 * up, so other content costs nothing. One bad value rejects the snapshot.
 * @param {unknown} value
 * @param {GraphModel} model
 * @returns {{
 *   problem: string | null,
 *   origin: { x: number, y: number },
 *   nodes: Map<GraphNode, import("../diagrams/graph/arrange.mjs").HeldNode>,
 *   routes: Map<GraphEdge, import("../diagrams/graph/arrange.mjs").HeldRoute>,
 *   hidden: GraphModel["hiddenLayouts"],
 *   isReduced: boolean,
 * }} `hidden` belongs into the next snapshot. `isReduced`: it has elements that the diagram does not have.
 */
export function readLayout(value, model) {
  /** @type {ReturnType<typeof readLayout>} */
  const out = {
    problem: null,
    origin: { x: 0, y: 0 },
    nodes: new Map(),
    routes: new Map(),
    hidden: null,
    isReduced: false,
  };
  try {
    const root = record(value, "it");
    const version = own(root, "version");
    if (version !== VERSION) throw new Invalid(`version ${preview(version)} is not supported`);
    if (own(root, "direction") !== model.direction)
      throw new Invalid("the diagram has another direction");
    const origin = record(own(root, "origin"), "origin");
    out.origin = { x: coordinate(origin, "x", "origin"), y: coordinate(origin, "y", "origin") };
    readNodes(root, model, out);
  } catch (err) {
    if (!(err instanceof Invalid)) throw err;
    out.problem = err.message;
  }
  return out;
}

/**
 * Whether the route of an edge from a node to itself is a loop beside the node.
 * @param {[number, number][]} points
 * @param {import("../layout/labels.mjs").Box} box
 */
export function isLoopBeside(points, { x, y, w, h }) {
  const isFlat = [0, 1].some((axis) => {
    const all = points.map((p) => p[axis]);
    return Math.max(...all) - Math.min(...all) < 1;
  });
  const inside = { x: x + 1.5, y: y + 1.5, w: w - 3, h: h - 3 };
  return !isFlat && points.every((p, i) => !i || segmentInBox(points[i - 1], p, inside) <= 0.5);
}

/**
 * @param {object} root
 * @param {GraphModel} model
 * @param {ReturnType<typeof readLayout>} out
 */
function readNodes(root, model, out) {
  const ids = identifyGraph(model);
  const tables = openTables(
    {
      nodes: record(own(root, "nodes"), "nodes"),
      groups: record(own(root, "groups"), "groups"),
      edges: record(own(root, "edges"), "edges"),
      collapsed: own(root, "collapsed"),
    },
    model,
    ids,
  );
  const { edges } = tables;
  out.hidden = tables.hidden;
  const idOf = (/** @type {GraphNode} */ n) => /** @type {any} */ (ids.nodes.get(n.id)).element.id;
  const present = new Set([...ids.nodes.values()].map((i) => i.element.id));

  // A node that moved to another group gets a new place. Drawing a new group
  // around nodes, or removing their group, leaves them where they are, so only
  // groups that exist before and after count.
  const groupsNow = (/** @type {GraphNode} */ n) => {
    const list = [];
    for (let p = n.parent; p; p = p.parent) {
      const id = idOf(p);
      if (has(tables.nodes, id) || has(tables.groups, id)) list.push(id);
    }
    return list;
  };
  const groupsBefore = (/** @type {object} */ item, /** @type {string} */ where) => {
    const list = [];
    let steps = 0;
    for (let p = own(item, "parent") ?? null; p !== null;) {
      if (typeof p !== "string" || steps++ > SNAPSHOT_LIMITS.maxDepth)
        throw new Invalid(`${where} has an invalid parent`);
      if (present.has(p)) list.push(p);
      const group = own(tables.groups, p);
      p = group === undefined ? null : (own(record(group, where), "parent") ?? null);
    }
    return list;
  };

  /** @type {Map<string, import("../layout/labels.mjs").Box>} */
  const boxes = new Map();
  for (const n of model.nodes.values()) {
    if (n.removed) continue;
    const id = idOf(n);
    // A group can become a node and the other way round.
    const table = has(tables.nodes, id) ? "nodes" : "groups";
    const entry = own(tables[table], id);
    if (entry === undefined) continue;
    const where = `${table} entry ${preview(id)}`;
    const item = record(entry, where);
    const title = own(item, "title");
    const { x, y, w: width, h: height } = box(item, where);
    boxes.set(id, { x, y, w: width, h: height });
    const before = groupsBefore(item, where);
    const now = groupsNow(n);
    if (before.length !== now.length || before.some((g, i) => g !== now[i])) continue;
    const isGroup = table === "groups";
    // It was a node before, such as a collapsed group without an arrangement.
    const node = tables.expanded.get(id) ?? (!isGroup && n.container ? { x, y } : null);
    out.nodes.set(n, {
      x,
      y,
      width,
      height,
      ...(node && { node }),
      ...((node || tables.fresh.has(id)) && { fresh: true }),
      ...(isGroup && Number.isInteger(title) && title >= 0 && title < 3 ? { title } : {}),
      ...(isGroup
        ? {
            titleWidth: coordinate(item, "titleWidth", where, 0),
            titleHeight: coordinate(item, "titleHeight", where, 0),
          }
        : {}),
    });
  }
  for (const e of model.edges) {
    const identity = ids.edges.get(e.id);
    if (!identity) continue;
    const { id, from, to } = identity.element;
    const entry = own(edges, id);
    if (entry === undefined) continue;
    const where = `edges entry ${preview(id)}`;
    const item = record(entry, where);
    if (own(item, "from") !== from || own(item, "to") !== to) continue;
    const fromBox = boxes.get(/** @type {string} */ (from));
    const toBox = boxes.get(/** @type {string} */ (to));
    if (!fromBox || !toBox) continue;
    const points = own(item, "points");
    if (!Array.isArray(points) || points.length < 2 || points.length > SNAPSHOT_LIMITS.maxPoints)
      throw new Invalid(`${where} has no usable route`);
    const label = own(item, "label");
    const route = Array.from(points, (p) => point(p, where));
    const ends = tables.ends.get(e.id) ?? { from: fromBox, to: toBox };
    // Earlier versions stored a line without a length for an edge from a node to itself.
    if (e.from === e.to && !isLoopBeside(route, ends.from)) continue;
    out.routes.set(e, {
      points: route,
      label: label === undefined || label === null ? null : box(record(label, where), where),
      ...ends,
      ...(own(item, "direct") === true && { direct: true }),
    });
  }
  const [nodeCount, groupCount, edgeCount] = ["nodes", "groups", "edges"].map(
    (name) => Object.keys(record(own(root, name), name)).length,
  );
  out.isReduced = nodeCount + groupCount > out.nodes.size || edgeCount > out.routes.size;
}
