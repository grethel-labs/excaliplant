/**
 * Collapse groups of a graph before it is laid out: a collapsed group becomes
 * one node, what it holds leaves the model, and edges to hidden nodes end at the
 * collapsed group. Everything is identified before that, so no ID depends on
 * what is collapsed.
 * @module diagrams/graph/collapse
 */

import { identifyGraph } from "../../model/identity.mjs";
import { literalCreole, parseCreole, plainText } from "../../syntax/creole.mjs";
import { MAX_STATUS_TEXT } from "../../draw/status.mjs";
import { mergeEdges } from "./merged_edges.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {import("../../syntax/hooks.mjs").Status} Status */

/**
 * What a graph had before some of its groups were collapsed. Kept with the
 * model, because the next layout snapshot stores the places of hidden parts.
 * @typedef {object} CollapsedGraph
 * @property {Set<GraphNode>} groups Every group, also collapsed and hidden ones.
 * @property {Map<GraphNode, GraphNode[]>} hidden What each collapsed group hides, in source order. Only groups that are drawn.
 * @property {Map<GraphNode, GraphNode>} within Collapsed group that hides a node or group.
 * @property {GraphEdge[]} edges Every edge of the source.
 * @property {Map<string, { from: string, to: string }>} ends Nodes that each edge connects in the source, by internal edge number.
 * @property {Map<string, string>} ids Public IDs of the edges of the source, by internal edge number.
 */

/**
 * Severity of the statuses, worst first. A collapsed group without a status of
 * its own shows the first of these that something inside has.
 * @type {readonly import("../../draw/status.mjs").StatusState[]}
 */
export const STATUS_SEVERITY = Object.freeze(["error", "warning", "unknown", "busy", "off", "ok"]);

/** A region of a composite state is a part of it, not a group that a person sees. @param {GraphNode} n */
const isRegion = (n) => n.data.region === true;

/** @param {GraphNode} n */
const isDrawn = (n) => !n.hidden && !n.removed && !isRegion(n);

/**
 * @param {GraphModel} model Parsed model. It is changed.
 * @param {{ ids: ReadonlySet<string>, controls: boolean }} options Public IDs of the
 *   groups to collapse, and whether groups get a control that a person can use.
 * @returns {{
 *   unknown: string[],
 *   isHidden: (alias: string) => boolean,
 *   isGoneId: (sceneId: string) => boolean,
 *   statuses: (statuses: Status[]) => Status[],
 * }} IDs that are no group, whether the target of a hook, tooltip, status or
 *   badge is hidden, whether a scene ID (without the prefix of the scene) can be
 *   missing because of a collapsed group, and the statuses to draw.
 */
export function collapseGroups(model, { ids, controls }) {
  const identities = identifyGraph(model);
  model.identity = identities;
  const nodes = [...model.nodes.values()];
  const groups = new Set(nodes.filter((n) => n.container));
  /** @type {Set<string>} */
  const known = new Set();
  /** @type {Set<GraphNode>} */
  const wanted = new Set();
  for (const g of groups) {
    const id = /** @type {any} */ (identities.nodes.get(g.id)).element.id;
    if (!ids.has(id) || isRegion(g)) continue;
    known.add(id);
    wanted.add(g);
  }

  const { counts, within } = survey(model, wanted);
  /** @type {Map<GraphNode, GraphNode[]>} */
  const hidden = new Map();
  // A group without anything to see inside stays as it is.
  for (const g of wanted) if (!within.has(g) && counts.get(g)) hidden.set(g, []);
  // The content of a group can come before the group in the source.
  for (const n of nodes) {
    const outer = within.get(n);
    if (outer) /** @type {GraphNode[]} */ (hidden.get(outer)).push(n);
  }

  /** Aliases of nodes and edges that are not drawn. @type {Set<string>} */
  const gone = new Set();
  /** @type {Set<string>} */
  const tokens = new Set();
  for (const g of groups) {
    if (isRegion(g) || !isDrawn(g) || within.has(g)) continue;
    const count = counts.get(g) ?? 0;
    if (count && (controls || hidden.has(g)))
      g.data.toggle = { collapsed: hidden.has(g), hidden: count, control: controls };
  }
  for (const [g, parts] of hidden) {
    const identity = /** @type {any} */ (identities.nodes.get(g.id));
    identities.nodes.set(g.id, {
      ...identity,
      element: { ...identity.element, hidden: counts.get(g) },
    });
    tokens.add(identity.token);
    g.container = false;
    g.children = [];
    for (const n of parts) {
      gone.add(n.id);
      tokens.add(/** @type {any} */ (identities.nodes.get(n.id)).token);
      model.nodes.delete(n.id);
    }
  }
  /** @type {CollapsedGraph["ends"]} */
  const ends = new Map(model.edges.map((e) => [e.id, { from: e.from, to: e.to }]));
  /** @type {CollapsedGraph["ids"]} */
  const edgeIds = new Map([...identities.edges].map(([id, { element }]) => [id, element.id]));
  const edges = model.edges;
  if (hidden.size) {
    /** @type {Map<string, string>} */
    const shownAs = new Map();
    for (const [n, group] of within) shownAs.set(n.id, group.id);
    for (const e of mergeEdges(model, identities, shownAs)) {
      if (e.data.hookAlias) gone.add(e.data.hookAlias);
      const token = identities.edges.get(e.id)?.token;
      if (token) tokens.add(token);
    }
  }
  model.collapsed = { groups, hidden, within, edges, ends, ids: edgeIds };

  return {
    unknown: [...ids].filter((id) => !known.has(id)),
    isHidden: (alias) => gone.has(alias),
    isGoneId: (sceneId) => startsWithToken(sceneId, tokens),
    statuses: (statuses) => rollUp(statuses, hidden, (id) => gone.has(id)),
  };
}

/**
 * Walk the groups from the outside in, without recursion.
 * @param {GraphModel} model
 * @param {Set<GraphNode>} wanted Groups to collapse.
 */
function survey(model, wanted) {
  /** Number of nodes and groups in a group, at any depth. @type {Map<GraphNode, number>} */
  const counts = new Map();
  /** @type {Map<GraphNode, GraphNode>} */
  const inside = new Map();
  const order = model.roots();
  for (const n of order) for (const c of n.children) order.push(c);
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i];
    // Content of something that is not drawn is not drawn either.
    const own = n.removed ? 0 : (counts.get(n) ?? 0) + (isDrawn(n) ? 1 : 0);
    if (n.parent) counts.set(n.parent, (counts.get(n.parent) ?? 0) + own);
  }
  for (const n of order) {
    const p = n.parent;
    if (!p) continue;
    const outer = inside.get(p) ?? (wanted.has(p) && counts.get(p) ? p : undefined);
    if (outer) inside.set(n, outer);
  }
  return { counts, within: inside };
}

/** Longest start of a scene ID that is compared with tokens. */
const MAX_TOKEN = 400;

/**
 * Whether a scene ID belongs to one of the elements. Tokens end before a `-`.
 * @param {string} sceneId @param {Set<string>} tokens
 */
function startsWithToken(sceneId, tokens) {
  const text = sceneId.slice(0, MAX_TOKEN);
  for (let at = text.indexOf("-"); at >= 0; at = text.indexOf("-", at + 1))
    if (tokens.has(text.slice(0, at))) return true;
  return false;
}

/**
 * Statuses without those of hidden parts. A collapsed group that has none gets
 * the worst one inside, with the name of the part that has it.
 * @param {Status[]} statuses
 * @param {Map<GraphNode, GraphNode[]>} hidden
 * @param {(id: string) => boolean} isGone
 * @returns {Status[]}
 */
function rollUp(statuses, hidden, isGone) {
  const byTarget = new Map(statuses.map((s) => [s.target, s]));
  const out = statuses.filter((s) => !isGone(s.target));
  for (const [group, parts] of hidden) {
    if (byTarget.has(group.id)) continue;
    /** @type {{ node: GraphNode, status: Status }[]} */
    const inside = [];
    for (const node of parts) {
      const status = isDrawn(node) && byTarget.get(node.id);
      if (status) inside.push({ node, status });
    }
    const state = STATUS_SEVERITY.find((s) => inside.some((i) => i.status.state === s));
    if (!state) continue;
    const same = inside.filter((i) => i.status.state === state);
    const [{ node, status }] = same;
    const parse = node.data.literal ? literalCreole : parseCreole;
    const name = oneLine(plainText(parse(node.label))) || node.id;
    const more = same.length > 1 ? ` (+${same.length - 1})` : "";
    const about = oneLine(status.text ?? "");
    const text = shorten(about ? `${name}: ${about}` : name, MAX_STATUS_TEXT - more.length) + more;
    out.push({ target: group.id, state, text, line: status.line });
  }
  return out;
}

/** @param {string} text */
const oneLine = (text) => text.replace(/\s+/g, " ").trim();

/** @param {string} text @param {number} length */
const shorten = (text, length) =>
  text.length <= length ? text : `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
