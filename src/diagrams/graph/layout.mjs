/**
 * Graph sizing and ELK layout. Node geometry (text blocks, compartments,
 * icon sizes) is computed once here and reused by the draw step, so the
 * layout always reserves exactly the space the renderer needs.
 * @module diagrams/graph/layout
 */

import { layoutText } from "../../layout/measure.mjs";
import { shape as shapeDef } from "../../draw/shapes.mjs";
import { roleStyle } from "../../draw/theme.mjs";
import { explicitSkinText } from "../../syntax/skin.mjs";
import { GROUP_PADDING, groupMinimum, groupTop, tidyRoutes } from "./route.mjs";
import { LOOP_REACH, growForLoops, isLoop, loopsOf, spreadLoops } from "./loops.mjs";
import { runElk } from "./elk_runner.mjs";
import { planComponents } from "./components.mjs";
import { arrangeGraph } from "./arrange.mjs";
import { coveredBy, pinNodes } from "./pins.mjs";
import { readLayout, snapshotLayout } from "../../model/layout_snapshot.mjs";
import { hiddenPositions, readPositions, warnCovered } from "../../model/positions.mjs";
import { tabHeight, withToggle } from "./toggle.mjs";
import { restoreWrapping, usableWrapping, wrappingInput } from "./wrapping.mjs";
import { arrangeRows } from "./rows.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../layout/measure.mjs").RichLayout} RichLayout */

/**
 * @typedef {object} ClassGeo
 * @property {"class"} kind
 * @property {RichLayout | null} stereo
 * @property {RichLayout} name
 * @property {RichLayout | null} generics
 * @property {{ char: string, color: string } | null} spot
 * @property {number} headerHeight
 * @property {{ title: RichLayout | null, separator: string, rows: { text: RichLayout, member: import("../../model/graph.mjs").Member }[], height: number }[]} compartments
 * @property {{ key: RichLayout, value: RichLayout }[] | null} table
 * @property {number} tableKeyWidth
 */

/**
 * @typedef {object} BoxGeo
 * @property {"box"} kind
 * @property {RichLayout[]} blocks Stereotype, label, description blocks (stacked).
 * @property {number} textWidth
 * @property {number} textHeight
 * @property {"inside" | "below"} placement
 * @property {[number, number] | null} icon
 */

/**
 * @typedef {object} ContainerGeo
 * @property {"container"} kind
 * @property {RichLayout[]} blocks
 * @property {number} headerHeight
 * @property {number} minWidth
 */

const ICON_ROW = 16;

/**
 * Compute node geometry and size for every node.
 * @param {GraphModel} model
 * @param {import("../../draw/theme.mjs").Theme} theme
 * @param {GraphLayoutOptions["sizeNode"]} [sizeNode]
 */
export function sizeGraph(model, theme, sizeNode) {
  const hide = model.meta.hide;
  const hideStereo = hide.has("stereotype") || hide.has("stereotypes");
  resolveTextStyles(model, theme);
  for (const node of model.nodes.values()) {
    sizeNode?.(node, node.data.textStyle?.fontSize);
    const style = roleStyle(theme, node.role, node.data.textStyle);
    const fs = style.fontSize;
    // Structured input (`renderGraph`) shows its text as written.
    const literal = node.data.literal === true;
    // Internal marker stereotypes (bundled stdlib shims) are never displayed.
    const shown = literal
      ? node.stereotypes
      : node.stereotypes.filter((s) => !/^(c4|c4boundary)$/i.test(s));
    const stereo = !hideStereo && shown.length ? shown.map((s) => `«${s}»`).join(" ") : "";
    if (node.data.fixed) {
      node.width = node.data.fixed[0];
      node.height = node.data.fixed[1];
      node.data.geo = {
        kind: "box",
        blocks: [],
        textWidth: 0,
        textHeight: 0,
        placement: "inside",
        icon: null,
      };
      continue;
    }
    if (node.container) {
      /** @type {RichLayout[]} */
      const blocks = [];
      if (stereo) blocks.push(layoutText(stereo, { fontSize: fs * 0.75, literal }));
      if (node.label || node.data.toggle)
        blocks.push(
          withToggle(node, layoutText(node.label, { fontSize: fs, bold: true, literal })),
        );
      if (node.description)
        blocks.push(layoutText(node.description, { fontSize: fs * 0.8, literal }));
      const textH = blocks.reduce((s, b) => s + b.height, 0);
      const textW = Math.max(0, ...blocks.map((b) => b.width));
      const isPackage = node.shape === "package" || node.shape === "folder";
      const headerHeight =
        textH +
        (isPackage ? 14 : 16) +
        (node.shape === "node" ? 10 : 0) +
        (node.shape === "cloud" ? 16 : 0);
      node.data.geo = {
        kind: "container",
        blocks,
        headerHeight,
        minWidth: textW + (isPackage ? 40 : 32),
      };
      node.headerHeight = headerHeight;
      continue;
    }
    if (node.classHeader || node.data.table) {
      node.data.geo = classGeometry(node, fs, stereo, hide);
      continue;
    }
    const def = shapeDef(node.shape);
    /** @type {RichLayout[]} */
    const blocks = [];
    const isNote = node.shape === "note";
    if (stereo) blocks.push(layoutText(stereo, { fontSize: fs * 0.75, literal }));
    if (node.label || node.data.toggle)
      blocks.push(
        withToggle(
          node,
          layoutText(node.label, {
            fontSize: isNote ? fs * 0.875 : fs,
            align: isNote ? "left" : "center",
            maxWidth: isNote ? 320 : 360,
            // A collapsed group keeps the look of its title.
            ...(node.data.toggle && { bold: true }),
            literal,
          }),
        ),
      );
    if (node.description)
      blocks.push(
        layoutText(node.description, {
          fontSize: fs * 0.8,
          align: "center",
          maxWidth: 360,
          literal,
        }),
      );
    const textW = Math.max(0, ...blocks.map((b) => b.width));
    const textH = blocks.reduce((s, b) => s + b.height, 0) + Math.max(0, blocks.length - 1) * 4;
    if (def.label === "below") {
      const icon = /** @type {[number, number]} */ (def.icon ?? [32, 32]);
      node.width = Math.max(icon[0], textW + 4);
      node.height = icon[1] + (textH ? textH + 6 : 0);
      node.data.geo = {
        kind: "box",
        blocks,
        textWidth: textW,
        textHeight: textH,
        placement: "below",
        icon,
      };
      continue;
    }
    const [pt, pr, pb, pl] = def.pad;
    const min = def.min ?? [isNote ? 40 : 80, isNote ? 30 : 44];
    node.width = Math.max(min[0], textW + pl + pr + (node.data.padX ?? 0));
    node.height = Math.max(min[1], textH + pt + pb);
    if (node.shape === "port") {
      node.width = 14;
      node.height = 14;
    }
    node.data.geo = {
      kind: "box",
      blocks,
      textWidth: textW,
      textHeight: textH,
      placement: "inside",
      icon: null,
    };
  }
}

/**
 * Cascade text properties through the container hierarchy before sizing labels.
 * @param {GraphModel} model
 * @param {import("../../draw/theme.mjs").Theme} theme
 */
function resolveTextStyles(model, theme) {
  const pending = model.roots();
  for (let i = 0; i < pending.length; i++) {
    const node = pending[i];
    const own = explicitSkinText(theme, node.role);
    const inherited = node.parent?.data.textStyle;
    node.data.textStyle = {
      text: node.colors.text ?? own?.text ?? inherited?.text,
      fontSize: own?.fontSize ?? inherited?.fontSize,
    };
    for (const child of node.children) pending.push(child);
  }
}

/**
 * @param {GraphNode} node
 * @param {number} fs
 * @param {string} stereo
 * @param {Set<string>} hide
 * @returns {ClassGeo}
 */
function classGeometry(node, fs, stereo, hide) {
  const header = node.classHeader;
  const showSpot =
    !!header?.spot && !hide.has("circle") && !hide.has("circles") && !hide.has("spot");
  const name = layoutText(node.label, { fontSize: fs, bold: true });
  const generics = header?.generics ? layoutText(header.generics, { fontSize: fs * 0.7 }) : null;
  const stereoLayout = stereo ? layoutText(stereo, { fontSize: fs * 0.75 }) : null;
  const headerHeight = name.height + (stereoLayout?.height ?? 0) + 14;
  const memberFs = fs * 0.85;

  /** @type {ClassGeo["compartments"]} */
  const compartments = [];
  if (!node.data.table) {
    const explicit =
      node.compartments.some((c) => c.title !== null) || node.compartments.length > 1;
    let comps = node.compartments;
    if (!explicit) {
      const members = node.compartments.flatMap((c) => c.members);
      const isEnumLike =
        header?.keyword === "enum" || node.keyword === "object" || node.keyword === "entity";
      comps = isEnumLike
        ? [{ title: null, separator: "line", members }]
        : [
            { title: null, separator: "line", members: members.filter((m) => !m.isMethod) },
            { title: null, separator: "line", members: members.filter((m) => m.isMethod) },
          ];
    }
    const hideAll = hide.has("members") || hide.has(`${node.id.toLowerCase()} members`);
    comps.forEach((c, i) => {
      const kind = i === 0 && !explicit ? "fields" : "methods";
      if (hideAll) return;
      if (!explicit && (hide.has(kind) || hide.has(`${kind === "fields" ? "attributes" : kind}`)))
        return;
      if (
        !c.members.length &&
        (hide.has("empty members") ||
          hide.has(`empty ${kind}`) ||
          (hide.has("empty attributes") && kind === "fields"))
      )
        return;
      const rows = c.members.map((member) => ({
        member,
        text: layoutText(member.text, { fontSize: memberFs, align: "left" }),
      }));
      const title = c.title ? layoutText(c.title, { fontSize: fs * 0.75 }) : null;
      const height =
        rows.reduce((s, r) => s + r.text.height, 0) +
        (title ? title.height + 4 : 0) +
        (rows.length ? 10 : 8);
      compartments.push({ title, separator: c.separator, rows, height });
    });
  }

  /** @type {ClassGeo["table"]} */
  let table = null;
  let tableKeyWidth = 0;
  let tableHeight = 0;
  if (node.data.table) {
    table = node.data.table.map((/** @type {[string, string]} */ [k, v]) => ({
      key: layoutText(k, { fontSize: memberFs, align: "left" }),
      value: layoutText(v, { fontSize: memberFs, align: "left" }),
    }));
    tableKeyWidth = Math.max(0, ...table.map((r) => r.key.width)) + 16;
    tableHeight = table.reduce((s, r) => s + Math.max(r.key.height, r.value.height) + 6, 0);
  }

  const headerW = name.width + (showSpot ? 34 : 0) + (generics ? generics.width / 2 + 8 : 0);
  const memberW = Math.max(
    0,
    ...compartments.flatMap(
      (c) => c.rows.map((r) => r.text.width + (r.member.visibility ? ICON_ROW : 0)),
      ...compartments.map((c) => c.title?.width ?? 0),
    ),
  );
  const tableW = table ? tableKeyWidth + Math.max(0, ...table.map((r) => r.value.width)) + 16 : 0;
  node.width = Math.max(110, headerW + 28, (stereoLayout?.width ?? 0) + 28, memberW + 24, tableW);
  node.height = headerHeight + compartments.reduce((s, c) => s + c.height, 0) + tableHeight;
  return {
    kind: "class",
    stereo: stereoLayout,
    name,
    generics,
    spot: showSpot ? /** @type {any} */ (header).spot : null,
    headerHeight,
    compartments,
    table,
    tableKeyWidth,
  };
}

/**
 * @typedef {object} GraphLayoutOptions
 * @property {"layered" | "mrtree" | "force" | "stress"} [algorithm]
 * @property {number} [nodeSpacing]
 * @property {number} [layerSpacing]
 * @property {"ORTHOGONAL" | "POLYLINE" | "SPLINES"} [routing]
 * @property {(node: GraphNode, explicitFontSize: number | undefined) => void} [sizeNode] Set custom geometry before ELK.
 */

/** Default distance of nodes beside and after each other. */
const NODE_SPACING = 44;
const LAYER_SPACING = 64;

/**
 * Per-render layout settings.
 * @typedef {object} LayoutRuntime
 * @property {boolean} [layoutCache]
 * @property {number} [aspectRatio]
 * @property {boolean} [rows] `false` leaves lines of many elements as long as they are.
 * @property {unknown} [previousLayout] Snapshot of an earlier render whose positions stay.
 * @property {unknown} [positions] Positions chosen for nodes and groups.
 * @property {() => Promise<import("../../model/layout_snapshot.mjs").LayoutSnapshot>} [regularLayout] Layout of the same diagram without the two options above.
 * @property {import("../../core/diagnostics.mjs").Diagnostics} [diagnostics]
 */

/**
 * Size a graph, lay it out and write positions and routes into the model.
 * @param {GraphModel} model
 * @param {import("../../draw/theme.mjs").Theme} theme
 * @param {GraphLayoutOptions} [options]
 * @param {LayoutRuntime} [runtime]
 * @returns {Promise<GraphModel>}
 */
export async function layoutGraph(model, theme, options = {}, runtime = {}) {
  sizeGraph(model, theme, options.sizeNode);
  growForLoops(model);
  sizeEdges(model, theme);
  const { shown, hidden } = readPositions(runtime.positions, model, runtime.diagnostics);
  await placeGraph(model, options, runtime, shown);
  if (model.simplified) {
    const nodes = [...model.nodes.values()].filter((n) => !n.removed && !n.container).length;
    runtime.diagnostics?.warn(
      `The diagram is too dense for the regular layout (${nodes} nodes, ${model.edges.length} edges), ` +
        "so a simpler one was used. Splitting the diagram makes it easier to read.",
    );
  }
  const inside = hiddenPositions(model, shown, hidden);
  for (const n of model.nodes.values()) n.data.hiddenPositions = inside.get(n) ?? null;
  return model;
}

/**
 * @param {GraphModel} model Sized model.
 * @param {GraphLayoutOptions} options
 * @param {LayoutRuntime} runtime
 * @param {Map<GraphNode, import("../../model/positions.mjs").Position>} pins In scene coordinates.
 */
async function placeGraph(model, options, runtime, pins) {
  for (const n of model.nodes.values()) n.data.pinned = pins.has(n);
  if (runtime.previousLayout !== undefined && runtime.previousLayout !== null) {
    const problem = await keepLayout(model, options, runtime, runtime.previousLayout, pins);
    if (!problem) return;
    runtime.diagnostics?.warn(`previousLayout was not used: ${problem}`);
    clearLayout(model);
  }
  if (pins.size && runtime.regularLayout) {
    const regular = await runtime.regularLayout();
    for (const n of model.nodes.values()) n.data.pinned = pins.has(n);
    const problem = await keepLayout(model, options, runtime, regular, pins, true);
    if (!problem) return;
    runtime.diagnostics?.warn(`positions was not used: ${problem}`);
    clearLayout(model);
  }
  for (const n of model.nodes.values()) n.data.pinned = false;
  await freshLayout(model, options, runtime);
}

/** @param {GraphModel} model */
function clearLayout(model) {
  model.origin = null;
  model.hiddenLayouts = null;
  model.simplified = false;
  for (const e of model.edges) {
    e.points = [];
    e.labelBox = e.fromLabelBox = e.toLabelBox = null;
    e.data.direct = false;
  }
}

/**
 * Lay out a sized graph, or a part of one, without looking at an earlier layout.
 * @param {GraphModel} model
 * @param {GraphLayoutOptions} options
 * @param {LayoutRuntime} runtime
 */
async function freshLayout(model, options, runtime) {
  // Only the layered layout has lines and lanes.
  const isLayered = (options.algorithm ?? "layered") === "layered";
  if (runtime.rows === false || !isLayered) return elkLayout(model, options, runtime);
  const layout = (
    /** @type {any} */ part,
    /** @type {import("./rows.mjs").Shape} */ { packing, cutting } = {},
  ) => elkLayout(part, options, { ...runtime, ...(cutting && { aspectRatio: cutting }) }, packing);
  return arrangeRows(model, {
    aspectRatio: runtime.aspectRatio,
    nodeSpacing: options.nodeSpacing ?? NODE_SPACING,
    layerSpacing: options.layerSpacing ?? LAYER_SPACING,
    layout,
  });
}

/**
 * Keep the positions of an earlier render, put the pinned elements where they
 * belong and fit in what is new.
 * @param {GraphModel} model
 * @param {GraphLayoutOptions} options
 * @param {LayoutRuntime} runtime
 * @param {unknown} layout Snapshot of the earlier render.
 * @param {Map<GraphNode, import("../../model/positions.mjs").Position>} pins In scene coordinates.
 * @param {boolean} [regular] The snapshot is the regular layout of this diagram.
 * @returns {Promise<string | null>} Why that is not possible, or null.
 */
async function keepLayout(model, options, runtime, layout, pins, regular = false) {
  const problem = await arrangeWithPins(model, options, runtime, layout, pins, regular);
  if (!problem) warnCovered(coveredBy(model.nodes.values(), pins), model, runtime.diagnostics);
  return problem;
}

/**
 * @param {GraphModel} model
 * @param {GraphLayoutOptions} options
 * @param {LayoutRuntime} runtime
 * @param {unknown} layout
 * @param {Map<GraphNode, import("../../model/positions.mjs").Position>} pins
 * @param {boolean} regular
 * @returns {Promise<string | null>}
 */
async function arrangeWithPins(model, options, runtime, layout, pins, regular) {
  const problem = await arrangeAround(model, options, runtime, layout, pins, { regular });
  if (!problem || !pins.size) return problem;
  // Not everything can make way for the pinned elements. They get their place all
  // the same, in the layout as it would be without them.
  let base = layout;
  if (!regular) {
    if (await arrangeAround(model, options, runtime, layout, new Map(), {})) return problem;
    base = snapshotLayout(model, model.origin ?? { x: 0, y: 0 });
  }
  return arrangeAround(model, options, runtime, base, pins, { regular, loose: true });
}

/**
 * @param {GraphModel} model
 * @param {GraphLayoutOptions} options
 * @param {LayoutRuntime} runtime
 * @param {unknown} layout
 * @param {Map<GraphNode, import("../../model/positions.mjs").Position>} pins
 * @param {{ regular?: boolean, loose?: boolean }} how
 * @returns {Promise<string | null>} Why that is not possible, or null.
 */
async function arrangeAround(model, options, runtime, layout, pins, how) {
  const { problem, origin, nodes, routes, hidden, isReduced } = readLayout(layout, model);
  if (problem) return problem;
  model.hiddenLayouts = hidden;
  if (pins.size) {
    const placed = [...pins].map(
      ([n, p]) => /** @type {const} */ ([n, { x: p.x - origin.x, y: p.y - origin.y }]),
    );
    pinNodes(nodes, new Map(placed), how);
  }
  const failure = await arrangeGraph(model, {
    nodes,
    routes,
    isReduced,
    nodeSpacing: options.nodeSpacing ?? NODE_SPACING,
    layerSpacing: options.layerSpacing ?? LAYER_SPACING,
    rows: runtime.rows,
    layoutPart: async (partNodes, edges) => {
      const { direction, meta } = model;
      const part = /** @type {any} */ ({ nodes: partNodes, edges, direction, meta });
      await freshLayout(part, options, { layoutCache: runtime.layoutCache, rows: runtime.rows });
      model.simplified ||= part.simplified;
    },
  });
  if (!failure) model.origin = origin;
  return failure;
}

/**
 * Measure the edge labels and find the edges that point against the flow.
 * @param {GraphModel} model
 * @param {import("../../draw/theme.mjs").Theme} theme
 */
function sizeEdges(model, theme) {
  const fs = theme.fontSize;
  const lr = model.direction === "LR";
  for (const e of model.edges) {
    const literal = e.data.literal === true;
    const small = { fontSize: fs * 0.75, literal };
    e.data.reversed = (!lr && e.direction === "up") || (lr && e.direction === "left");
    if (e.label)
      e.data.labelLayout = layoutText(e.label, { fontSize: fs * 0.8, maxWidth: 220, literal });
    if (e.fromLabel) e.data.fromLabelLayout = layoutText(e.fromLabel, small);
    if (e.toLabel) e.data.toLabelLayout = layoutText(e.toLabel, small);
  }
}

/**
 * Lay out a sized graph, or a part of one, with ELK.
 * @param {GraphModel} model For a part: some nodes with the edges between them.
 * @param {GraphLayoutOptions} options
 * @param {LayoutRuntime} runtime
 * @param {number} [packing] Ratio for separate components when the caller of the render wants none.
 */
async function elkLayout(model, options, runtime, packing) {
  const lr = model.direction === "LR";
  const linetype = (model.meta.skin.get("linetype") ?? "").toLowerCase();
  const routing = options.routing ?? (linetype === "polyline" ? "POLYLINE" : "ORTHOGONAL");
  const visible = [...model.nodes.values()].filter((n) => !n.removed);

  // Decision diamonds and fork/join bars get side-fixed ports: flow enters on
  // the top (left in LR), the first branch leaves at the bottom, further
  // branches leave sideways — never back out of the top.
  /** @type {Map<string, { id: string, side: string }[]>} */
  const ports = new Map();
  /** @type {Map<string, string>} */
  const portOf = new Map();
  const IN = lr ? "WEST" : "NORTH";
  const OUT = lr ? "EAST" : "SOUTH";
  const SIDES = lr ? ["SOUTH", "NORTH"] : ["EAST", "WEST"];
  const loops = loopsOf(model);
  for (const n of visible) {
    const kind = n.data.ports;
    if (kind !== "decision" && kind !== "bar") continue;
    /** @type {{ id: string, side: string }[]} */
    const list = [];
    let outs = 0;
    for (const e of model.edges) {
      if (e.to === n.id && e.from !== n.id) {
        const id = `${e.id}@in`;
        list.push({ id, side: IN });
        portOf.set(`${e.id}:to`, id);
      }
    }
    for (const e of model.edges) {
      if (e.from === n.id && e.to !== n.id) {
        const id = `${e.id}@out`;
        const side = kind === "bar" || outs === 0 ? OUT : SIDES[(outs - 1) % 2];
        outs++;
        list.push({ id, side });
        portOf.set(`${e.id}:from`, id);
      }
    }
    // Where ELK leads the loops of other nodes, or else opposite.
    const side = list.some((p) => p.side === SIDES[1]) ? SIDES[0] : SIDES[1];
    for (const e of loops.get(n.id) ?? [])
      for (const end of ["from", "to"]) {
        list.push({ id: `${e.id}@${end}`, side });
        portOf.set(`${e.id}:${end}`, `${e.id}@${end}`);
      }
    ports.set(n.id, list);
  }

  // Icon shapes with the label underneath (actors, boundaries, interfaces …):
  // connectors attach to the icon, never to the label below it.
  /** @type {Map<string, { id: string, x: number, y: number, side: string }[]>} */
  const iconPorts = new Map();
  for (const n of visible) {
    const geo = n.data.geo;
    if (geo?.placement !== "below" || !geo.blocks?.length || n.container) continue;
    const [iw, ih] = geo.icon;
    const left = (n.width - iw) / 2;
    /** @type {{ id: string, x: number, y: number, side: string }[]} */
    const list = [];
    /** @type {{ id: string, side: string, outgoing: boolean }[]} */
    const wanted = [];
    for (const e of model.edges) {
      for (const end of /** @type {const} */ (["from", "to"])) {
        if (e[end] !== n.id || isLoop(e)) continue;
        const outgoing = end === "from";
        const side = lr ? (outgoing ? "EAST" : "WEST") : outgoing ? "SOUTH" : "NORTH";
        wanted.push({ id: `${e.id}@${end}@icon`, side, outgoing });
        portOf.set(`${e.id}:${end}`, `${e.id}@${end}@icon`);
      }
    }
    for (const w of wanted) {
      const same = wanted.filter((p) => p.side === w.side);
      const k = same.indexOf(w);
      // Spread the ends along the icon so arrowheads side by side do not overlap.
      const step = Math.min(24, iw / Math.max(1, same.length - 1));
      const spread = (k - (same.length - 1) / 2) * step;
      const x = w.side === "EAST" ? left + iw : w.side === "WEST" ? left : n.width / 2 + spread;
      const y = w.side === "NORTH" ? 0 : w.side === "SOUTH" ? n.height : ih / 2 + spread;
      list.push({ id: w.id, x, y, side: w.side });
    }
    for (const e of loops.get(n.id) ?? [])
      for (const end of ["from", "to"]) {
        const id = `${e.id}@${end}@icon`;
        const part = end === "from" ? 1 / 3 : 2 / 3;
        const [x, y] = lr ? [left + iw * part, 0] : [left, ih * part];
        list.push({ id, x, y, side: SIDES[1] });
        portOf.set(`${e.id}:${end}`, id);
      }
    if (list.length) iconPorts.set(n.id, list);
  }

  // Lines enter a block of rows where its lanes start.
  for (const n of visible) {
    if (!n.data.docks?.length) continue;
    /** @type {{ id: string, x: number, y: number, side: string }[]} */
    const list = [];
    for (const { edge, end, x, y, side } of n.data.docks)
      for (const e of model.edges) {
        if (e[end] !== n.id || e.data.docks?.[end] !== edge) continue;
        portOf.set(`${e.id}:${end}`, `${e.id}@${end}@dock`);
        list.push({ id: `${e.id}@${end}@dock`, x, y, side });
      }
    iconPorts.set(n.id, list);
  }

  const spacing = {
    "elk.spacing.nodeNode": String(options.nodeSpacing ?? NODE_SPACING),
    "elk.layered.spacing.nodeNodeBetweenLayers": String(options.layerSpacing ?? LAYER_SPACING),
    "elk.spacing.edgeNode": "32",
    "elk.spacing.edgeEdge": "14",
    "elk.spacing.edgeLabel": "4",
    "elk.layered.spacing.edgeNodeBetweenLayers": "32",
    "elk.layered.spacing.edgeEdgeBetweenLayers": "12",
    "elk.spacing.labelLabel": "4",
    // Room for the head of a loop.
    ...(loops.size && { "elk.spacing.nodeSelfLoop": String(LOOP_REACH) }),
  };

  /** @param {GraphNode} n @returns {any} */
  const toElk = (n) => {
    const kids = n.children.filter((c) => !c.removed);
    if (n.container) {
      const pad = GROUP_PADDING;
      const [minWidth, minHeight] = groupMinimum(n);
      return {
        id: n.id,
        layoutOptions: {
          "elk.padding": `[top=${groupTop(n)},left=${pad},bottom=${pad},right=${pad}]`,
          // Spacing options are not inherited by compound nodes; repeat them so
          // edges inside containers keep room for a full arrowhead.
          ...spacing,
          "elk.nodeSize.constraints": "MINIMUM_SIZE",
          // ELK turns a diagram that runs down by 90 degrees and forgets to turn
          // these two for nodes with content.
          ...(lr || !kids.length
            ? { "elk.nodeSize.minimum": `(${minWidth}, ${minHeight})` }
            : {
                "elk.nodeSize.minimum": `(${minHeight}, ${minWidth})`,
                "elk.contentAlignment": "V_CENTER",
              }),
        },
        children: kids.map(toElk),
      };
    }
    const own = ports.get(n.id);
    if (own) {
      return {
        id: n.id,
        width: n.width,
        height: n.height,
        layoutOptions: {
          "elk.portConstraints": "FIXED_SIDE",
          // Diamonds: branches leave from the corners; bars: spread along the bar.
          "elk.portAlignment.default": n.data.ports === "bar" ? "DISTRIBUTED" : "CENTER",
        },
        ports: own.map((p) => ({
          id: p.id,
          width: 0,
          height: 0,
          layoutOptions: { "elk.port.side": p.side },
        })),
      };
    }
    const icon = iconPorts.get(n.id);
    if (icon) {
      return {
        id: n.id,
        width: n.width,
        height: n.height,
        layoutOptions: { "elk.portConstraints": "FIXED_POS" },
        ports: icon.map((p) => ({
          id: p.id,
          x: p.x,
          y: p.y,
          width: 0,
          height: 0,
          layoutOptions: { "elk.port.side": p.side },
        })),
      };
    }
    const tab = lr ? tabHeight(n) : 0;
    if (tab)
      // ELK spreads the lines over the whole side, but only the body is there.
      return {
        id: n.id,
        width: n.width,
        height: n.height - tab,
        labels: [{ id: `${n.id}_tab`, text: "", width: n.width, height: tab }],
        layoutOptions: {
          "elk.nodeLabels.placement": "OUTSIDE V_TOP H_LEFT",
          "elk.spacing.labelNode": "0",
        },
      };
    return { id: n.id, width: n.width, height: n.height };
  };

  const edges = model.edges
    .filter((e) => model.nodes.has(e.from) && model.nodes.has(e.to))
    .map((e) => {
      const reverse = e.data.reversed;
      /** @type {any[]} */
      const labels = [];
      if (e.label) {
        const laid = e.data.labelLayout;
        labels.push({
          id: `${e.id}_l`,
          text: e.label,
          width: laid.width + 8 + (e.data.labelArrow ? 14 : 0),
          height: laid.height + 2,
        });
      }
      for (const [which, text] of /** @type {const} */ ([
        ["fromLabel", e.fromLabel],
        ["toLabel", e.toLabel],
      ])) {
        if (!text) continue;
        const laid = e.data[`${which}Layout`];
        const atSource = (which === "fromLabel") !== reverse;
        labels.push({
          id: `${e.id}_${which}`,
          text,
          width: laid.width + 4,
          height: laid.height,
          layoutOptions: { "elk.edgeLabels.placement": atSource ? "TAIL" : "HEAD" },
        });
      }
      return {
        id: e.id,
        sources: [
          reverse ? (portOf.get(`${e.id}:to`) ?? e.to) : (portOf.get(`${e.id}:from`) ?? e.from),
        ],
        targets: [
          reverse ? (portOf.get(`${e.id}:from`) ?? e.from) : (portOf.get(`${e.id}:to`) ?? e.to),
        ],
        labels,
        layoutOptions:
          e.length === 1 && !e.data.note ? { "elk.layered.priority.direction": "0" } : {},
      };
    });

  const graph = {
    id: "__root",
    layoutOptions: {
      "elk.algorithm": options.algorithm ?? "layered",
      "elk.direction": lr ? "RIGHT" : "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": routing,
      ...spacing,
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      // Break cycles along a depth-first walk from the sources (e.g. [*]), so the
      // main flow points downwards and only true back edges are reversed.
      "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "false",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.edgeLabels.sideSelection": "SMART_DOWN",
      "elk.edgeLabels.inline": "false",
      "elk.layered.mergeEdges": "false",
      "elk.separateConnectedComponents": "true",
      "elk.spacing.componentComponent": "60",
      "elk.layered.unnecessaryBendpoints": "true",
      "elk.layered.thoroughness": "10",
      "elk.padding": "[top=0,left=0,bottom=0,right=0]",
    },
    children: visible.filter((n) => !n.parent || !model.nodes.has(n.parent.id)).map(toElk),
    edges,
  };

  const wrappedInput = wrappingInput(graph, runtime.aspectRatio);
  const cacheOptions = { cache: runtime.layoutCache };
  model.simplified = false;
  const onSimplified = () => (model.simplified = true);
  const regular = await runElk(graph, { ...cacheOptions, onSimplified });
  applyElkLayout(model, regular);
  const ratio = runtime.aspectRatio ?? packing;
  let plan = planComponents(model, ratio);
  if (wrappedInput && !model.simplified) {
    // ELK can fail to wrap a graph it can lay out with the regular options.
    const raw = await runElk(wrappedInput.graph, cacheOptions).catch(() => null);
    const wrapped = raw && restoreWrapping(raw, wrappedInput);
    if (wrapped && usableWrapping(wrapped, regular)) {
      applyElkLayout(model, wrapped);
      const alternative = planComponents(model, ratio);
      if (alternative.distance < plan.distance) plan = alternative;
      else applyElkLayout(model, regular);
    }
  }
  plan.apply();
}

/**
 * Write ELK positions and routes into the sized model in absolute coordinates.
 * @param {GraphModel} model
 * @param {any} result
 */
function applyElkLayout(model, result) {
  /** @type {Map<string, { x: number, y: number }>} */
  const abs = new Map([["__root", { x: 0, y: 0 }]]);
  /** @param {any} n @param {number} ox @param {number} oy */
  const walk = (n, ox, oy) => {
    for (const c of n.children ?? []) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      abs.set(c.id, { x, y });
      const node = model.nodes.get(c.id);
      if (node) {
        const tab = model.direction === "LR" ? tabHeight(node) : 0;
        node.x = x;
        node.y = y - tab;
        node.width = c.width ?? node.width;
        node.height = c.height === undefined ? node.height : c.height + tab;
      }
      walk(c, x, y);
    }
  };
  walk(result, 0, 0);

  /** @param {any[]} list */
  const collectEdges = (list) => {
    for (const re of list ?? []) {
      const e = model.edges.find((x) => x.id === re.id);
      if (!e) continue;
      const off = abs.get(re.container ?? "__root") ?? { x: 0, y: 0 };
      /** @type {[number, number][]} */
      const pts = [];
      for (const s of re.sections ?? []) {
        if (!pts.length) pts.push([off.x + s.startPoint.x, off.y + s.startPoint.y]);
        for (const bp of s.bendPoints ?? []) pts.push([off.x + bp.x, off.y + bp.y]);
        pts.push([off.x + s.endPoint.x, off.y + s.endPoint.y]);
      }
      e.points = e.data.reversed ? pts.reverse() : pts;
      for (const l of re.labels ?? []) {
        const box = { x: off.x + l.x, y: off.y + l.y, width: l.width, height: l.height };
        if (l.id.endsWith("_l")) e.labelBox = box;
        else if (l.id.endsWith("_fromLabel")) e.fromLabelBox = box;
        else if (l.id.endsWith("_toLabel")) e.toLabelBox = box;
      }
    }
  };
  collectEdges(result.edges);
  /** @param {any} n */
  const nested = (n) => {
    for (const c of n.children ?? []) {
      collectEdges(c.edges);
      nested(c);
    }
  };
  nested(result);
  if (model.direction === "LR") for (const e of model.edges) endAtOutline(e, model);
  spreadLoops(model);
  tidyRoutes(model);
}

/**
 * ELK got a collapsed folder without its tab. Like at every node, a line from
 * above ends at the box around all of it.
 * @param {GraphEdge} edge
 * @param {GraphModel} model
 */
function endAtOutline({ points, from, to }, model) {
  if (points.length < 2) return;
  for (const [id, end, next] of /** @type {const} */ ([
    [from, points[0], points[1]],
    [to, points[points.length - 1], points[points.length - 2]],
  ])) {
    const node = model.nodes.get(id);
    const tab = node ? tabHeight(node) : 0;
    if (tab && next[0] === end[0] && next[1] < end[1]) end[1] -= tab;
  }
}
