/**
 * Many elements in rows. ELK puts everything without an order among itself in
 * one line, so a group with 30 servers becomes one very long row. Here such a
 * line turns into rows:
 *
 * 1. Look at the finished layout for groups that are much longer than wide.
 * 2. In them, find the elements that could change places without changing the
 *    meaning: elements without connections, and those connected to the same
 *    element. Long chains are cut into lines like a text.
 * 3. Replace them by one block and lay the diagram out again. ELK then sees one
 *    element with one line to it, so it still decides on everything else.
 * 4. Put the elements back into their block, with lanes between the rows that
 *    the lines of all elements share.
 *
 * Each of these steps works on a draft. A diagram without such a line stays
 * exactly as ELK laid it out.
 * @module diagrams/graph/rows
 */

import { Block, crossingsOf } from "./row_block.mjs";
import { findLine } from "./row_lines.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {Pick<GraphModel, "nodes" | "edges" | "direction" | "meta" | "width" | "height">} Part */
/** @typedef {{ width: number, height: number }} Size */

/**
 * Width divided by height that a layout should come close to.
 * @typedef {object} Shape
 * @property {number} [packing] By moving separate components only.
 * @property {number} [cutting] Also by cutting long flows.
 *
 * @typedef {object} RowOptions
 * @property {number} [aspectRatio] Width divided by height that the diagram should get.
 * @property {number} nodeSpacing
 * @property {number} layerSpacing
 * @property {(part: Part, shape?: Shape) => Promise<void>} layout Lay out a diagram or a part of it
 *   with ELK.
 */

/** Every round makes the draft smaller. This only bounds the time of odd input. */
const MAX_ROUNDS = 12;
/** A block in rows is somewhat wider than high, like other packed diagrams. */
const RATIO = 1.6;
/** Rows stay when they make the diagram at least a tenth smaller. */
const GAIN = 0.9;
/**
 * From so many elements and connections on, ELK can take many seconds for long
 * lines, so they are not laid out only to compare them with the rows. Random
 * diagrams of this size always got smaller, and hardly ever by less than a tenth.
 */
const LARGE = 400;

/**
 * Lay out a diagram and arrange lines that are much too long in rows. The rows
 * have to beat the layout without them: width and height together, stretched to
 * the wanted shape, must become clearly smaller. Otherwise that layout stays. In
 * a large diagram the rows also stay when this is not known.
 * @param {GraphModel} model
 * @param {RowOptions} options
 */
export async function arrangeRows(model, options) {
  const wanted = options.aspectRatio ?? 1;
  const sizeOf = (/** @type {Size} */ { width, height }) =>
    width / Math.sqrt(wanted) + height * Math.sqrt(wanted);
  /** Size of the frame with the wanted shape that holds all of it. */
  const frameOf = (/** @type {Size} */ { width, height }) =>
    Math.max(width / Math.sqrt(wanted), height * Math.sqrt(wanted));
  /** @type {Promise<void> | null} */
  let plain = null;
  const layoutPlain = () => (plain ??= options.layout(model));
  let best = await attempt(model, options, options.aspectRatio ?? RATIO, layoutPlain);
  if (best && options.aspectRatio !== undefined) {
    // The blocks are only a part of the diagram. Aim beside the target to hit it.
    const ratio = best.draft.width / best.draft.height;
    if (Math.abs(Math.log(ratio / wanted)) > 0.1) {
      const other = await attempt(model, options, (wanted * wanted) / ratio, layoutPlain);
      if (other && frameOf(other.draft) < frameOf(best.draft)) best = other;
    }
  }
  if (!best) return layoutPlain();
  // ELK takes long for long lines, and most large rows are smaller than such a line alone.
  const isSure = sizeOf(best.draft) <= GAIN * sizeOf(best.least);
  const isLarge = best.draft.all.size + best.draft.allEdges.length > LARGE;
  if (!isSure && (plain || !isLarge)) {
    const hasPlain = await layoutPlain().then(
      () => true,
      () => false,
    );
    if (hasPlain && sizeOf(best.draft) > GAIN * sizeOf(model)) return;
  }
  best.finish();
}

/**
 * Arrange the lines of a copy.
 * @param {GraphModel} model
 * @param {RowOptions} options
 * @param {number} ratio Shape of the blocks.
 * @param {() => Promise<void>} layoutPlain Gives the model its layout without rows.
 * @returns {Promise<{ draft: Draft, least: Size, finish: () => void } | null>} Null when no line is
 *   too long. `least` is a size that the layout without rows has at least.
 */
async function attempt(model, options, ratio, layoutPlain) {
  /** @type {Block[]} */
  const blocks = [];
  let draft = draftOf(model, false);
  // ELK puts a block at the top level beside the other components, like any element.
  const layoutDraft = () =>
    options.layout(draft, blocks.some((b) => !b.node.parent) ? { packing: RATIO } : {}).then(
      () => true,
      () => false,
    );
  // Groups without other groups in them do not need a layout first.
  await packLines(draft, blocks, options, ratio);
  if (!blocks.length) {
    await layoutPlain();
    draft = draftOf(model, true);
    // ELK fails on some graphs. Without rows, the diagram is at least as good as before.
  } else if (!(await layoutDraft())) return null;
  draft.isLaidOut = true;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (!(await packLines(draft, blocks, options, ratio))) break;
    if (!(await layoutDraft())) return null;
  }
  if (!blocks.length) return null;
  // Where ELK puts the hubs of a block is only known now.
  const crossed = blocks.filter((b) => draft.nodes.has(b.node.id) && b.isCrossed());
  if (crossed.length) {
    const trunks = crossed.flatMap((b) => [...b.trunks.values()]);
    const count = () => trunks.reduce((sum, e) => sum + crossingsOf(e, draft.edges), 0);
    const old = count();
    for (const block of crossed) block.swap();
    if (!(await layoutDraft()) || count() >= old) {
      for (const block of crossed) block.swap();
      if (!(await layoutDraft())) return null;
    }
  }
  return {
    draft,
    least: {
      width: Math.max(...blocks.map((b) => b.line.least.width)),
      height: Math.max(...blocks.map((b) => b.line.least.height)),
    },
    finish() {
      for (const block of blocks.reverse()) block.unfold();
      for (const n of model.nodes.values()) {
        if (n.removed) continue;
        const { x, y, width, height, data } = /** @type {GraphNode} */ (draft.all.get(n.id));
        Object.assign(n, { x, y, width, height });
        // Where the title lies depends on the size of the group.
        if (data.titleBox) Object.assign(n.data, { title: data.title, titleBox: data.titleBox });
      }
      model.edges.forEach((e, i) => {
        const { points, labelBox, fromLabelBox, toLabelBox } = draft.allEdges[i];
        Object.assign(e, { points, labelBox, fromLabelBox, toLabelBox });
      });
      model.width = draft.width;
      model.height = draft.height;
      model.simplified = draft.simplified;
    },
  };
}

/**
 * Replace long lines by blocks, from the inside out.
 * @param {Draft} draft
 * @param {Block[]} blocks Receives the new blocks.
 * @param {RowOptions} options
 * @param {number} ratio
 * @returns {Promise<boolean>} Whether the draft needs a new layout.
 */
async function packLines(draft, blocks, options, ratio) {
  const old = blocks.length;
  for (const group of deepestFirst(draft)) {
    // The size of a group is unknown until its new content is laid out.
    if (blocks.slice(old).some((b) => b.node.parent !== group && isInside(b.node, group))) continue;
    if (!draft.isLaidOut && childrenOf(draft, group).some((n) => n.container)) continue;
    for (;;) {
      const hasSize = draft.isLaidOut && !blocks.slice(old).some((b) => b.node.parent === group);
      const line = findLine(draft, group, options, hasSize);
      if (!line) break;
      const id = `${draft.prefix}:${blocks.length}`;
      const block = await Block.create(draft, line, { ...options, ratio }, id);
      // The pieces at fault are marked now, and the others get another chance.
      if (!block) continue;
      block.pack(draft);
      blocks.push(block);
      for (let g = group; g; g = g.parent) draft.arranged.add(g);
      draft.arranged.add(null);
    }
    if (group) orderByHub(draft, group, blocks);
  }
  return blocks.length > old;
}

/**
 * Put the blocks of a group into the order of the elements outside that their
 * lines come from. ELK keeps the order of the source in both places, even when
 * the lines cross then. Elements behind the group follow the blocks anyway.
 * @param {Draft} draft
 * @param {GraphNode} group
 * @param {Block[]} blocks
 */
function orderByHub(draft, group, blocks) {
  const hubOf = (/** @type {Block} */ b) =>
    b.hub && b.lanes.before.length ? draft.nodes.get(b.hub) : null;
  const hubs = new Map(blocks.map((b) => [b.node, hubOf(b)]));
  const own = group.children.filter((n) => hubs.get(n) && hubs.get(n)?.parent !== group);
  if (own.length < 2) return;
  const order = new Map([...draft.nodes.values()].map((n, i) => [n, i]));
  const placeOf = (/** @type {GraphNode} */ n) => order.get(hubs.get(n) || n) ?? 0;
  const sorted = [...own].sort((a, b) => placeOf(a) - placeOf(b));
  group.children = group.children.map((n) => (own.includes(n) ? sorted[own.indexOf(n)] : n));
}

/** @typedef {ReturnType<typeof draftOf>} Draft */

/**
 * A copy whose nodes and edges can be replaced and laid out again.
 * @param {GraphModel} model
 * @param {boolean} isLaidOut Whether to take over the layout of the model.
 */
function draftOf(model, isLaidOut) {
  /** @type {Map<string, GraphNode>} */
  const nodes = new Map();
  for (const n of model.nodes.values())
    if (!n.removed) {
      const place = isLaidOut ? {} : { x: 0, y: 0 };
      nodes.set(n.id, copyOf(n, { ...place, data: { ...n.data } }));
    }
  for (const n of nodes.values()) {
    n.parent = (n.parent && nodes.get(n.parent.id)) ?? null;
    n.children = n.children.flatMap((c) => nodes.get(c.id) ?? []);
  }
  const allEdges = model.edges.map((e) => copyOf(e, { data: { ...e.data } }));
  return {
    nodes,
    edges: allEdges.filter((e) => nodes.has(e.from) && nodes.has(e.to)),
    direction: model.direction,
    meta: model.meta,
    prefix: unusedPrefix(nodes.keys()),
    width: model.width,
    height: model.height,
    /** See the model. */
    simplified: false,
    /** Whether groups have their size. */
    isLaidOut,
    /** Groups with rows somewhere in them. @type {Set<GraphNode | null>} */
    arranged: new Set(),
    /** Main elements of pieces that cannot move into a block. @type {Set<GraphNode>} */
    rigid: new Set(),
    /** Also those that blocks took out of the draft. */
    all: new Map(nodes),
    allEdges,
  };
}

/**
 * What the IDs of blocks and their parts start with. Authors choose the IDs of
 * their elements, so one of them can look like it.
 * @param {Iterable<string>} ids
 */
function unusedPrefix(ids) {
  const taken = new Set([...ids].map((id) => id.split(":", 1)[0]));
  let prefix = "row-block";
  for (let n = 1; taken.has(prefix); n++) prefix = `row-block-${n}`;
  return prefix;
}

/**
 * @template {object} T
 * @param {T} source
 * @param {Partial<T>} [changes]
 * @returns {T}
 */
export function copyOf(source, changes) {
  return Object.assign(Object.create(Object.getPrototypeOf(source)), source, changes);
}

/**
 * @param {Draft} draft
 * @param {GraphNode | null} group The top level when null.
 */
export function childrenOf(draft, group) {
  return group ? group.children : [...draft.nodes.values()].filter((n) => !n.parent);
}

/**
 * The groups of a draft from the inside out, then null for the top level.
 * @param {Draft} draft
 * @returns {(GraphNode | null)[]}
 */
function deepestFirst(draft) {
  const groups = [...draft.nodes.values()].filter((n) => n.container);
  const depths = new Map(groups.map((n) => [n, n.depth]));
  const depthOf = (/** @type {GraphNode} */ n) => depths.get(n) ?? 0;
  return [...groups.sort((a, b) => depthOf(b) - depthOf(a)), null];
}

/** @param {GraphNode} node @param {GraphNode | null} group */
function isInside(node, group) {
  for (let p = node.parent; p; p = p.parent) if (p === group) return true;
  return group === null;
}
