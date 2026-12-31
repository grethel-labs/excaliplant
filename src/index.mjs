/**
 * excaliplant — render PlantUML as hand-drawn Excalidraw diagrams, SVG and PNG.
 * @module excaliplant
 */

/** @typedef {import("./diagrams/graph/data.mjs").GraphData} GraphData */
/** @typedef {import("./diagrams/graph/data.mjs").GraphDataNode} GraphDataNode */
/** @typedef {import("./diagrams/graph/data.mjs").GraphDataEdge} GraphDataEdge */
/** @typedef {import("./diagrams/graph/data.mjs").GraphDataColors} GraphDataColors */
/** @typedef {import("./diagrams/graph/data.mjs").GraphDataEdgeColors} GraphDataEdgeColors */
/** @typedef {import("./diagrams/graph/data.mjs").GraphDataShape} GraphDataShape */
/** @typedef {import("./diagrams/graph/data.mjs").GraphDataHead} GraphDataHead */
/** @typedef {import("./api.mjs").GraphOptions} GraphOptions */
/** @typedef {import("./model/layout_snapshot.mjs").LayoutSnapshot} LayoutSnapshot */
/** @typedef {import("./model/positions.mjs").Position} Position */
/** @typedef {import("./model/positions.mjs").Positions} Positions */

export {
  render,
  renderAll,
  renderGraph,
  parse,
  detectKind,
  listDiagramTypes,
  renderPlantUml,
  warmup,
  RenderResult,
  defaultRegistry,
} from "./api.mjs";
export { DiagramRegistry, defineDiagram } from "./core/registry.mjs";
export { DEFAULT_LIMITS } from "./core/limits.mjs";
export { ExcaliplantError, ParseError, LimitError, GraphDataError } from "./core/errors.mjs";
export { preprocessText } from "./core/preprocess/preprocessor.mjs";
export { THEMES, THEME_NAMES, THEME_COLOR_NAMES } from "./draw/theme.mjs";
export { BUILTIN_DIAGRAMS } from "./diagrams/index.mjs";
