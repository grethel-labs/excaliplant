/**
 * Paths through the nodes, groups and edges of a scene. Works without a DOM.
 * @module browser/path_graph
 */

import { readContent } from "../draw/content.mjs";
import { sceneDocument } from "./scene_diff.mjs";

/** Longest path, in nodes or edges, and most states that one call accepts. */
export const MAX_PATH_ITEMS = 10000;

/** @typedef {import("./scene_diff.mjs").Scene} Scene */
/** @typedef {import("../draw/content.mjs").Content} Content */

/**
 * A path through a diagram, as nodes in order and optionally edges.
 * @typedef {object} PathInput
 * @property {string[]} [nodes] IDs of nodes or groups, in the order of the path.
 *   Between two of them the first edge that links them is used, in either direction.
 * @property {string[]} [edges] IDs of edges. An edge between two consecutive
 *   nodes is used there, and so chooses between parallel edges. Any other edge
 *   is highlighted with its two ends.
 * @property {Record<string, PathState>} [states] State by node, group or edge ID.
 *   An ID that names both a node and an edge applies to both.
 */

/** @typedef {"ok" | "failed" | "unknown"} PathState */

/**
 * What of a path the diagram does not have.
 * - `node`: no node or group with this ID in `id`.
 * - `edge`: no edge with this ID in `id`.
 * - `step`: both nodes exist, but no edge links `from` and `to`.
 * @typedef {{ kind: "node" | "edge", id: string } | { kind: "step", from: string, to: string }} MissingStep
 */

/**
 * @typedef {object} PathEdge
 * @property {string} id
 * @property {string} from
 * @property {string} to
 */

/**
 * An edge of the diagram, with its ends as they are when every group is
 * expanded. `drawn` is the line that shows it, which has another ID if it stands
 * for several edges. It is `null` for an edge within a collapsed group.
 * @typedef {PathEdge & { drawn: PathEdge | null }} SourceEdge
 */

/**
 * The nodes, groups and edges that a diagram has, in drawing order.
 * @typedef {object} PathIndex
 * @property {Set<string>} vertices IDs of the nodes and groups that are drawn.
 * @property {Map<string, string>} hidden The collapsed group around each node or group that is not.
 * @property {PathEdge[]} edges Lines that are drawn and whose two ends exist, each ID once.
 * @property {SourceEdge[]} source The edges behind them and those in collapsed groups, in the
 *   order of the expanded diagram. Without collapsed groups they are the same as `edges`.
 */

/** @param {unknown} value */
const text = (value) => (typeof value === "string" ? value : undefined);

/**
 * Collect the logical elements from `{ kind, id, from?, to?, content? }`
 * entries in drawing order. Entries that are not well formed are ignored, an
 * edge needs both of its ends.
 * @param {Iterable<{ kind?: unknown, id?: unknown, from?: unknown, to?: unknown, content?: Content | null } | null | undefined>} entries
 * @returns {PathIndex}
 */
export function createPathIndex(entries) {
  /** @type {Set<string>} */
  const vertices = new Set();
  /** @type {Map<string, PathEdge>} */
  const found = new Map();
  /** @type {Map<string, string>} */
  const inside = new Map();
  /** @type {Map<string, Content>} */
  const contents = new Map();
  /** @type {Map<string, Content>} */
  const parts = new Map();
  for (const entry of entries) {
    const id = text(entry?.id);
    if (id === undefined) continue;
    const content = entry?.content;
    if (entry?.kind === "node" || entry?.kind === "group") {
      vertices.add(id);
      if (!content || contents.has(id)) continue;
      contents.set(id, content);
      for (const n of content.nodes) if (!inside.has(n.id)) inside.set(n.id, id);
    } else if (entry?.kind === "edge") {
      const from = text(entry.from);
      const to = text(entry.to);
      if (from !== undefined && to !== undefined && !found.has(id)) found.set(id, { id, from, to });
      if (content && !parts.has(id)) parts.set(id, content);
    }
  }
  const edges = [...found.values()].filter(
    ({ from, to }) => vertices.has(from) && vertices.has(to),
  );
  // What is drawn is not hidden, whatever a group says.
  const hidden = new Map([...inside].filter(([id]) => !vertices.has(id)));
  /** @type {Map<string, SourceEdge>} */
  const source = new Map();
  /** @param {PathEdge} edge @param {PathEdge | null} drawn */
  const add = ({ id, from, to }, drawn) => {
    if (!source.has(id)) source.set(id, { id, from, to, drawn });
  };
  /** @param {string} id */
  const shown = (id) => (vertices.has(id) ? id : hidden.get(id));
  /** Edges that something drawn stands for. @type {{ edge: PathEdge, drawn: PathEdge | null, at: number }[]} */
  const placed = [];
  for (const [id, content] of contents)
    for (const edge of content.edges)
      if (shown(edge.from) === id && shown(edge.to) === id)
        placed.push({ edge, drawn: null, at: edge.at });
  /** @type {PathEdge[]} */
  const plain = [];
  for (const drawn of edges) {
    const behind = (parts.get(drawn.id)?.edges ?? []).filter((edge) => {
      const [from, to] = [shown(edge.from), shown(edge.to)];
      return (from === drawn.from && to === drawn.to) || (from === drawn.to && to === drawn.from);
    });
    if (!behind.length) plain.push(drawn);
    for (const edge of behind) placed.push({ edge, drawn, at: edge.at });
  }
  // Bring them into the order of the source: the others fill the places between.
  placed.sort((a, b) => a.at - b.at);
  let next = 0;
  for (const [i, { edge, drawn, at }] of placed.entries()) {
    while (next < plain.length && next + i < at) add(plain[next], plain[next++]);
    add(edge, drawn);
  }
  for (; next < plain.length; next++) add(plain[next], plain[next]);
  return { vertices, hidden, edges, source: [...source.values()] };
}

/**
 * The logical elements of a scene, from `customData.excaliplantElement`.
 * Deleted elements and edges that were not drawn do not count.
 * @param {Scene} scene
 * @returns {PathIndex}
 */
export function indexScene(scene) {
  const { elements } = sceneDocument(scene);
  return createPathIndex(
    elements.map((el) => {
      const { excaliplantElement: element, excaliplantContent } =
        (!el?.isDeleted && el?.customData) || {};
      if (!element) return null;
      const { kind, id, from, to } = element;
      return { kind, id, from, to, content: readContent(excaliplantContent) };
    }),
  );
}

/**
 * Edges between ordered pairs, in source order.
 * @template {PathEdge} E
 * @param {Iterable<E>} edges
 * @param {(id: string) => string} [end] What an edge ends at.
 * @returns {Map<string, Map<string, E[]>>}
 */
function pairs(edges, end = (id) => id) {
  /** @type {Map<string, Map<string, E[]>>} */
  const forward = new Map();
  for (const edge of edges) {
    const [from, to] = [end(edge.from), end(edge.to)];
    let row = forward.get(from);
    if (!row) forward.set(from, (row = new Map()));
    const list = row.get(to);
    if (list) list.push(edge);
    else row.set(to, [edge]);
  }
  return forward;
}

/**
 * @typedef {object} Found
 * @property {string[]} nodes IDs of the nodes, from the start to the end.
 * @property {string[]} edges IDs of the edges between them, one fewer than nodes.
 */

/**
 * The shortest path between two nodes or groups of a scene, ready for
 * `highlightPath()`. It reads the scene, so a render result, its Excalidraw
 * document or the document of a worker all work, and needs no DOM.
 *
 * - Edges count in both directions unless `directed` is true. Then an edge can
 *   only be followed from its start to its end.
 * - Between two nodes with several edges, the first one in drawing order is
 *   used, and one drawn in the direction of the path comes before one drawn
 *   against it. Of several shortest paths, the one that visits the edges first
 *   in drawing order wins, edges in their direction before the others. The result is always the same for the same scene.
 * - A group is a node like any other. It is linked by the edges that end at it
 *   and is not linked to what it contains.
 * - What a collapsed group hides is still there: a path leads through it, and
 *   has the IDs that it has when the group is expanded. A collapsed group as
 *   `from` or `to` stands for everything inside it, so the path starts or ends
 *   at the nearest node there.
 * - Edges that were not drawn for another reason, for example hidden ones, do
 *   not exist here.
 * - The search is linear in the number of nodes and edges. It copes with cycles.
 *
 * @param {Scene} scene
 * @param {string} from ID of the first node or group.
 * @param {string} to ID of the last node or group.
 * @param {{ directed?: boolean }} [options] `directed` defaults to `false`.
 * @returns {Found | null} `null` if one of the IDs is unknown or there is no way.
 * @throws {TypeError} For IDs that are not strings or a value that is no scene.
 * @public
 */
export function findPath(scene, from, to, options = {}) {
  if (typeof from !== "string" || typeof to !== "string") {
    throw new TypeError("Expected the IDs of two nodes");
  }
  return shortestPath(indexScene(scene), from, to, options?.directed === true);
}

/**
 * @param {PathIndex} index
 * @param {string} from
 * @param {string} to
 * @param {boolean} directed
 * @returns {Found | null}
 */
export function shortestPath(index, from, to, directed) {
  const { vertices, hidden, source } = index;
  if (![from, to].every((id) => vertices.has(id) || hidden.has(id))) return null;
  if (from === to) return { nodes: [from], edges: [] };
  /** What an end stands for. @param {string} end @param {string} other */
  const allOf = (end, other) => {
    const all = [end];
    if (hidden.get(other) !== end)
      for (const [id, group] of hidden) if (group === end) all.push(id);
    return all;
  };
  /** @type {Map<string, { edge: PathEdge, next: string }[]>} */
  const adjacent = new Map();
  /** @param {string} at @param {PathEdge} edge @param {string} next */
  const link = (at, edge, next) => {
    const list = adjacent.get(at);
    if (list) list.push({ edge, next });
    else adjacent.set(at, [{ edge, next }]);
  };
  // Edges are followed in their direction first, so that of parallel edges the
  // one drawn the way the path goes wins, as with `highlightPath()`.
  for (const edge of source) if (edge.from !== edge.to) link(edge.from, edge, edge.to);
  if (!directed) {
    for (const edge of source) if (edge.from !== edge.to) link(edge.to, edge, edge.from);
  }
  /** @type {Map<string, { before: string, edge: PathEdge } | null>} */
  const reached = new Map(allOf(from, to).map((id) => [id, null]));
  const queue = [...reached.keys()];
  const goals = new Set(allOf(to, from));
  /** @type {string | undefined} */
  let goal;
  for (let head = 0; head < queue.length && goal === undefined; head++) {
    const at = queue[head];
    for (const { edge, next } of adjacent.get(at) ?? []) {
      if (reached.has(next)) continue;
      reached.set(next, { before: at, edge });
      queue.push(next);
      if (goal === undefined && goals.has(next)) goal = next;
    }
  }
  if (goal === undefined) return null;
  /** @type {string[]} */
  const nodes = [goal];
  /** @type {string[]} */
  const edges = [];
  for (let step = reached.get(goal); step; step = reached.get(step.before)) {
    nodes.push(step.before);
    edges.push(step.edge.id);
  }
  return { nodes: nodes.reverse(), edges: edges.reverse() };
}

const STATES = new Set(["ok", "failed", "unknown"]);

/**
 * @param {unknown} list
 * @param {string} what
 * @returns {string[]}
 */
function checkIds(list, what) {
  if (list === undefined || list === null) return [];
  if (
    !Array.isArray(list) ||
    list.length > MAX_PATH_ITEMS ||
    !list.every((id) => typeof id === "string")
  ) {
    throw new TypeError(`Expected ${what} as an array of at most ${MAX_PATH_ITEMS} strings`);
  }
  return list;
}

/**
 * Check what a host passes. Unknown IDs are fine, wrong types are not.
 * @param {unknown} path
 * @returns {{ nodes: string[], edges: string[], states: Map<string, PathState> }}
 */
export function checkPath(path) {
  const proto = typeof path === "object" && path !== null ? Object.getPrototypeOf(path) : 0;
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError("Expected a path object with nodes, edges and states");
  }
  const value = /** @type {Record<string, unknown>} */ (path);
  const nodes = checkIds(Object.hasOwn(value, "nodes") ? value.nodes : undefined, "nodes");
  const edges = checkIds(Object.hasOwn(value, "edges") ? value.edges : undefined, "edges");
  /** @type {Map<string, PathState>} */
  const states = new Map();
  const given = Object.hasOwn(value, "states") ? value.states : undefined;
  if (given !== undefined && given !== null) {
    const entries = typeof given === "object" ? Object.entries(given) : null;
    if (!entries || entries.length > MAX_PATH_ITEMS) {
      throw new TypeError(`Expected states as an object with at most ${MAX_PATH_ITEMS} entries`);
    }
    for (const [id, state] of entries) {
      if (typeof state !== "string" || !STATES.has(state)) {
        throw new TypeError("A state is ok, failed or unknown");
      }
      states.set(id, /** @type {PathState} */ (state));
    }
  }
  return { nodes, edges, states };
}

/** Worst first. Something drawn that stands for several steps has the worst of their states. */
const SEVERITY = ["failed", "unknown", "ok"];

/** @param {(PathState | null | undefined)[]} states @returns {PathState | null} */
const worst = (...states) =>
  /** @type {PathState | undefined} */ (SEVERITY.find((s) => states.some((x) => x === s))) ?? null;

/**
 * @typedef {object} ResolvedPath
 * @property {Map<string, PathState | null>} nodes Drawn nodes and groups to emphasize.
 * @property {Map<string, { state: PathState | null, forward: boolean }>} edges
 *   Drawn edges to emphasize. `forward` is false for an edge that the path follows
 *   against its direction, or whose direction is not known.
 * @property {MissingStep[]} missing
 */

/**
 * Match a path against what a diagram has. Never throws for unknown IDs. Steps
 * that a collapsed group hides show on the group, or on the line that stands
 * for the edge.
 * @param {PathIndex} index
 * @param {ReturnType<typeof checkPath>} path
 * @returns {ResolvedPath}
 */
export function resolvePath(index, path) {
  const { vertices, hidden, source } = index;
  /** @param {string} id */
  const shown = (id) => hidden.get(id) ?? id;
  const collapsed = new Set(hidden.values());
  /** Whether a step to `id` can use an edge that ends at `end`. @param {string} end @param {string} id */
  const reaches = (end, id) => end === id || (collapsed.has(id) && shown(end) === id);
  const forward = pairs(source);
  const between = collapsed.size ? pairs(source, shown) : forward;
  /** @type {Map<string, SourceEdge>} */
  const byId = new Map(index.edges.map((edge) => [edge.id, { ...edge, drawn: edge }]));
  for (const edge of source) byId.set(edge.id, edge);
  /** @type {ResolvedPath} */
  const out = { nodes: new Map(), edges: new Map(), missing: [] };
  /** @type {Set<string>} */
  const reported = new Set();
  /** @param {MissingStep} step */
  const report = (step) => {
    const key = JSON.stringify(step);
    if (reported.has(key)) return;
    reported.add(key);
    out.missing.push(step);
  };
  /** @param {string} id */
  const addNode = (id) =>
    out.nodes.set(shown(id), worst(out.nodes.get(shown(id)), path.states.get(id)));
  /** Edges of the source that were added. @type {Set<string>} */
  const added = new Set();
  /** @param {SourceEdge} edge @param {boolean} along */
  const addEdge = ({ id, from, drawn }, along) => {
    if (added.has(id)) return;
    added.add(id);
    const state = path.states.get(id);
    if (!drawn) {
      const group = shown(from);
      out.nodes.set(group, worst(out.nodes.get(group), state));
      return;
    }
    const before = out.edges.get(drawn.id);
    out.edges.set(drawn.id, {
      state: worst(before?.state, state, path.states.get(drawn.id)),
      // A merged line can run against an edge that it stands for.
      forward: before?.forward ?? along === (shown(from) === drawn.from),
    });
  };
  /**
   * The first edge from `a` to `b` that ends at something in a collapsed group,
   * where `a` or `b` is that group.
   * @param {string} a @param {string} b
   */
  const linkInto = (a, b) =>
    collapsed.has(a) || collapsed.has(b)
      ? between
          .get(shown(a))
          ?.get(shown(b))
          ?.find((edge) => reaches(edge.from, a) && reaches(edge.to, b))
      : undefined;

  /** Explicit edges, by the ordered pair they link. @type {Map<string, SourceEdge[]>} */
  const chosen = new Map();
  /** The same, by pairs with a collapsed group for an end that it hides. @type {typeof chosen} */
  const chosenInto = new Map();
  /** @param {typeof chosen} map @param {string} a @param {string} b @param {SourceEdge} edge */
  const choose = (map, a, b, edge) => {
    for (const key of [`${a}\n${b}`, `${b}\n${a}`]) {
      const list = map.get(key);
      if (list) list.push(edge);
      else map.set(key, [edge]);
    }
  };
  for (const id of path.edges) {
    const edge = byId.get(id);
    if (!edge) {
      report({ kind: "edge", id });
      continue;
    }
    choose(chosen, edge.from, edge.to, edge);
    // A step can also name the group that hides an end.
    const [from, to] = [shown(edge.from), shown(edge.to)];
    if (from === to) continue;
    if (from !== edge.from) choose(chosenInto, from, edge.to, edge);
    if (to !== edge.to) choose(chosenInto, edge.from, to, edge);
    if (from !== edge.from && to !== edge.to) choose(chosenInto, from, to, edge);
  }
  /** @type {Set<string>} */
  const covered = new Set();
  /** The ordered pairs that the path goes along. @type {Set<string>} */
  const went = new Set();
  /** Those where a collapsed group stands for an end, as they are drawn. @type {Set<string>} */
  const wentInto = new Set();

  /** @type {string | null} */
  let last = null;
  for (const id of path.nodes) {
    if (!vertices.has(id) && !hidden.has(id)) {
      report({ kind: "node", id });
      last = null;
      continue;
    }
    addNode(id);
    if (last !== null && last !== id) {
      const [a, b] = [last, id];
      const key = `${a}\n${b}`;
      went.add(key);
      const edge =
        chosen.get(key)?.[0] ?? forward.get(a)?.get(b)?.[0] ?? forward.get(b)?.get(a)?.[0];
      const into = edge
        ? undefined
        : (chosenInto.get(key)?.[0] ?? linkInto(a, b) ?? linkInto(b, a));
      if (edge) {
        addEdge(edge, edge.from === a);
        covered.add(edge.id);
      } else if (into) {
        addEdge(into, reaches(into.from, a) && reaches(into.to, b));
        wentInto.add(`${shown(a)}\n${shown(b)}`);
      } else {
        report({ kind: "step", from: a, to: b });
      }
    }
    last = id;
  }
  /** @param {string} from @param {string} to */
  const wentAlong = (from, to) =>
    went.has(`${from}\n${to}`) || wentInto.has(`${shown(from)}\n${shown(to)}`);
  // Explicit edges that no pair of nodes asked for stand for themselves.
  for (const id of path.edges) {
    const edge = byId.get(id);
    if (!edge || covered.has(id)) continue;
    // Against the direction of the edge only if the path goes that way.
    const against = wentAlong(edge.to, edge.from) && !wentAlong(edge.from, edge.to);
    addEdge(edge, !against);
    addNode(edge.from);
    addNode(edge.to);
  }
  return out;
}
