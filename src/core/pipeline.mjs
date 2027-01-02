/**
 * Orchestrates one diagram block: preprocess → detect → parse → layout → draw.
 * @module core/pipeline
 */

import { Diagnostics } from "./diagnostics.mjs";
import { LimitError, ParseError } from "./errors.mjs";
import { stableHash32 } from "./hash.mjs";
import { resolveLimits } from "./limits.mjs";
import { stripComments, splitPages } from "./source.mjs";
import { preprocess } from "./preprocess/preprocessor.mjs";
import { applyCollapse, missingGroups } from "./collapse.mjs";
import { pathColors } from "../draw/path_colors.mjs";
import { Canvas } from "../draw/canvas.mjs";
import { decorate } from "../draw/frame.mjs";
import { createTheme, mapPlantUmlTheme } from "../draw/theme.mjs";
import { applySkin } from "../syntax/skin.mjs";
import {
  extractInteractions,
  reportBadgeError,
  reportHookError,
  reportStatusError,
  reportTooltipError,
} from "../syntax/hooks.mjs";
import { createDocument, validateDocument } from "../render/excalidraw.mjs";

/**
 * @typedef {object} RenderOptions
 * @property {string | import("../draw/theme.mjs").Theme} [theme] Theme name (`sketch`, `plain`, `hachure`, `mono`, `dark`, `blueprint`) or object.
 * @property {Record<string, string>} [themeColors] Individual colour overrides by theme path.
 * @property {boolean} [sketch] Force hand-drawn (`true`) or clean (`false`) strokes.
 * @property {number} [roughness] Shape roughness from 0 (clean) to 2 (very sketchy). Overrides the theme and `sketch`.
 * @property {number} [edgeRoughness] Connector roughness from 0 to 2. Overrides the theme and `sketch`.
 * @property {string | number} [seed] Seed for ids and stroke wobble (default `excaliplant`).
 * @property {number} [page] Page index for `newpage` documents (default 0).
 * @property {boolean} [strict] Throw on unrecognised lines instead of warning.
 * @property {Partial<import("./limits.mjs").Limits>} [limits]
 * @property {import("./preprocess/preprocessor.mjs").IncludeResolver} [include] Resolver for `!include`.
 * @property {string} [sourcePath] Entry path in the resolver's namespace.
 * @property {boolean} [strictIncludes] Fail when an include cannot be resolved.
 * @property {Record<string, string | number | boolean>} [defines] Predefined preprocessor variables.
 * @property {Date | null} [date] Date returned by `%date()`.
 * @property {string} [filename] Value of `%filename()`.
 * @property {string} [kind] Force a diagram module instead of auto-detection.
 * @property {number} [aspectRatio] Positive finite width-to-height target for diagrams that can reflow.
 * @property {boolean} [rows] Set to `false` to leave many elements beside each other in one line, however long it gets (default: on). For graph diagrams.
 * @property {boolean} [liveStatus] Keep a place for a status symbol at every node and group, so that `setStatus()` in the browser can show a status on one that had none. Needs an interactive SVG.
 * @property {import("../model/layout_snapshot.mjs").LayoutSnapshot | null} [previousLayout] `layout` of an earlier result of this diagram. Its nodes stay where they are and new ones are fitted in. For graph diagrams.
 * @property {string[]} [collapsed] IDs of groups to draw as one node with the number of elements inside. Untrusted. For graph diagrams.
 * @property {boolean} [collapsible] Draw a control before the title of every group, to collapse and expand it with `enableGroups()` in the browser.
 * @property {import("../model/positions.mjs").Positions | null} [positions] Chosen positions of nodes and groups by ID, in scene coordinates. The rest is laid out around them. For graph diagrams.
 * @property {boolean} [layoutCache] Set to `false` to bypass the graph layout cache (default: on). The cache never changes the output; it only skips repeated ELK runs for identical graphs.
 */

/**
 * @typedef {object} BlockOutput
 * @property {string} kind
 * @property {any} model
 * @property {import("../render/excalidraw.mjs").ExcalidrawDocument} document
 * @property {import("./diagnostics.mjs").Diagnostic[]} diagnostics
 * @property {number} pages
 * @property {import("../model/layout_snapshot.mjs").LayoutSnapshot | null} layout
 */

/**
 * The stages that follow parsing.
 * @typedef {Pick<import("./registry.mjs").DiagramModule, "kind" | "layout" | "draw" | "snapshot" | "collapse">} StructuredModule
 */

/**
 * A parsed block, ready for layout.
 * @typedef {object} ParsedBlock
 * @property {StructuredModule} module
 * @property {any} model
 * @property {import("./registry.mjs").ModuleContext} ctx
 * @property {import("../syntax/hooks.mjs").Hook[]} hooks
 * @property {import("../syntax/hooks.mjs").Tooltip[]} tooltips
 * @property {import("../syntax/hooks.mjs").Status[]} statuses
 * @property {import("../syntax/hooks.mjs").Badge[]} badges
 * @property {number} pages
 * @property {(ids: string[]) => string[]} [missingElsewhere] Those of the IDs that are no group on another page either.
 */

/**
 * Parse a block into a model without layout.
 * @param {import("./source.mjs").SourceBlock} block
 * @param {import("./registry.mjs").DiagramRegistry} registry
 * @param {RenderOptions} options
 */
export function parseBlock(block, registry, options = {}) {
  const limits = resolveLimits(options.limits);
  const diagnostics = new Diagnostics({ strict: options.strict });
  const candidates = registry.forStart(block.type);
  if (candidates.length === 0 && !options.kind) {
    throw new ParseError(`Unsupported diagram type @start${block.type}`, {
      line: block.line,
      code: "UNSUPPORTED_DIAGRAM",
    });
  }
  const raw = options.kind ? registry.get(options.kind)?.raw : candidates.every((m) => m.raw);
  let lines = block.lines;
  /** @type {Map<string, string>} */
  let pragmas = new Map();
  /** @type {string | null} */
  let ppTheme = null;
  if (!raw) {
    const pp = preprocess(stripComments(lines), {
      limits,
      diagnostics,
      include: options.include,
      sourcePath: options.sourcePath,
      strictIncludes: options.strictIncludes,
      defines: options.defines,
      date: options.date ?? null,
      filename: options.filename,
    });
    lines = pp.lines;
    pragmas = pp.pragmas;
    ppTheme = pp.theme;
  }
  if (lines.length > limits.maxLines)
    throw new LimitError(`Diagram has more than ${limits.maxLines} lines`);
  for (const l of lines) {
    if (l.text.length > limits.maxLineLength)
      throw new LimitError(`Line longer than ${limits.maxLineLength} characters`, { line: l.line });
  }
  const pages = raw ? [lines] : splitPages(lines);
  const ctx = createContext(options, {
    diagnostics,
    limits,
    pragmas,
    start: block.type,
    ppTheme,
  });
  /** @param {import("./source.mjs").SourceLine[]} source @param {import("./registry.mjs").ModuleContext} context */
  const parsePage = (source, context) => {
    const { lines: page, ...interactions } = extractInteractions(source, context.diagnostics, {
      raw,
      maxTextLength: limits.maxTextLength,
    });
    const module = options.kind ? registry.get(options.kind) : registry.resolve(block.type, page);
    if (!module)
      throw new ParseError(`Unknown diagram kind ${options.kind ?? block.type}`, {
        code: "UNSUPPORTED_DIAGRAM",
      });
    return { module, model: module.parse(page, context), ...interactions };
  };

  const index = Math.min(Math.max(0, options.page ?? 0), pages.length - 1);
  const parsed = parsePage(pages[index], ctx);
  applySkin(ctx.theme, parsed.model.meta.skin);
  return {
    ...parsed,
    ctx,
    pages: pages.length,
    /** The other pages of the block, without diagnostics. */
    *otherPages() {
      for (const [i, source] of pages.entries()) {
        if (i === index) continue;
        try {
          yield parsePage(source, { ...ctx, diagnostics: new Diagnostics() });
        } catch {
          // Who renders that page gets the error.
        }
      }
    },
  };
}

/**
 * Parse input that is not PlantUML text. The caller supplies a builder that
 * turns its data into a model; everything after this step (layout, drawing,
 * hooks, tooltips, the document) is shared with {@link renderBlock}.
 * @param {StructuredModule} module Layout and draw stages for the model.
 * @param {(ctx: import("./registry.mjs").ModuleContext) => { model: { meta: import("../syntax/commons.mjs").DiagramMeta }, hooks?: import("../syntax/hooks.mjs").Hook[], tooltips?: import("../syntax/hooks.mjs").Tooltip[], statuses?: import("../syntax/hooks.mjs").Status[], badges?: import("../syntax/hooks.mjs").Badge[] }} build
 * @param {RenderOptions} [options]
 * @returns {ParsedBlock}
 */
export function parseStructured(module, build, options = {}) {
  checkLayoutOptions(options);
  const limits = resolveLimits(options.limits);
  const diagnostics = new Diagnostics({ strict: options.strict });
  const ctx = createContext(options, {
    diagnostics,
    limits,
    pragmas: new Map(),
    start: module.kind,
    ppTheme: null,
  });
  const { model, hooks = [], tooltips = [], statuses = [], badges = [] } = build(ctx);
  applySkin(ctx.theme, model.meta.skin);
  return { module, model, ctx, hooks, tooltips, statuses, badges, pages: 1 };
}

/**
 * Resolve limits, diagnostics and theme into the context handed to a module.
 * @param {RenderOptions} options
 * @param {{ diagnostics: Diagnostics, limits: import("./limits.mjs").Limits, pragmas: Map<string, string>, start: string, ppTheme: string | null }} parts
 * @returns {import("./registry.mjs").ModuleContext}
 */
function createContext(options, { diagnostics, limits, pragmas, start, ppTheme }) {
  const themeName = options.theme ?? mapPlantUmlTheme(ppTheme) ?? "sketch";
  const theme = createTheme(themeName, {
    sketch: options.sketch,
    roughness: options.roughness,
    edgeRoughness: options.edgeRoughness,
    colors: options.themeColors,
  });
  return {
    diagnostics,
    limits,
    theme,
    pragmas,
    start,
    layoutCache: options.layoutCache !== false,
  };
}

/**
 * For rendering several blocks with the same options: which of the IDs in
 * `collapsed` are a group on no page of any block. The blocks are parsed once,
 * and only if somebody asks.
 * @param {import("./source.mjs").SourceBlock[]} blocks
 * @param {import("./registry.mjs").DiagramRegistry} registry
 * @param {RenderOptions} options
 * @returns {(ids: Iterable<string>) => string[]}
 */
export function groupsInBlocks(blocks, registry, options) {
  /** @type {Set<string> | undefined} */
  let missing;
  function* pages() {
    for (const block of blocks) {
      try {
        const first = parseBlock(block, registry, { ...options, strict: false, page: 0 });
        yield first;
        yield* first.otherPages();
      } catch {
        // Rendering the block gives the error.
      }
    }
  }
  return (ids) => {
    missing ??= new Set(missingGroups(options.collapsed ?? [], pages()));
    return [...ids].filter((id) => missing?.has(id));
  };
}

/** @param {RenderOptions} options */
function checkLayoutOptions({ aspectRatio, rows }) {
  if (aspectRatio !== undefined && (!Number.isFinite(aspectRatio) || aspectRatio <= 0)) {
    throw new RangeError("aspectRatio must be a positive finite number");
  }
  if (rows !== undefined && typeof rows !== "boolean") {
    throw new TypeError("rows must be true or false");
  }
}

/**
 * Fully render a block to an Excalidraw document.
 * @param {import("./source.mjs").SourceBlock} block
 * @param {import("./registry.mjs").DiagramRegistry} registry
 * @param {RenderOptions} [options]
 * @param {number} [index] Block index (part of the seed).
 * @param {ReturnType<typeof groupsInBlocks>} [missingEverywhere] When it is one of several blocks.
 * @returns {Promise<BlockOutput>}
 */
export async function renderBlock(block, registry, options = {}, index = 0, missingEverywhere) {
  checkLayoutOptions(options);
  const { otherPages, ...parsed } = parseBlock(block, registry, options);
  const missingElsewhere =
    missingEverywhere ?? ((/** @type {string[]} */ ids) => missingGroups(ids, otherPages()));
  return renderParsed({ ...parsed, missingElsewhere }, options, index);
}

/**
 * Lay out, draw and package a parsed model. Shared by PlantUML blocks and
 * structured input.
 * @param {ParsedBlock} parsed
 * @param {RenderOptions} [options]
 * @param {number} [index] Block index (part of the seed).
 * @returns {Promise<BlockOutput>}
 */
export async function renderParsed(parsed, options = {}, index = 0) {
  const { aspectRatio, rows } = options;
  const { module, model, ctx, pages } = parsed;
  const { hooks, tooltips, statuses, badges, drawnTargets } = applyCollapse(parsed, options);
  const previousLayout = options.previousLayout ?? undefined;
  if (previousLayout && !module.snapshot)
    ctx.diagnostics.warn(`previousLayout has no effect on ${module.kind} diagrams`);
  const positions = options.positions ?? undefined;
  if (positions && !module.snapshot)
    ctx.diagnostics.warn(`positions has no effect on ${module.kind} diagrams`);
  // Without the kind: one more line can change what an automatic detection picks.
  const seed = stableHash32(`${options.seed ?? "excaliplant"}|${index}|${options.page ?? 0}`);
  /** @param {any} laid @param {import("./registry.mjs").ModuleContext} context */
  const draw = (laid, context) => {
    const canvas = new Canvas({
      seed,
      theme: ctx.theme,
      maxElements: ctx.limits.maxElements,
      hooks,
      tooltips,
      statuses,
      badges,
      liveStatus: options.liveStatus === true,
    });
    module.draw(laid, canvas, context);
    decorate(canvas, model.meta);
    const b = canvas.bounds();
    // A kept layout also keeps its place in the scene, even if something new lies before 0,0.
    const origin = (module.snapshot && laid.origin) || { x: 0 - b.x, y: 0 - b.y };
    return { canvas, origin };
  };
  const regularLayout = async () => {
    // What it reports would be reported again by the layout that uses it.
    const context = { ...ctx, aspectRatio, rows, diagnostics: new Diagnostics() };
    const laid = await module.layout(model, context);
    return /** @type {any} */ (module).snapshot(laid, draw(laid, context).origin);
  };
  const layoutContext = {
    ...ctx,
    aspectRatio,
    rows,
    previousLayout,
    positions,
    ...(module.snapshot && { regularLayout }),
  };
  const laid = await module.layout(model, layoutContext);
  const { canvas, origin } = draw(laid, layoutContext);
  if (hooks.length) {
    canvas.applyHooks(drawnTargets(hooks, canvas), (line, message) =>
      reportHookError(ctx.diagnostics, line, message),
    );
  }
  if (tooltips.length) {
    canvas.applyTooltips(drawnTargets(tooltips, canvas), (line, message) =>
      reportTooltipError(ctx.diagnostics, line, message),
    );
  }
  if (statuses.length || badges.length) {
    canvas.reportUnusedMarks((kind, line, message) =>
      (kind === "status" ? reportStatusError : reportBadgeError)(ctx.diagnostics, line, message),
    );
  }
  canvas.translate(origin.x, origin.y);
  const document = validateDocument(
    createDocument(canvas.elements, {
      background: ctx.theme.background,
      // Only diagrams with nodes and edges that a host can name.
      ...(canvas.elements.some((el) => el.customData?.excaliplantElement) && {
        pathColors: pathColors(ctx.theme),
      }),
    }),
  );
  const layout = module.snapshot?.(laid, origin) ?? null;
  const diagnostics = ctx.diagnostics.toJSON();
  return { kind: module.kind, model, document, diagnostics, pages, layout };
}
