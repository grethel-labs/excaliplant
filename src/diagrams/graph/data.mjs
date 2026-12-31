/**
 * Graph data: structured JSON input for `renderGraph`. The data is checked
 * and turned into the same {@link GraphModel} the PlantUML parsers build, so
 * layout, drawing, hooks and tooltips are shared. No PlantUML text is
 * generated. Not to be confused with `@startjson`, which draws a JSON
 * document as tables.
 * @module diagrams/graph/data
 */

import { GraphDataError, LimitError } from "../../core/errors.mjs";
import { NATIVE_HEADS } from "../../draw/canvas.mjs";
import { GraphModel } from "../../model/graph.mjs";
import { parseColor } from "../../syntax/color.mjs";
import { drawGraph } from "./draw.mjs";
import { layoutGraph } from "./layout.mjs";
import { DESCRIPTIVE_KEYWORDS } from "./parse.mjs";

/**
 * The node shapes of graph data. They are the PlantUML element keywords of
 * component and deployment diagrams.
 * @typedef {"actor" | "agent" | "artifact" | "boundary" | "card" | "circle" | "cloud" | "collections" | "component" | "control" | "database" | "entity" | "file" | "folder" | "frame" | "hexagon" | "interface" | "label" | "node" | "package" | "person" | "process" | "queue" | "rectangle" | "stack" | "storage" | "usecase" | "action" | "port"} GraphDataShape
 */

/**
 * Colours of a node or group. Each is a colour name (`red`) or a hex value (`#ff8800`).
 * @typedef {object} GraphDataColors
 * @property {string} [fill]
 * @property {string} [stroke]
 * @property {string} [text]
 * @property {"solid" | "dashed" | "dotted"} [strokeStyle]
 * @property {number} [strokeWidth]
 */

/**
 * A node. A node that is the `parent` of another node is drawn as a group.
 * @typedef {object} GraphDataNode
 * @property {string} id Stable ID chosen by the author. Unique among nodes.
 * @property {string} [label] Text shown in the node, as written. Defaults to the ID.
 * @property {GraphDataShape} [shape] Defaults to `rectangle`.
 * @property {string | null} [parent] ID of the group that contains this node.
 * @property {string} [description] Second text block under the label, as written.
 * @property {string[]} [stereotypes] Shown as `«name»` above the label.
 * @property {string} [link] An `http:`, `https:` or `mailto:` URL.
 * @property {string} [tooltip] Plain text tooltip.
 * @property {string[]} [classes] Hook classes.
 * @property {string} [hook] Hook ID.
 * @property {GraphDataColors} [colors]
 */

/**
 * @typedef {object} GraphDataEdgeColors
 * @property {string} [stroke] Colour of the line and of its labels.
 */

/**
 * An arrowhead name: `arrow`, `triangle`, `triangle_outline`, `diamond`, `diamond_outline`,
 * `bar`, `dot`, `circle`, `circle_outline`, `cross`, `plus`, `socket`, `crowfoot_one`,
 * `crowfoot_many`, `crowfoot_one_or_many`, `zero_one`, `zero_many`, `one_one`,
 * `half_top`, `half_bottom` or `async`.
 * @typedef {string} GraphDataHead
 */

/**
 * @typedef {object} GraphDataEdge
 * @property {string} [id] Stable ID chosen by the author. Unique among edges. Without it the edge is `<from>-><to>#<n>`.
 * @property {string} from ID of the node or group where the edge starts.
 * @property {string} to ID of the node or group where the edge ends.
 * @property {string} [label] Text on the edge, as written.
 * @property {string} [fromLabel] Text near the start, as written.
 * @property {string} [toLabel] Text near the end, as written.
 * @property {"solid" | "dashed" | "dotted"} [line] Defaults to `solid`.
 * @property {GraphDataHead} [startHead] No head by default.
 * @property {GraphDataHead} [endHead] No head by default.
 * @property {string[]} [classes] Hook classes.
 * @property {string} [hook] Hook ID.
 * @property {GraphDataEdgeColors} [colors]
 */

/**
 * Structured input of `renderGraph`.
 * @typedef {object} GraphData
 * @property {string} [$schema] Ignored. Lets editors link the JSON Schema.
 * @property {1} version
 * @property {string} [title] Shown above the diagram, as written.
 * @property {"TB" | "LR"} [direction] Top to bottom (default) or left to right.
 * @property {GraphDataNode[]} nodes
 * @property {GraphDataEdge[]} [edges]
 */

/** Longest node, edge and hook ID in characters. */
const MAX_ID_LENGTH = 256;
/** Most groups a node can sit inside. ELK recurses per level and overflows the stack not far above this. */
const MAX_NESTING = 64;
/** Most stereotypes and hook classes per element. */
const MAX_LIST = 32;
const MAX_LINK_LENGTH = 2048;
const MAX_COLOR_LENGTH = 64;
/** Same grammar as `@hook` IDs and classes. */
const HOOK_NAME = /^[A-Za-z_][\w-]{0,63}$/;
const LINK = /^(?:https?:|mailto:)[^\s\u0000-\u001f\u007f-\u009f]+$/i;
// Controls other than tab and newline (C0, DEL, C1).
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const CONTROLS = new RegExp(CONTROL.source, "g");
const ID_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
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

/** The names the format defines, for the JSON Schema test and for hosts. */
export const GRAPH_DATA_SHAPES = Object.freeze([...SHAPES.keys()]);
/** Arrowhead names accepted by `startHead` and `endHead`. */
export const GRAPH_DATA_HEADS = Object.freeze([...HEADS]);

const NODE_FIELDS = new Set([
  "id",
  "label",
  "shape",
  "parent",
  "description",
  "stereotypes",
  "link",
  "tooltip",
  "classes",
  "hook",
  "colors",
]);
const EDGE_FIELDS = new Set([
  "id",
  "from",
  "to",
  "label",
  "fromLabel",
  "toLabel",
  "line",
  "startHead",
  "endHead",
  "classes",
  "hook",
  "colors",
]);
const COLOR_FIELDS = new Set(["fill", "stroke", "text", "strokeStyle", "strokeWidth"]);
const EDGE_COLOR_FIELDS = new Set(["stroke"]);
const ROOT_FIELDS = new Set(["$schema", "version", "title", "direction", "nodes", "edges"]);

/** Field names by object, as documented in `docs/graph-data.schema.json`. */
export const GRAPH_DATA_FIELDS = Object.freeze({
  root: Object.freeze([...ROOT_FIELDS]),
  node: Object.freeze([...NODE_FIELDS]),
  edge: Object.freeze([...EDGE_FIELDS]),
  nodeColors: Object.freeze([...COLOR_FIELDS]),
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
});

/**
 * Hooks can bind to edges through this alias. The leading NUL cannot occur in
 * a node ID, so edge and node aliases never meet.
 * @param {string} key Edge key.
 */
const edgeAlias = (key) => `\u0000edge:${key}`;

/**
 * @typedef {object} Check
 * @property {import("../../core/registry.mjs").ModuleContext} ctx
 * @property {number} budget Characters of text still allowed in the whole document.
 */

/**
 * Validate graph data and build its model, hooks and tooltips.
 * @param {unknown} data
 * @param {import("../../core/registry.mjs").ModuleContext} ctx
 * @returns {{ model: GraphModel, hooks: import("../../syntax/hooks.mjs").Hook[], tooltips: import("../../syntax/hooks.mjs").Tooltip[] }}
 * @throws {GraphDataError} For data that does not follow the format.
 * @throws {LimitError} For data above the configured limits.
 */
export function buildGraphModel(data, ctx) {
  /** @type {Check} */
  const check = { ctx, budget: ctx.limits.maxInputBytes };
  const root = object(data, "");
  unknownFields(check, root, "", ROOT_FIELDS);
  if (own(root, "version") !== 1) fail("version", "must be 1");
  const nodeList = own(root, "nodes");
  if (!Array.isArray(nodeList)) fail("nodes", "must be an array");
  if (nodeList.length > ctx.limits.maxNodes)
    throw new LimitError(`More than ${ctx.limits.maxNodes} nodes`);
  const edgeList = own(root, "edges") ?? [];
  if (!Array.isArray(edgeList)) fail("edges", "must be an array");
  if (edgeList.length > ctx.limits.maxEdges)
    throw new LimitError(`More than ${ctx.limits.maxEdges} edges`);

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
  for (let i = 0; i < count; i++) {
    const path = `nodes[${i}]`;
    const item = object(nodeList[i], path);
    unknownFields(check, item, path, NODE_FIELDS);
    const id = identifier(check, item, path, "id");
    const previous = indexOf.get(id);
    if (previous !== undefined) fail(`${path}.id`, `duplicate ID "${id}" (see nodes[${previous}])`);
    const shapeName = choice(item, path, "shape", SHAPES) ?? "rectangle";
    const kind = /** @type {import("./parse.mjs").ElementKind} */ (SHAPES.get(shapeName));
    const parent = parentOf(item, path);
    const node = model.addNode(id, {
      label: optionalText(check, item, path, "label") ?? id,
      shape: kind.shape,
      role: kind.role,
      keyword: shapeName,
      container: kind.container === true,
      description: optionalText(check, item, path, "description") ?? "",
      stereotypes: list(check, item, path, "stereotypes", (value, at) => text(check, value, at)),
      colors: colors(check, item, path, "colors", COLOR_FIELDS, true),
      link: link(check, item, path),
      data: { literal: true },
    });
    nodes.push(node);
    indexOf.set(id, i);
    parentIds.push(parent);
    const classes = hookClasses(check, item, path);
    addHook(path, {
      target: id,
      classes,
      hook: hookId(item, path),
    });
    const tip = optionalText(check, item, path, "tooltip");
    if (tip?.trim()) tooltips.push({ selector: "alias", target: id, text: tip, line: 0 });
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
  for (const node of nodes) if (node.children.length) node.container = true;

  // Edges.
  /** @type {Map<string, number>} Ordered pair → edges without an ID seen so far. */
  const pairs = new Map();
  /** @type {Map<string, string>} Edge key → path where it was defined. */
  const keys = new Map();
  for (let i = 0; i < edgeList.length; i++) {
    const path = `edges[${i}]`;
    const item = object(edgeList[i], path);
    unknownFields(check, item, path, EDGE_FIELDS);
    const from = endpoint(item, path, "from", indexOf);
    const to = endpoint(item, path, "to", indexOf);
    const author = own(item, "id") === undefined ? undefined : identifier(check, item, path, "id");
    // Edges with an ID of their own do not count: adding one never renames another edge.
    const key = author ?? derivedKey(pairs, from, to);
    const first = keys.get(key);
    if (first !== undefined)
      fail(
        author === undefined ? path : `${path}.id`,
        author === undefined
          ? `its default ID "${shown(key)}" is already used by ${first}; give it an id`
          : `duplicate ID "${key}" (see ${first})`,
      );
    keys.set(key, author === undefined ? path : `${path}.id`);
    const head = (/** @type {string} */ name) => {
      const value = choice(item, path, name, HEADS);
      return value ?? null;
    };
    const edge = model.connect(from, to, {
      startHead: head("startHead"),
      endHead: head("endHead"),
      lineStyle: choice(item, path, "line", LINE_STYLES) ?? "solid",
      color: colors(check, item, path, "colors", EDGE_COLOR_FIELDS, false).stroke ?? null,
      label: optionalText(check, item, path, "label") ?? null,
      fromLabel: optionalText(check, item, path, "fromLabel") ?? null,
      toLabel: optionalText(check, item, path, "toLabel") ?? null,
      data: { literal: true, key },
    });
    const classes = hookClasses(check, item, path);
    const hook = hookId(item, path);
    if (hook !== undefined || classes.length) edge.data.hookAlias = edgeAlias(key);
    addHook(path, { target: edgeAlias(key), classes, hook });
  }
  return { model, hooks, tooltips };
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
  if (value.length > MAX_ID_LENGTH)
    fail(`${path}.${name}`, `must have at most ${MAX_ID_LENGTH} characters`);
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
 * `<from>-><to>#<n>`, where n counts the edges without an ID of the same ordered pair, from 1.
 * @param {Map<string, number>} pairs
 * @param {string} from
 * @param {string} to
 */
function derivedKey(pairs, from, to) {
  const pair = `${from}\u0000${to}`;
  const n = (pairs.get(pair) ?? 0) + 1;
  pairs.set(pair, n);
  return `${from}->${to}#${n}`;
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
  if (value.length > MAX_ID_LENGTH) fail(`${path}.parent`, "is too long");
  return value;
}

/** @param {Record<string, unknown>} item @param {string} path */
function hookId(item, path) {
  const value = own(item, "hook");
  if (value === undefined) return undefined;
  if (typeof value !== "string") fail(`${path}.hook`, "must be a string");
  if (!HOOK_NAME.test(value))
    fail(`${path}.hook`, "must start with a letter or _ and use only letters, digits, _ and -");
  return value;
}

/** @param {Check} check @param {Record<string, unknown>} item @param {string} path */
function hookClasses(check, item, path) {
  const names = list(check, item, path, "classes", (value, at) => {
    if (typeof value !== "string") fail(at, "must be a string");
    if (!HOOK_NAME.test(value))
      fail(at, "must start with a letter or _ and use only letters, digits, _ and -");
    return value;
  });
  return [...new Set(names)];
}

/** @param {Check} check @param {Record<string, unknown>} item @param {string} path */
function link(check, item, path) {
  const value = own(item, "link");
  if (value === undefined) return null;
  if (typeof value !== "string") fail(`${path}.link`, "must be a string");
  if (value.length > MAX_LINK_LENGTH)
    fail(`${path}.link`, `must have at most ${MAX_LINK_LENGTH} characters`);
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
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @param {Set<string>} fields
 * @param {boolean} full Whether the object can set strokes beyond the colour.
 * @returns {import("../../syntax/color.mjs").ColorSpec}
 */
function colors(check, item, path, name, fields, full) {
  /** @type {import("../../syntax/color.mjs").ColorSpec} */
  const spec = {};
  const raw = own(item, name);
  if (raw === undefined) return spec;
  const at = `${path}.${name}`;
  const value = object(raw, at);
  unknownFields(check, value, at, fields);
  for (const key of ["fill", "stroke", "text"]) {
    if (!fields.has(key)) continue;
    const color = own(value, key);
    if (color === undefined) continue;
    if (typeof color !== "string") fail(`${at}.${key}`, "must be a string");
    const parsed = color.length > MAX_COLOR_LENGTH ? null : parseColor(color);
    if (!parsed) fail(`${at}.${key}`, 'must be a colour name or hex value such as "#ff8800"');
    /** @type {any} */ (spec)[key] = parsed;
  }
  if (!full) return spec;
  const strokeStyle = choice(value, at, "strokeStyle", LINE_STYLES);
  if (strokeStyle) spec.strokeStyle = /** @type {"solid" | "dashed" | "dotted"} */ (strokeStyle);
  const width = own(value, "strokeWidth");
  if (width !== undefined) {
    if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 20)
      fail(`${at}.strokeWidth`, "must be a number above 0 and at most 20");
    spec.strokeWidth = width;
  }
  return spec;
}

/**
 * Read an optional array of values.
 * @template T
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {string} name
 * @param {(value: unknown, at: string) => T} read
 * @returns {T[]}
 */
function list(check, item, path, name, read) {
  const raw = own(item, name);
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`${path}.${name}`, "must be an array");
  if (raw.length > MAX_LIST) fail(`${path}.${name}`, `must have at most ${MAX_LIST} entries`);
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
  if (value.length > max) throw new LimitError(`${at}: longer than ${max} characters`);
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
  return value === undefined ? undefined : text(check, value, path ? `${path}.${name}` : name);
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
  const at = path ? `${path}.${name}` : name;
  if (typeof value !== "string" || !allowed.has(value)) {
    const names = [...allowed].map((entry) => (Array.isArray(entry) ? entry[0] : entry));
    fail(at, `must be one of ${names.join(", ")}`);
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
 * Report fields the format does not define. They are ignored, or rejected in strict mode.
 * @param {Check} check
 * @param {Record<string, unknown>} item
 * @param {string} path
 * @param {Set<string>} known
 */
function unknownFields(check, item, path, known) {
  for (const key of Object.keys(item)) {
    if (!known.has(key)) warn(check, path, `unknown field ${JSON.stringify(key.slice(0, 40))}`);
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
  diagnostics.warn(`${path || "Graph data"}: ${message}`);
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
 * Own property only, so values on `Object.prototype` never leak in.
 * @param {Record<string, unknown>} item
 * @param {string} name
 */
function own(item, name) {
  return Object.hasOwn(item, name) ? item[name] : undefined;
}

/** @param {string} value ID text for a message: short, quoted by the caller. */
function shown(value) {
  const text = value.length > 60 ? `${value.slice(0, 57)}...` : value;
  return text.replace(CONTROLS, "?").replaceAll("\n", "?");
}

/**
 * @param {string} path
 * @param {string} message
 * @returns {never}
 */
function fail(path, message) {
  throw new GraphDataError(path, message);
}
