/**
 * Name what collapsed groups hide and what merged lines stand for, so that a
 * browser can show statuses and paths there.
 * @module diagrams/graph/content
 */

import { isDrawn, nameOf } from "./collapse.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {import("../../draw/content.mjs").Content} Content */
/** @typedef {import("../../draw/content.mjs").SourceEdge} SourceEdge */

/**
 * @param {GraphModel} model
 * @param {ReturnType<typeof import("../../model/identity.mjs").identifyGraph>} identities
 * @param {boolean} withStatus Also names and statuses, for `setStatus()` in a browser.
 * @returns {{ groups: Map<string, Partial<Content>>, edges: Map<string, Partial<Content>> }} By internal ID.
 */
export function collapsedContent(model, identities, withStatus) {
  /** @type {Map<string, Partial<Content>>} */
  const groups = new Map();
  /** @type {Map<string, Partial<Content>>} */
  const edges = new Map();
  const { hidden, within, edges: all, ends, ids, statuses } = model.collapsed ?? {};
  if (!hidden?.size || !within || !all || !ends || !ids || !statuses) return { groups, edges };
  const idOf = (/** @type {string} */ id) => identities.nodes.get(id)?.element.id ?? id;

  for (const [group, parts] of hidden) {
    const nodes = parts.filter(isDrawn).map((n) => {
      const id = idOf(n.id);
      if (!withStatus) return { id, name: id, status: null };
      const { state, text } = statuses.get(n.id) ?? {};
      return { id, name: nameOf(n), status: state ? { state, ...(text && { text }) } : null };
    });
    groups.set(group.id, { nodes, own: withStatus && statuses.has(group.id), edges: [] });
  }

  const places = new Map(all.filter((edge) => !edge.hidden).map((edge, i) => [edge.id, i]));
  /** @param {GraphEdge} edge @returns {SourceEdge} */
  const source = (edge) => {
    const { from, to } = /** @type {{ from: string, to: string }} */ (ends.get(edge.id));
    return {
      id: ids.get(edge.id) ?? edge.id,
      from: idOf(from),
      to: idOf(to),
      at: places.get(edge.id) ?? 0,
    };
  };
  /** @type {Map<string, string>} */
  const shownAs = new Map([...within].map(([n, group]) => [n.id, group.id]));
  for (const edge of all) {
    const end = ends.get(edge.id);
    if (!end || edge.hidden) continue;
    const group = shownAs.get(end.from) ?? shownAs.get(end.to);
    if (group === undefined) continue;
    if ((shownAs.get(end.from) ?? end.from) === (shownAs.get(end.to) ?? end.to))
      groups.get(group)?.edges?.push(source(edge));
  }
  for (const edge of model.edges) {
    const parts = /** @type {GraphEdge[] | undefined} */ (edge.data.parts);
    const end = ends.get(edge.id);
    if (parts) edges.set(edge.id, { edges: parts.map(source) });
    else if (end && (end.from !== edge.from || end.to !== edge.to))
      edges.set(edge.id, { edges: [source(edge)] });
  }
  return { groups, edges };
}
