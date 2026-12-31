/**
 * Graph data: structured JSON input for `renderGraph`. The data is checked
 * and turned into the same {@link GraphModel} the PlantUML parsers build, so
 * layout, drawing, hooks and tooltips are shared. No PlantUML text is
 * generated. Not to be confused with `@startjson`, which draws a JSON
 * document as tables.
 * @module diagrams/graph/data
 */

import { GraphDataError, LimitError } from "../../core/errors.mjs";
import { POSITION_LIMITS } from "../../core/limits.mjs";
import { NATIVE_HEADS } from "../../draw/canvas.mjs";
import { GraphModel } from "../../model/graph.mjs";
import { snapshotLayout } from "../../model/layout_snapshot.mjs";
import { parseStrictColor } from "../../syntax/color.mjs";
import {
  MAX_BADGES,
  MAX_BADGE_LENGTH,
  MAX_STATUS_TEXT,
  STATUS_STATES,
} from "../../draw/status.mjs";
import { collapseGroups } from "./collapse.mjs";
import { drawGraph } from "./draw.mjs";
import { layoutGraph } from "./layout.mjs";
import { DESCRIPTIVE_KEYWORDS } from "./parse.mjs";

/**
 * The node shapes of graph data. They are the PlantUML element keywords of
 * component and deployment diagrams.
 * @typedef {"actor" | "agent" | "artifact" | "boundary" | "card" | "circle" | "cloud" | "collections" | "component" | "control" | "database" | "entity" | "file" | "folder" | "frame" | "hexagon" | "interface" | "label" | "node" | "package" | "person" | "process" | "queue" | "rectangle" | "stack" | "storage" | "usecase" | "action" | "port"} GraphDataShape
 */

/**
 * An arrowhead name.
 * @typedef {"arrow" | "bar" | "dot" | "circle" | "circle_outline" | "triangle" | "triangle_outline" | "diamond" | "diamond_outline" | "crowfoot_one" | "crowfoot_many" | "crowfoot_one_or_many" | "cross" | "plus" | "socket" | "half_top" | "half_bottom" | "zero_one" | "zero_many" | "one_one" | "async"} GraphDataHead
 */

/**
 * The style of a line.
 * @typedef {"solid" | "dashed" | "dotted"} GraphDataLine
 */

/**
 * Colours of a node or group: a colour name such as `red`, `transparent`, or
 * `#rgb`, `#rrggbb` or `#rrggbbaa`.
 * @typedef {object} GraphDataColors
 * @property {string | null} [fill]
 * @property {string | null} [stroke]
 * @property {string | null} [text]
 */

/**
 * Colours of an edge.
 * @typedef {object} GraphDataEdgeColors
 * @property {string | null} [stroke] The line and its labels. Same forms as {@link GraphDataColors}.
 */

/**
 * A node. Every optional field can be `null`, which means "not given".
 * @typedef {object} GraphDataNode
 * @property {string} id Stable ID chosen by the author. Unique among nodes.
 * @property {string | null} [label] Text shown in the node, as written. Defaults to the ID.
 * @property {GraphDataShape | null} [shape] Defaults to `rectangle`.
 * @property {string | null} [parent] ID of the group that contains this node.
 * @property {boolean | null} [group] `true` draws the node as a group even without children. A node with children is a group; `false` is an error then.
 * @property {string | null} [description] Second text block under the label, as written.
 * @property {readonly string[] | null} [stereotypes] Shown as `«name»` above the label.
 * @property {string | null} [link] An `http:`, `https:` or `mailto:` URL.
 * @property {string | null} [tooltip] Plain text tooltip.
 * @property {readonly string[] | null} [classes] Hook classes. Duplicates are merged.
 * @property {string | null} [hook] Hook ID.
 * @property {GraphDataColors | null} [colors]
 * @property {GraphDataLine | null} [line] Outline style. Defaults to `solid`.
 * @property {number | null} [lineWidth] Outline width above 0 and at most 20.
 * @property {GraphDataStatus | null} [status] A status symbol at the top right corner.
 * @property {readonly string[] | null} [badges] Up to 4 short texts next to the status symbol, each up to 24 characters.
 * @property {import("../../model/positions.mjs").Position | null} [position] Upper left corner in scene coordinates. The render option `positions` wins over it.
 */

/**
 * The status of a node or group. Every optional field can be `null`, which means "not given".
 * @typedef {object} GraphDataStatus
 * @property {"ok" | "warning" | "error" | "busy" | "off" | "unknown"} state
 * @property {string | null} [text] Text alternative of the symbol, one line of up to 200 characters. Shown as a tooltip and read by screen readers.
 */

/**
 * An edge. Every optional field can be `null`, which means "not given".
 * @typedef {object} GraphDataEdge
 * @property {string | null} [id] Stable ID chosen by the author. Unique among edges. Without it the edge is `<from>-><to>#<n>`.
 * @property {string} from ID of the node or group where the edge starts.
 * @property {string} to ID of the node or group where the edge ends.
 * @property {string | null} [label] Text on the edge, as written.
 * @property {string | null} [fromLabel] Text near the start, as written.
 * @property {string | null} [toLabel] Text near the end, as written.
 * @property {GraphDataHead | null} [startHead] No head by default.
 * @property {GraphDataHead | null} [endHead] No head by default.
 * @property {readonly string[] | null} [classes] Hook classes. Duplicates are merged.
 * @property {string | null} [hook] Hook ID.
 * @property {GraphDataEdgeColors | null} [colors]
 * @property {GraphDataLine | null} [line] Defaults to `solid`.
 * @property {number | null} [lineWidth] Line width above 0 and at most 20.
 */

/**
 * Structured input of `renderGraph`. Every optional field can be `null`, which means "not given".
 * @typedef {object} GraphData
 * @property {string | null} [$schema] Ignored. Lets editors link the JSON Schema.
 * @property {1} version
 * @property {string | null} [title] Shown above the diagram, as written.
 * @property {"TB" | "LR" | null} [direction] Top to bottom (default) or left to right.
 * @property {readonly GraphDataNode[]} nodes
 * @property {readonly GraphDataEdge[] | null} [edges]
 */

/** Longest node, edge and hook ID in characters. */
const MAX_ID_LENGTH = 256;
/** Longest hook ID and hook class in characters. */
const MAX_HOOK_LENGTH = 64;
/** Most groups a node can sit inside. ELK recurses per level and overflows the stack not far above this. */
const MAX_NESTING = 64;
/** Most stereotypes and hook classes per element. */
const MAX_LIST = 32;
const MAX_LINK_LENGTH = 2048;
const MAX_LINE_WIDTH = 20;
/** Same grammar as `@hook` IDs and classes. */
const HOOK_NAME = /^[A-Za-z_][\w-]{0,63}$/;
const LINK = /^(?:https?:|mailto:)[^\s\u0000-\u001f\u007f-\u009f￾￿]+$/i;
// Controls other than tab and newline (C0, DEL, C1), and the noncharacters that XML and PNG export reject.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f￾￿]/;
const CONTROLS = new RegExp(CONTROL.source, "g");
const ID_CONTROL = /[\u0000-\u001f\u007f-\u009f￾￿]/;
/** ELK's name for the root of the graph. */
const RESERVED_ID = "__root";

const LINE_STYLES = new Set(["solid", "dashed", "dotted"]);
const HEADS = new Set([
  ...NATIVE_HEADS,
  "cross",
  "plus",
  "socket",
  "half_top",
  "half_bottom",
  "zero_one",
  "zero_many",
  "one_one",
  "async",
]);

/**
 * Shape name → how the PlantUML element keyword of the same name is drawn.
 * @type {Map<string, import("./parse.mjs").ElementKind>}
 */
const SHAPES = new Map(
  DESCRIPTIVE_KEYWORDS.filter(([keyword]) => /^[a-z]+$/.test(keyword) && keyword !== "together"),
);
SHAPES.delete("rect");
SHAPES.delete("portin");
SHAPES.delete("portout");

/** The names of the statuses, for the JSON Schema test and for hosts. */
export const GRAPH_DATA_STATUSES = STATUS_STATES;

/** The names the format defines, for the JSON Schema test and for hosts. */
export const GRAPH_DATA_SHAPES = Object.freeze([...SHAPES.keys()]);
/** Arrowhead names accepted by `startHead` and `endHead`. */
export const GRAPH_DATA_HEADS = Object.freeze([...HEADS]);

const NODE_FIELDS = new Set([
  "id",
  "label",
  "shape",
  "parent",
  "group",
  "description",
  "stereotypes",
  "link",
  "tooltip",
  "classes",
  "hook",
  "colors",
  "line",
  "lineWidth",
  "status",
  "badges",
  "position",
]);
const EDGE_FIELDS = new Set([
  "id",
  "from",
  "to",
  "label",
  "fromLabel",
  "toLabel",
  "startHead",
  "endHead",
  "classes",
  "hook",
  "colors",
  "line",
  "lineWidth",
]);
const COLOR_FIELDS = new Set(["fill", "stroke", "text"]);
const EDGE_COLOR_FIELDS = new Set(["stroke"]);
const STATUS_FIELDS = new Set(["state", "text"]);
const POSITION_FIELDS = new Set(["x", "y"]);
const ROOT_FIELDS = new Set(["$schema", "version", "title", "direction", "nodes", "edges"]);

/** Field names by object, as documented in `docs/graph-data.schema.json`. */
export const GRAPH_DATA_FIELDS = Object.freeze({
  root: Object.freeze([...ROOT_FIELDS]),
  node: Object.freeze([...NODE_FIELDS]),
  edge: Object.freeze([...EDGE_FIELDS]),
  nodeColors: Object.freeze([...COLOR_FIELDS]),
  status: Object.freeze([...STATUS_FIELDS]),
  position: Object.freeze([...POSITION_FIELDS]),
  edgeColors: Object.freeze([...EDGE_COLOR_FIELDS]),
});

/**
 * The stages after parsing for graph data. Layout and drawing are those of
 * every graph diagram.
 * @type {import("../../core/pipeline.mjs").StructuredModule}
 */
export const graphDataModule = Object.freeze({
  kind: "graph",
  layout: (model, ctx) => layoutGraph(model, ctx.theme, undefined, ctx),
  draw: (model, canvas) => drawGraph(model, canvas),
  snapshot: snapshotLayout,
  collapse: collapseGroups,
});

/**
 * Hooks can bind to edges through this alias. The leading NUL cannot occur in
 * a node ID, so edge and node aliases never meet.
 * @param {string} id Internal edge number.
 */
const edgeAlias = (id) => `\u0000edge:${id}`;

/**
 * @typedef {object} Check
 * @property {import("../../core/registry.mjs").ModuleContext} ctx
 * @property {number} budget Characters of text still allowed in the whole document.
 */

/**
 * Validate graph data and build its model, hooks, tooltips, statuses and badges.
 * @param {unknown} data
 * @param {import("../../core/registry.mjs").ModuleContext} ctx
 * @returns {{ model: GraphModel, hooks: import("../../syntax/hooks.mjs").Hook[], tooltips: import("../../syntax/hooks.mjs").Tooltip[], statuses: import("../../syntax/hooks.mjs").Status[], badges: import("../../syntax/hooks.mjs").Badge[] }}
 * @throws {GraphDataError} For data that does not follow the format.
 * @throws {LimitError} For data above the configured limits.
 */
export function buildGraphModel(data, ctx) {
  /** @type {Check} */
  const check = { ctx, budget: ctx.limits.maxInputBytes };
  const root = object(data, "");
  if (own(root, "version") !== 1) fail("version", "must be 1");
  unknownFields(check, root, "", ROOT_FIELDS);
  const nodeList = own(root, "nodes");
  if (!Array.isArray(nodeList)) fail("nodes", "must be an array");
  if (nodeList.length > ctx.limits.maxNodes) tooMany("nodes", ctx.limits.maxNodes);
  const edgeList = own(root, "edges") ?? [];
  if (!Array.isArray(edgeList)) fail("edges", "must be an array");
  if (edgeList.length > ctx.limits.maxEdges) tooMany("edges", ctx.limits.maxEdges);

  const model = new GraphModel("graph");
  model.meta.literal = true;
  model.meta.title = optionalText(check, root, "", "title") ?? null;
  const direction = choice(root, "", "direction", new Set(["TB", "LR"]));
  model.meta.direction = direction === "LR" ? "LR" : "TB";
  model.direction = model.meta.direction;

  /** @type {import("../../syntax/hooks.mjs").Hook[]} */
  const hooks = [];
  /** @type {import("../../syntax/hooks.mjs").Tooltip[]} */
  const tooltips = [];
  /** @type {import("../../syntax/hooks.mjs").Status[]} */
  const statuses = [];
  /** @type {import("../../syntax/hooks.mjs").Badge[]} */
  const badges = [];
  /** @type {Map<string, string>} Hook ID → path where it was first used. */
  const hookIds = new Map();
  /** @param {string} path @param {{ target: string, classes: string[], hook: string | undefined }} spec */
  const addHook = (path, { target, classes, hook }) => {
    if (hook !== undefined) {
      const first = hookIds.get(hook);
      if (first !== undefined) fail(`${path}.hook`, `duplicate hook ID "${hook}" (see ${first})`);
      hookIds.set(hook, `${path}.hook`);
    }
    if (hook !== undefined || classes.length)
      hooks.push({
        // Viewers accept a token or this form as a name, so a hook without ID is named like one from a PlantUML line.
        name: hook ?? `@line:0:${hooks.length}`,
        id: hook,
        classes,
        selector: "alias",
        target,
        line: 0,
        hover: {},
        click: {},
      });
  };

  // Nodes: every field is checked here; parents are resolved afterwards, so a
  // child may come before its group.
  const count = nodeList.length;
  /** @type {import("../../model/graph.mjs").GraphNode[]} */
  const nodes = [];
  /** @type {Map<string, number>} */
  const indexOf = new Map();
  /** @type {(string | null)[]} */
  const parentIds = [];
  /** @type {(boolean | undefined)[]} */
  const groups = [];
  for (let i = 0; i < count; i++) {
    const path = `nodes[${i}]`;
    const item = object(nodeList[i], path);
    unknownFields(check, item, path, NODE_FIELDS);
    const id = identifier(check, item, path, "id");
    const previous = indexOf.get(id);
    if (previous !== undefined) fail(`${path}.id`, `duplicate ID "${id}" (see nodes[${previous}])`);
    const shapeName = choice(item, path, "shape", SHAPES) ?? "rectangle";
    const kind = /** @type {import("./parse.mjs").ElementKind} */ (SHAPES.get(shapeName));
    const group = flag(item, path, "group");
    const node = model.addNode(id, {
      label: optionalText(check, item, path, "label") ?? id,
      shape: kind.shape,
      role: kind.role,
      keyword: shapeName,
      container: kind.container === true || group === true,
      description: optionalText(check, item, path, "description") ?? "",
      stereotypes: list(item, path, "stereotypes", (value, at) => text(check, value, at)),
      colors: outline(item, path, colors(check, item, path, "colors", COLOR_FIELDS)),
      link: link(check, item, path),
      data: { literal: true, position: positionOf(check, item, path) },
    });
    nodes.push(node);
    indexOf.set(id, i);
    parentIds.push(parentOf(item, path));
    groups.push(group);
    addHook(path, { target: id, classes: hookClasses(item, path), hook: hookId(item, path) });
    const tip = optionalText(check, item, path, "tooltip");
    if (tip?.trim()) tooltips.push({ selector: "alias", target: id, text: tip, line: 0 });
    const status = statusOf(check, item, path);
    if (status) statuses.push({ target: id, ...status, line: 0 });
    for (const text of badgesOf(check, item, path)) badges.push({ target: id, text, line: 0 });
  }

  // Parents: unknown IDs first, then cycles, both in time linear in the nodes.
  const parents = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    const parent = parentIds[i];
    if (parent === null) continue;
    const at = indexOf.get(parent);
    if (at === undefined) fail(`nodes[${i}].parent`, `unknown node "${shown(parent)}"`);
    parents[i] = at;
  }
  rejectParentCycles(parents, nodes);
  rejectDeepNesting(parents);
  for (let i = 0; i < count; i++) {
    if (parents[i] >= 0) model.reparent(nodes[i], nodes[parents[i]]);
  }
  for (let i = 0; i < count; i++) {
    if (!nodes[i].children.length) continue;
    if (groups[i] === false)
      fail(`nodes[${i}].group`, "must not be false for a node that contains other nodes");
    nodes[i].container = true;
  }

  // Edges. The public ID comes from identifyGraph(): the author's ID, or <from>-><to>#<n>.
  /** @type {Map<string, string>} Author ID → path where it was given. */
  const authorIds = new Map();
  for (let i = 0; i < edgeList.length; i++) {
    const path = `edges[${i}]`;
    const item = object(edgeList[i], path);
    unknownFields(check, item, path, EDGE_FIELDS);
    const from = endpoint(item, path, "from", indexOf);
    const to = endpoint(item, path, "to", indexOf);
    const author = own(item, "id") === undefined ? undefined : identifier(check, item, path, "id");
    if (author !== undefined) {
      const first = authorIds.get(author);
      if (first !== undefined) fail(`${path}.id`, `duplicate ID "${author}" (see ${first})`);
      authorIds.set(author, `${path}.id`);
    }
    const spec = colors(check, item, path, "colors", EDGE_COLOR_FIELDS);
    const edge = model.connect(from, to, {
      authorId: author,
      startHead: choice(item, path, "startHead", HEADS) ?? null,
      endHead: choice(item, path, "endHead", HEADS) ?? null,
      lineStyle: choice(item, path, "line", LINE_STYLES) ?? "solid",
      thickness: lineWidth(item, path) ?? null,
      color: spec.stroke ?? null,
      label: optionalText(check, item, path, "label") ?? null,
      fromLabel: optionalText(check, item, path, "fromLabel") ?? null,
      toLabel: optionalText(check, item, path, "toLabel") ?? null,
      data: { literal: true },
    });
    const classes = hookClasses(item, path);
    const hook = hookId(item, path);
    if (hook !== undefined || classes.length) edge.data.hookAlias = edgeAlias(edge.id);
    addHook(path, { target: edgeAlias(edge.id), classes, hook });
  }
  return { model, hooks, tooltips, statuses, badges };
}

/**
 * One line of text without control characters, for the texts next to a symbol.
 * @param {Check} check
 * @param {unknown} value
 * @param {string} at
 * @param {number} max
 * @returns {string}
 */
function shortText(check, value, at, max) {
  if (typeof value !== "string") fail(at, "must be a string");
  if (value.length > max) tooLong(at, max);
  if (!value.trim()) fail(at, "must not be empty");
  if (ID_CONTROL.test(value)) fail(at, "must be one line without control characters");
  spend(check, value.length, at);
  return value;
}

/**
 * The status of a node, or undefined.
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @returns {{ state: import("../../draw/status.mjs").StatusState, text?: string } | undefined}
 */
function statusOf(check, item, path) {
  const raw = own(item, "status");
  if (raw === undefined) return undefined;
  const at = `${path}.status`;
  const value = object(raw, at);
  unknownFields(check, value, at, STATUS_FIELDS);
  if (own(value, "state") === undefined) fail(`${at}.state`, "is required");
  const state = /** @type {import("../../draw/status.mjs").StatusState} */ (
    choice(value, at, "state", new Set(STATUS_STATES))
  );
  const text = own(value, "text");
  return text === undefined
    ? { state }
    : { state, text: shortText(check, text, `${at}.text`, MAX_STATUS_TEXT) };
}

/**
 * The badges of a node.
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @returns {string[]}
 */
function badgesOf(check, item, path) {
  const raw = own(item, "badges");
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`${path}.badges`, "must be an array");
  if (raw.length > MAX_BADGES) tooMany(`${path}.badges`, MAX_BADGES);
  return raw.map((value, j) => shortText(check, value, `${path}.badges[${j}]`, MAX_BADGE_LENGTH));
}

/**
 * The position of a node or group, or undefined.
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @returns {import("../../model/positions.mjs").Position | undefined}
 */
function positionOf(check, item, path) {
  const raw = own(item, "position");
  if (raw === undefined) return undefined;
  const at = `${path}.position`;
  const value = object(raw, at);
  unknownFields(check, value, at, POSITION_FIELDS);
  const { maxCoordinate } = POSITION_LIMITS;
  const read = (/** @type {string} */ key) => {
    const n = own(value, key);
    if (typeof n !== "number" || !(Math.abs(n) <= maxCoordinate))
      fail(`${at}.${key}`, `must be a number from -${maxCoordinate} to ${maxCoordinate}`);
    return n;
  };
  return { x: read("x"), y: read("y") };
}

/**
 * Add the outline of a node, from `line` and `lineWidth`, to its colours.
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {import("../../syntax/color.mjs").ColorSpec} spec
 * @returns {import("../../syntax/color.mjs").ColorSpec}
 */
function outline(item, path, spec) {
  const line = choice(item, path, "line", LINE_STYLES);
  if (line) spec.strokeStyle = /** @type {GraphDataLine} */ (line);
  const width = lineWidth(item, path);
  if (width !== undefined) spec.strokeWidth = width;
  return spec;
}

/**
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @returns {number | undefined}
 */
function lineWidth(item, path) {
  const width = own(item, "lineWidth");
  if (width === undefined) return undefined;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > MAX_LINE_WIDTH)
    fail(`${path}.lineWidth`, `must be a number above 0 and at most ${MAX_LINE_WIDTH}`);
  return width;
}

/**
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @returns {string}
 */
function identifier(check, item, path, name) {
  const value = own(item, name);
  if (typeof value !== "string") fail(`${path}.${name}`, "must be a string");
  if (!value) fail(`${path}.${name}`, "must not be empty");
  if (value.length > MAX_ID_LENGTH) tooLong(`${path}.${name}`, MAX_ID_LENGTH);
  if (ID_CONTROL.test(value)) fail(`${path}.${name}`, "must not contain control characters");
  if (value === RESERVED_ID) fail(`${path}.${name}`, `"${RESERVED_ID}" is reserved`);
  spend(check, value.length, `${path}.${name}`);
  return value;
}

/**
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @param {Map<string, number>} known
 */
function endpoint(item, path, name, known) {
  const value = own(item, name);
  if (typeof value !== "string") fail(`${path}.${name}`, "must be a string");
  if (!known.has(value)) fail(`${path}.${name}`, `unknown node "${shown(value)}"`);
  return value;
}

/**
 * The `parent` ID, or null for a top-level node. Whether it exists is checked once all nodes are known.
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @returns {string | null}
 */
function parentOf(item, path) {
  const value = own(item, "parent") ?? null;
  if (value === null) return null;
  if (typeof value !== "string") fail(`${path}.parent`, "must be a string or null");
  if (value.length > MAX_ID_LENGTH) tooLong(`${path}.parent`, MAX_ID_LENGTH);
  return value;
}

/**
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @returns {boolean | undefined}
 */
function flag(item, path, name) {
  const value = own(item, name);
  if (value !== undefined && typeof value !== "boolean")
    fail(`${path}.${name}`, "must be true or false");
  return /** @type {boolean | undefined} */ (value);
}

/** @param {Record<string, unknown>} item @param {string} path */
function hookId(item, path) {
  const value = own(item, "hook");
  return value === undefined ? undefined : hookName(value, `${path}.hook`);
}

/**
 * @param {unknown} value
 * @param {string} at
 * @returns {string}
 */
function hookName(value, at) {
  if (typeof value !== "string") fail(at, "must be a string");
  if (value.length > MAX_HOOK_LENGTH) tooLong(at, MAX_HOOK_LENGTH);
  if (!HOOK_NAME.test(value))
    fail(at, "must start with a letter or _ and use only letters, digits, _ and -");
  return value;
}

/** @param {Record<string, unknown>} item @param {string} path */
function hookClasses(item, path) {
  return [...new Set(list(item, path, "classes", hookName))];
}

/** @param {Check} check @param {Record<string, unknown>} item @param {string} path */
function link(check, item, path) {
  const value = own(item, "link");
  if (value === undefined) return null;
  if (typeof value !== "string") fail(`${path}.link`, "must be a string");
  if (value.length > MAX_LINK_LENGTH) tooLong(`${path}.link`, MAX_LINK_LENGTH);
  if (!LINK.test(value)) fail(`${path}.link`, "must be an http, https or mailto URL");
  spend(check, value.length, `${path}.link`);
  return value;
}

/**
 * Reject a parent chain that leads back to itself. Each node is visited once,
 * and the walk is a loop, so deep chains cannot overflow the stack.
 * @param {Int32Array} parents Index of each node's parent, or -1.
 * @param {import("../../model/graph.mjs").GraphNode[]} nodes
 */
function rejectParentCycles(parents, nodes) {
  // 0 = not seen, 1 = on the walk in progress, 2 = known to reach a top-level node.
  const state = new Uint8Array(parents.length);
  for (let start = 0; start < parents.length; start++) {
    if (state[start]) continue;
    /** @type {number[]} */
    const walk = [];
    let at = start;
    while (at >= 0 && state[at] === 0) {
      state[at] = 1;
      walk.push(at);
      at = parents[at];
    }
    if (at >= 0 && state[at] === 1) {
      // Report the cycle from its first node in the list, whichever node the walk met first.
      const found = walk.slice(walk.indexOf(at));
      let first = 0;
      for (let k = 1; k < found.length; k++) if (found[k] < found[first]) first = k;
      const cycle = [...found.slice(first), ...found.slice(0, first)];
      const ids = cycle.slice(0, 6).map((i) => `"${shown(nodes[i].id)}"`);
      fail(
        `nodes[${cycle[0]}].parent`,
        cycle.length === 1
          ? "a node cannot be its own parent"
          : `parent cycle ${ids.join(" -> ")}${cycle.length > 6 ? " -> ..." : ""} -> "${shown(nodes[cycle[0]].id)}"`,
      );
    }
    for (const i of walk) state[i] = 2;
  }
}

/**
 * Reject nodes inside more than {@link MAX_NESTING} groups. Needs a parent
 * structure without cycles. Linear, and a loop for the same reason as above.
 * @param {Int32Array} parents Index of each node's parent, or -1.
 */
function rejectDeepNesting(parents) {
  const depth = new Int32Array(parents.length).fill(-1);
  for (let start = 0; start < parents.length; start++) {
    /** @type {number[]} */
    const walk = [];
    let at = start;
    while (at >= 0 && depth[at] < 0) {
      walk.push(at);
      at = parents[at];
    }
    let level = at >= 0 ? depth[at] + 1 : 0;
    for (let k = walk.length - 1; k >= 0; k--, level++) {
      depth[walk[k]] = level;
      if (level > MAX_NESTING)
        throw new LimitError(
          `nodes[${walk[k]}].parent: nested inside more than ${MAX_NESTING} groups`,
        );
    }
  }
}

/**
 * Read the optional colours of an object. Only the strict colour forms pass.
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @param {Set<string>} fields
 * @returns {import("../../syntax/color.mjs").ColorSpec}
 */
function colors(check, item, path, name, fields) {
  /** @type {import("../../syntax/color.mjs").ColorSpec} */
  const spec = {};
  const raw = own(item, name);
  if (raw === undefined) return spec;
  const at = `${path}.${name}`;
  const value = object(raw, at);
  unknownFields(check, value, at, fields);
  for (const key of fields) {
    const color = own(value, key);
    if (color === undefined) continue;
    if (typeof color !== "string") fail(`${at}.${key}`, "must be a string");
    const parsed = parseStrictColor(color);
    if (!parsed)
      fail(`${at}.${key}`, 'must be a colour name, "transparent" or a hex value such as "#ff8800"');
    /** @type {any} */ (spec)[key] = parsed;
  }
  return spec;
}

/**
 * Read an optional array of values.
 * @template T
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @param {(value: unknown, at: string) => T} read
 * @returns {T[]}
 */
function list(item, path, name, read) {
  const raw = own(item, name);
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`${path}.${name}`, "must be an array");
  if (raw.length > MAX_LIST) tooMany(`${path}.${name}`, MAX_LIST);
  return raw.map((value, j) => read(value, `${path}.${name}[${j}]`));
}

/**
 * Read a text that is shown as written: line breaks are kept, other control
 * characters are removed with a warning.
 * @param {Check} check
 * @param {unknown} value
 * @param {string} at
 * @returns {string}
 */
function text(check, value, at) {
  if (typeof value !== "string") fail(at, "must be a string");
  const max = check.ctx.limits.maxTextLength;
  if (value.length > max) tooLong(at, max);
  spend(check, value.length, at);
  const lines = value.replace(/\r\n?/g, "\n");
  if (!CONTROL.test(lines)) return lines;
  warn(check, at, "control characters were removed");
  return lines.replace(CONTROLS, "");
}

/**
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @returns {string | undefined}
 */
function optionalText(check, item, path, name) {
  const value = own(item, name);
  return value === undefined ? undefined : text(check, value, join(path, name));
}

/**
 * Read an optional value that must be one of a fixed set.
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @param {{ has(value: string): boolean } & Iterable<any>} allowed
 * @returns {string | undefined}
 */
function choice(item, path, name, allowed) {
  const value = own(item, name);
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.has(value)) {
    const names = [...allowed].map((entry) => (Array.isArray(entry) ? entry[0] : entry));
    fail(join(path, name), `must be one of ${names.join(", ")}`);
  }
  return value;
}

/**
 * Count text against the budget of the whole document.
 * @param {Check} check
 * @param {number} length
 * @param {string} at
 */
function spend(check, length, at) {
  check.budget -= length;
  if (check.budget < 0)
    throw new LimitError(
      `${at}: the text in the graph data exceeds ${check.ctx.limits.maxInputBytes} characters`,
    );
}

/**
 * Report fields the format does not define. They are ignored, or rejected in
 * strict mode. The path is the field itself.
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {Set<string>} known
 */
function unknownFields(check, item, path, known) {
  for (const key of Object.keys(item)) {
    if (!known.has(key)) warn(check, join(path, shown(key)), "unknown field");
  }
}

/**
 * @param {Check} check
 * @param {string} path
 * @param {string} message
 */
function warn(check, path, message) {
  const { diagnostics } = check.ctx;
  if (diagnostics.strict) fail(path, message);
  diagnostics.warn(`${path}: ${message}`);
}

/**
 * A plain object: literal or `JSON.parse` output, not a class instance.
 * @param {unknown} value
 * @param {string} path
 * @returns {Record<string, unknown>}
 */
function object(value, path) {
  const proto = value !== null && typeof value === "object" ? Object.getPrototypeOf(value) : 0;
  if (proto !== Object.prototype && proto !== null) fail(path, "must be an object");
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * Own property only, so values on `Object.prototype` never leak in. `null`
 * means the same as a missing field.
 * @param {Record<string, unknown>} item
 * @param {string} name
 */
function own(item, name) {
  const value = Object.hasOwn(item, name) ? item[name] : undefined;
  return value === null ? undefined : value;
}

/** @param {string} path @param {string} name */
function join(path, name) {
  return path ? `${path}.${name}` : name;
}

/** @param {string} value ID text for a message: short, quoted by the caller. */
function shown(value) {
  const text = value.length > 60 ? `${value.slice(0, 57)}...` : value;
  return text.replace(CONTROLS, "?").replaceAll("\n", "?");
}

/**
 * Everything over a limit is a {@link LimitError} that names the path.
 * @param {string} path
 * @param {number} max
 * @returns {never}
 */
function tooLong(path, max) {
  throw new LimitError(`${path}: longer than ${max} characters`);
}

/**
 * @param {string} path
 * @param {number} max
 * @returns {never}
 */
function tooMany(path, max) {
  throw new LimitError(`${path}: more than ${max} entries`);
}

/**
 * @param {string} path
 * @param {string} message
 * @returns {never}
 */
function fail(path, message) {
  throw new GraphDataError(path, message);
}
