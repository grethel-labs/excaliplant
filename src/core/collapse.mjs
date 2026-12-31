/**
 * The render options `collapsed` and `collapsible`: read them, let the diagram
 * module change its model, and leave out hooks, tooltips, statuses and badges
 * of what is hidden. Hiding something is no mistake of the author, so nothing
 * is reported for them.
 * @module core/collapse
 */

/** @typedef {import("../syntax/hooks.mjs").Hook} Hook */
/** @typedef {import("../syntax/hooks.mjs").Tooltip} Tooltip */
/** @typedef {import("./pipeline.mjs").ParsedBlock} ParsedBlock */

/** IDs named in one diagnostic. */
const SHOWN_IDS = 3;

/**
 * @template {Hook | Tooltip} T
 * @callback DrawnTargets
 * @param {T[]} items
 * @param {{ byId: ReadonlyMap<string, any>, rootScope: { prefix: string } }} canvas
 * @returns {T[]} The items without those for a scene element that is missing because of a collapsed group.
 */

/**
 * @param {ParsedBlock} parsed Its model is changed when a group is collapsed.
 * @param {import("./pipeline.mjs").RenderOptions} options
 * @returns {Pick<ParsedBlock, "hooks" | "tooltips" | "statuses" | "badges"> & { drawnTargets: DrawnTargets<any> }}
 */
export function applyCollapse(parsed, options) {
  const { module, model, ctx, hooks, tooltips, statuses, badges } = parsed;
  /** @type {ReturnType<typeof applyCollapse>} */
  const unchanged = { hooks, tooltips, statuses, badges, drawnTargets: (items) => items };
  const ids = readIds(options.collapsed, ctx);
  const controls = options.collapsible === true;
  if (!module.collapse) {
    if (ids.size) ctx.diagnostics.warn(`collapsed has no effect on ${module.kind} diagrams`);
    return unchanged;
  }
  if (!ids.size && !controls) return unchanged;

  const {
    unknown,
    isHidden,
    isGoneId,
    statuses: shown,
  } = module.collapse(model, { ids, controls });
  if (unknown.length) {
    const names = unknown.slice(0, SHOWN_IDS).map(preview).join(", ");
    const more = unknown.length > SHOWN_IDS ? ` and ${unknown.length - SHOWN_IDS} more` : "";
    ctx.diagnostics.warn(`collapsed names no group of this diagram: ${names}${more}`);
  }
  const isDrawn = (/** @type {{ target: string }} */ { target }) => !isHidden(target);
  return {
    hooks: withoutTargets(hooks, (h) => h.selector === "element" || isDrawn(h)),
    tooltips: tooltips.filter((t) => t.selector === "element" || isDrawn(t)),
    statuses: shown(statuses),
    badges: badges.filter(isDrawn),
    drawnTargets: (items, { byId, rootScope: { prefix } }) =>
      withoutTargets(
        items,
        ({ selector, target }) =>
          selector === "alias" ||
          byId.has(target) ||
          !target.startsWith(prefix) ||
          !isGoneId(target.slice(prefix.length)),
      ),
  };
}

/**
 * @template {Hook | Tooltip} T
 * @param {T[]} items
 * @param {(item: T) => boolean} isThere
 * @returns {T[]} The items that are there. A hook whose parent is gone has no written parent.
 */
function withoutTargets(items, isThere) {
  const kept = items.filter(isThere);
  if (kept.length === items.length) return items;
  const gone = new Set(items.flatMap((x) => ("name" in x && !isThere(x) ? x.name : [])));
  return kept.map((x) =>
    "parentId" in x && x.parentId && gone.has(x.parentId) ? { ...x, parentId: undefined } : x,
  );
}

/**
 * The list comes from a host that stores it, so a bad one is ignored and never
 * stops the render.
 * @param {unknown} value
 * @param {import("./registry.mjs").ModuleContext} ctx
 * @returns {Set<string>}
 */
function readIds(value, { diagnostics, limits }) {
  if (value === undefined || value === null) return new Set();
  const problem = !Array.isArray(value)
    ? "it is not an array of IDs"
    : value.length > limits.maxNodes
      ? `it has more than ${limits.maxNodes} IDs`
      : value.findIndex((id) => typeof id !== "string") >= 0
        ? "every ID must be a string"
        : null;
  if (problem === null) return new Set(/** @type {string[]} */ (value));
  diagnostics.warn(`collapsed was not used: ${problem}`);
  return new Set();
}

/** @param {string} id */
const preview = (id) => JSON.stringify(id.length > 60 ? `${id.slice(0, 57)}...` : id);
