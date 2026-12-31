/**
 * What `<Excaliplant>` does with its container: render one input at a time,
 * mount and update the diagram, and keep the features in step with the props.
 * It does not import React.
 * @module browser/react_diagram
 */

import { enableConnect } from "./connect.mjs";
import { enableDrag } from "./drag.mjs";
import { reportError } from "./gestures.mjs";
import { enableGroups } from "./groups.mjs";
import { mountDiagram } from "./live.mjs";
import { highlightPath } from "./path.mjs";
import { sameInput } from "./same_input.mjs";
import { resetStatus, setStatus } from "./status.mjs";

/** @typedef {import("./live.mjs").DiagramHandle} DiagramHandle */
/** @typedef {import("./react.mjs").ExcaliplantProps} Props */

/**
 * What outlives a controller: React can mount the same component again.
 * @typedef {object} Memory
 * @property {boolean} shown A diagram was shown.
 * @property {any} layout The layout of the diagram that was shown last.
 */

/**
 * One wanted diagram.
 * @typedef {{ kind: "source" | "graph", input: unknown, options: Record<string, unknown> }
 *   | { kind: "result", document: unknown, result: any }} Request
 */

/** Length of the accessible name that is taken from a title. */
const MAX_NAME = 200;

/** @param {any} props @returns {Request | null} `null` while there is nothing to draw. */
function requestOf(props) {
  const given = ["source", "graph", "result"].filter(
    (key) => props[key] !== undefined && props[key] !== null,
  );
  if (given.length > 1) throw new TypeError(`Give only one of ${given.join(", ")}`);
  const [kind] = given;
  if (kind === undefined) return null;
  if (kind === "result") {
    const { result } = props;
    return { kind, document: result.excalidraw ?? result, result };
  }
  const { options, positions, collapsed, collapsible, statuses } = props;
  return {
    kind: /** @type {"source" | "graph"} */ (kind),
    input: props[kind],
    options: {
      ...options,
      positions,
      collapsed,
      collapsible: collapsible === true,
      // `setStatus()` needs a place at every node.
      liveStatus: statuses !== undefined || options?.liveStatus === true,
      previousLayout: undefined,
    },
  };
}

/** @param {Request | null} last @param {Request} next */
function sameRequest(last, next) {
  if (last?.kind !== next.kind) return false;
  // A finished result can be large. A new one is a new object.
  if (next.kind === "result") return /** @type {any} */ (last).document === next.document;
  const { input, options } = /** @type {any} */ (last);
  return sameInput(input, next.input) && sameInput(options, next.options);
}

/** @param {any} result */
function titleOf(result) {
  const title = result?.model?.meta?.title;
  if (typeof title !== "string") return "";
  return title.slice(0, MAX_NAME).replace(/\s+/g, " ").trim();
}

/**
 * @param {HTMLElement} container
 * @param {{ current: Props }} latest The props of the last commit.
 * @param {Memory} memory
 */
export function createController(container, latest, memory) {
  const view = /** @type {Window & typeof globalThis} */ (container.ownerDocument.defaultView);
  /** @type {DiagramHandle | null} */
  let diagram = null;
  let disposed = false;
  let busy = false;
  /** @type {Request | null} The input of the last render that was asked for. */
  let requested = null;
  /** @type {Request | null} The one that has not started yet. */
  let waiting = null;
  let title = "";
  /** @type {(() => void) | null} */
  let stopMode = null;
  /** @type {unknown[]} What the running mode was enabled with. */
  let modeKey = [undefined];
  /** @type {(() => void) | null} */
  let stopGroups = null;
  /** The statuses that were set, by ID. @type {Map<string, unknown>} */
  const statuses = new Map();
  /** @type {(() => void) | null} */
  let clearHighlight = null;
  /** @type {unknown[]} */
  let highlightKey = [undefined, undefined];
  /** @type {(() => void)[]} */
  const unlisten = [];
  /** The last wrong input that was reported, so that it is reported once. */
  let complaint = "";

  /** Errors of host callbacks do not stop the diagram. @param {Function | undefined} callback @param {any[]} args */
  function call(callback, ...args) {
    try {
      callback?.(...args);
    } catch (error) {
      reportError(view, error);
    }
  }

  /** @param {unknown} error */
  function fail(error) {
    const { onError } = latest.current;
    if (onError) call(onError, error);
    else reportError(view, error);
  }

  /** Run a step that can reject a prop. @param {() => void} step */
  function guard(step) {
    try {
      step();
    } catch (error) {
      fail(error);
    }
  }

  /** @param {SVGSVGElement} svg */
  function listen(svg) {
    for (const [type, name] of /** @type {const} */ ([
      ["excaliplant:hook", "onHook"],
      ["excaliplant:move", "onMove"],
      ["excaliplant:connect", "onConnect"],
      ["excaliplant:toggle-group", "onToggleGroup"],
    ])) {
      const listener = (/** @type {any} */ event) =>
        call(latest.current[name], event.detail, event);
      svg.addEventListener(type, listener);
      unlisten.push(() => svg.removeEventListener(type, listener));
    }
    svg.setAttribute("role", "group");
  }

  /** @param {SVGSVGElement} svg */
  function name(svg) {
    const label = latest.current.label || title || "Diagram";
    if (svg.getAttribute("aria-label") !== label) svg.setAttribute("aria-label", label);
  }

  /** Stable functions that ask the props of the moment. @param {SVGSVGElement} svg */
  function enableMode(svg) {
    const { mode, dragOptions, connectOptions } = latest.current;
    if (mode === "drag") {
      return enableDrag(svg, {
        grid: dragOptions?.grid,
        hold: dragOptions?.hold,
        canMove: (id, kind) => {
          const ask = latest.current.dragOptions?.canMove;
          return ask ? ask(id, kind) : true;
        },
      });
    }
    if (mode === "connect") {
      return enableConnect(svg, {
        allowSelf: connectOptions?.allowSelf,
        canConnect: (from, to) => {
          const ask = latest.current.connectOptions?.canConnect;
          return ask ? ask(from, to) : true;
        },
      });
    }
    if (mode !== undefined && mode !== null) throw new TypeError('mode is "drag" or "connect"');
    return null;
  }

  /**
   * Features stay bound through updates. They are bound again only if what they
   * were enabled with changes, so that focus stays.
   * @param {SVGSVGElement} svg
   */
  function bindFeatures(svg) {
    const { mode, collapsible, dragOptions, connectOptions } = latest.current;
    if ((collapsible === true) !== Boolean(stopGroups)) {
      stopGroups?.();
      stopGroups = null;
      if (collapsible === true) {
        guard(() => {
          stopGroups = enableGroups(svg, {
            label: (group) => latest.current.groupsOptions?.label?.(group) ?? "",
          });
        });
      }
    }
    const key =
      mode === "drag"
        ? [mode, dragOptions?.grid, dragOptions?.hold]
        : mode === "connect"
          ? [mode, connectOptions?.allowSelf]
          : [mode ?? undefined];
    if (sameInput(key, modeKey)) return;
    modeKey = key;
    stopMode?.();
    stopMode = null;
    guard(() => (stopMode = enableMode(svg)));
  }

  /**
   * @param {SVGSVGElement} svg
   * @param {boolean} all Set every status again: an update drops those of nodes
   *   that have one in the scene.
   */
  function applyStatuses(svg, all) {
    const wanted = new Map(
      Object.entries(latest.current.statuses ?? {}).filter(([, value]) => value !== undefined),
    );
    for (const id of statuses.keys()) {
      if (wanted.has(id)) continue;
      resetStatus(svg, id);
      statuses.delete(id);
    }
    for (const [id, value] of wanted) {
      if (!all && statuses.has(id) && sameInput(statuses.get(id), value)) continue;
      statuses.set(id, value);
      guard(() => setStatus(svg, id, value));
    }
  }

  /** `highlightPath()` follows updates itself. @param {SVGSVGElement} svg */
  function applyHighlight(svg) {
    const { highlight, highlightOptions } = latest.current;
    const key = [highlight ?? undefined, highlightOptions];
    if (sameInput(key, highlightKey)) return;
    highlightKey = key;
    if (!highlight) {
      clearHighlight?.();
      clearHighlight = null;
      return;
    }
    // A wrong path or options throw before the shown highlight is replaced.
    guard(() => (clearHighlight = highlightPath(svg, highlight, highlightOptions)));
  }

  /** @param {boolean} updated */
  function apply(updated) {
    if (!diagram) return;
    const { svg } = diagram;
    name(svg);
    bindFeatures(svg);
    applyStatuses(svg, updated);
    applyHighlight(svg);
  }

  /** @param {any} result */
  async function show(result) {
    if (!diagram) {
      diagram = mountDiagram(container, result, latest.current.mountOptions);
      listen(diagram.svg);
    } else if (!(await diagram.update(result)) || disposed) {
      return;
    }
    memory.shown = true;
    memory.layout = result.layout ?? null;
    title = titleOf(result);
    apply(true);
    call(latest.current.onRender, result, diagram);
  }

  /** @param {Request} request */
  async function draw(request) {
    if (request.kind === "result") return request.result;
    // Loaded here, so that a page that only shows finished results can leave out
    // the parsers and the layout engine.
    const { render, renderGraph } = await import("../index.mjs");
    if (disposed) return null;
    const run = /** @type {(input: any, options: any) => Promise<unknown>} */ (
      request.kind === "source" ? render : renderGraph
    );
    return run(request.input, {
      ...request.options,
      previousLayout: memory.shown ? memory.layout : latest.current.defaultLayout,
    });
  }

  /**
   * One render at a time. What changes meanwhile is rendered afterwards, and only
   * the last state of it, on top of the layout of what is shown then.
   */
  async function pump() {
    if (busy) return;
    busy = true;
    // In StrictMode React disposes of a new controller at once.
    await null;
    while (waiting && !disposed) {
      const next = waiting;
      waiting = null;
      try {
        const result = await draw(next);
        if (disposed) break;
        await show(result);
      } catch (error) {
        if (!disposed) fail(error);
      }
    }
    busy = false;
  }

  return {
    get diagram() {
      return diagram;
    },

    /** Follow the props of the last commit. */
    sync() {
      if (disposed) return;
      /** @type {Request | null} */
      let next = null;
      try {
        next = requestOf(latest.current);
        complaint = "";
      } catch (error) {
        const text = String(error);
        if (text !== complaint) fail(error);
        complaint = text;
      }
      apply(false);
      if (next && !sameRequest(requested, next)) {
        requested = next;
        waiting = next;
        pump();
      }
    },

    /** Remove the diagram and everything that was added to the page. */
    dispose() {
      disposed = true;
      waiting = null;
      clearHighlight?.();
      stopMode?.();
      stopGroups?.();
      for (const remove of unlisten.splice(0)) remove();
      diagram?.destroy();
      diagram = null;
    },
  };
}
