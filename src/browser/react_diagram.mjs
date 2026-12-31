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
import { compareInput, isPlain, sameInput } from "./same_input.mjs";
import { resetStatus, setStatus } from "./status.mjs";

/** @typedef {import("./live.mjs").DiagramHandle} DiagramHandle */
/** @typedef {import("./react.mjs").ExcaliplantProps} Props */

/**
 * What outlives a controller: React can mount the same component again.
 * @typedef {object} Memory
 * @property {boolean} shown A diagram was shown.
 * @property {any} layout The layout of the diagram that was shown last.
 * @property {boolean} [warned] The console was told about renders that are not needed.
 */

/**
 * One wanted diagram. `functions` are those of `options`, which are compared
 * only by being there.
 * @typedef {{ kind: "source" | "graph", input: unknown, options: Record<string, unknown>, functions: Map<string, Function> }
 *   | { kind: "result", document: unknown, result: any }} Request
 */

/** Length of the accessible name that is taken from a title. */
const MAX_NAME = 200;
/** Renders in a row for input that cannot be compared, before the console says so. */
const MANY = 10;
/** Stands for a function in the options of a request. */
const FUNCTION = "function";
/** `enableDrag()` says here that a dropped element waits, see `drag.mjs`. */
const WAITING = Symbol.for("excaliplant.drag-waiting");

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
  const { positions, collapsed, collapsible, statuses } = props;
  const options = { ...props.options };
  /** @type {Map<string, Function>} */
  const functions = new Map();
  for (const [key, value] of Object.entries(options)) {
    if (typeof value !== "function") continue;
    functions.set(key, value);
    options[key] = FUNCTION;
  }
  return {
    kind: /** @type {"source" | "graph"} */ (kind),
    input: props[kind],
    options: {
      ...options,
      positions,
      collapsed,
      collapsible: collapsible === true,
      // `setStatus()` needs a place at every node.
      liveStatus: statuses !== undefined || options.liveStatus === true,
      previousLayout: undefined,
    },
    functions,
  };
}

/** @param {Request | null} last @param {Request} next */
function compareRequests(last, next) {
  if (last?.kind !== next.kind) return "changed";
  // A finished result can be large. A new one is a new object.
  if (next.kind === "result") {
    return /** @type {any} */ (last).document === next.document ? "same" : "changed";
  }
  const { input, options, functions } = /** @type {any} */ (last);
  if (functions.size !== next.functions.size) return "changed";
  return compareInput([input, options], [next.input, next.options]);
}

/** @param {any} result */
function titleOf(result) {
  const title = result?.model?.meta?.title;
  if (typeof title !== "string") return "";
  return title.slice(0, MAX_NAME).replace(/\s+/g, " ").trim();
}

/** A thrown value as text, to tell it from another one. @param {unknown} error */
function describe(error) {
  try {
    return String(error);
  } catch {
    return "";
  }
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
  /** @type {Request | null} The one of the diagram that is shown. */
  let shownRequest = null;
  /** Counted up to drop the render that is under way. */
  let generation = 0;
  /** Renders in a row for input that could not be compared. */
  let uncompared = 0;
  /** The `mountOptions` with which the diagram could not be shown. @type {{ options: unknown } | null} */
  let unmounted = null;
  /** What is wrong with the props, as long as it is. @type {Map<string, unknown>} */
  const problems = new Map();
  /** Those that were not reported yet. @type {Set<string>} */
  let news = new Set();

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

  /** A prop is wrong. It is reported later, when the diagram is in order. @param {string} prop @param {unknown} error */
  function note(prop, error) {
    if (!problems.has(prop) || describe(problems.get(prop)) !== describe(error)) news.add(prop);
    problems.set(prop, error);
  }

  /**
   * Report what is wrong with the props. `onError` can change them or unmount,
   * so this comes after everything else.
   * @param {Iterable<string>} props
   */
  function report(props) {
    const list = [...props];
    news = new Set();
    for (const prop of list) {
      if (disposed) return;
      if (problems.has(prop)) fail(problems.get(prop));
    }
  }

  /** @param {string} prop @param {() => unknown} read A function of the host, or nothing. */
  function checkFunction(prop, read) {
    try {
      const value = read();
      if (value !== undefined && value !== null && typeof value !== "function") {
        throw new TypeError(`${prop} is a function`);
      }
      problems.delete(prop);
    } catch (error) {
      note(prop, error);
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
    try {
      const label = latest.current.label || title || "Diagram";
      if (svg.getAttribute("aria-label") !== label) svg.setAttribute("aria-label", label);
      problems.delete("label");
    } catch (error) {
      note("label", error);
    }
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
          return typeof ask === "function" ? ask(id, kind) : true;
        },
      });
    }
    if (mode === "connect") {
      return enableConnect(svg, {
        allowSelf: connectOptions?.allowSelf,
        canConnect: (from, to) => {
          const ask = latest.current.connectOptions?.canConnect;
          return typeof ask === "function" ? ask(from, to) : true;
        },
      });
    }
    if (mode !== undefined && mode !== null) throw new TypeError('mode is "drag" or "connect"');
    return null;
  }

  /** @param {SVGSVGElement} svg */
  function bindGroups(svg) {
    try {
      const wanted = latest.current.collapsible === true;
      if (wanted === Boolean(stopGroups)) return;
      stopGroups?.();
      stopGroups = null;
      problems.delete("collapsible");
      if (!wanted) return;
      stopGroups = enableGroups(svg, {
        label: (group) => {
          const label = latest.current.groupsOptions?.label;
          return (typeof label === "function" && label(group)) || "";
        },
      });
    } catch (error) {
      note("collapsible", error);
    }
  }

  /**
   * Features stay bound through updates. They are bound again only if what they
   * were enabled with changes, so that focus stays.
   * @param {SVGSVGElement} svg
   */
  function bindMode(svg) {
    try {
      const { mode, dragOptions, connectOptions } = latest.current;
      const key =
        mode === "drag"
          ? [mode, dragOptions?.grid, dragOptions?.hold]
          : mode === "connect"
            ? [mode, connectOptions?.allowSelf]
            : [mode ?? undefined];
      if (sameInput(key, modeKey)) return;
      // A dropped element waits for its render with the binding that dropped it.
      const later = () => {
        if (disposed) return;
        bindMode(svg);
        report(news);
      };
      if (/** @type {any} */ (svg)[WAITING]?.(later)) return;
      modeKey = key;
      problems.delete("mode");
      stopMode?.();
      stopMode = null;
      stopMode = enableMode(svg);
    } catch (error) {
      note("mode", error);
    }
  }

  /**
   * @param {SVGSVGElement} svg
   * @param {boolean} all Set every status again: an update drops those of nodes
   *   that have one in the scene.
   */
  function applyStatuses(svg, all) {
    /** @type {Map<string, any>} */
    let wanted;
    try {
      const given = latest.current.statuses ?? {};
      if (!isPlain(given)) throw new TypeError("statuses is an object with statuses by ID");
      wanted = new Map(Object.entries(given).filter(([, value]) => value !== undefined));
      problems.delete("statuses");
    } catch (error) {
      note("statuses", error);
      return;
    }
    for (const id of statuses.keys()) {
      if (wanted.has(id)) continue;
      resetStatus(svg, id);
      statuses.delete(id);
      problems.delete(`statuses.${id}`);
    }
    for (const [id, value] of wanted) {
      try {
        if (!all && statuses.has(id) && sameInput(statuses.get(id), value)) continue;
        statuses.set(id, value);
        problems.delete(`statuses.${id}`);
        setStatus(svg, id, value);
      } catch (error) {
        note(`statuses.${id}`, error);
      }
    }
  }

  /** `highlightPath()` follows updates itself. @param {SVGSVGElement} svg */
  function applyHighlight(svg) {
    try {
      const { highlight, highlightOptions } = latest.current;
      const key = [highlight ?? undefined, highlightOptions];
      if (sameInput(key, highlightKey)) return;
      highlightKey = key;
      problems.delete("highlight");
      if (!highlight) {
        clearHighlight?.();
        clearHighlight = null;
        return;
      }
      // A wrong path or options throw before the shown highlight is replaced.
      clearHighlight = highlightPath(svg, highlight, highlightOptions);
    } catch (error) {
      note("highlight", error);
    }
  }

  /** @param {boolean} updated */
  function apply(updated) {
    checkFunction("dragOptions.canMove", () => latest.current.dragOptions?.canMove);
    checkFunction("connectOptions.canConnect", () => latest.current.connectOptions?.canConnect);
    checkFunction("groupsOptions.label", () => latest.current.groupsOptions?.label);
    if (!diagram) return;
    const { svg } = diagram;
    name(svg);
    bindGroups(svg);
    bindMode(svg);
    applyStatuses(svg, updated);
    applyHighlight(svg);
  }

  /** @param {Request} request @param {any} result */
  async function show(request, result) {
    if (!diagram) {
      const options = latest.current.mountOptions;
      try {
        diagram = mountDiagram(container, result, options ?? undefined);
      } catch (error) {
        unmounted = { options };
        throw error;
      }
      listen(diagram.svg);
    } else if (!(await diagram.update(result)) || disposed) {
      return;
    }
    shownRequest = request;
    memory.shown = true;
    memory.layout = result.layout ?? null;
    title = titleOf(result);
    apply(true);
    if (disposed) return;
    call(latest.current.onRender, result, diagram);
    // Also what was reported before: `onRender` may have cleared its message.
    report(problems.keys());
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
    const options = { ...request.options };
    // The function of the moment, so that a new one does not render by itself.
    for (const [key, given] of request.functions) {
      options[key] = (/** @type {any[]} */ ...args) => {
        const now = /** @type {any} */ (latest.current).options?.[key];
        return (typeof now === "function" ? now : given)(...args);
      };
    }
    options.previousLayout = memory.shown ? memory.layout : latest.current.defaultLayout;
    return run(request.input, options);
  }

  /**
   * One render at a time. What changes meanwhile is rendered afterwards, and only
   * the last state of it, on top of the layout of what is shown then.
   */
  async function pump() {
    if (busy) return;
    busy = true;
    while (waiting && !disposed) {
      const next = waiting;
      const wanted = generation;
      waiting = null;
      try {
        const result = await draw(next);
        if (disposed) break;
        if (wanted === generation) await show(next, result);
      } catch (error) {
        if (!disposed && wanted === generation) fail(error);
      }
    }
    busy = false;
  }

  /**
   * Ask for a render if the props want another diagram.
   * @param {Request | null} next
   */
  function request(next) {
    if (!next) {
      // Nothing new: what is shown stays, and a render under way is dropped.
      waiting = null;
      if (requested !== shownRequest) generation++;
      requested = shownRequest;
      return;
    }
    const difference = compareRequests(requested, next);
    if (difference === "same") return;
    uncompared = difference === "unknown" ? uncompared + 1 : 0;
    if (uncompared === MANY && !memory.warned) {
      memory.warned = true;
      view.console.warn(
        `<Excaliplant> rendered ${MANY} times in a row for input that it cannot compare, ` +
          "such as a new instance of a class in graph or options. Keep it between renders.",
      );
    }
    requested = next;
    waiting = next;
    pump();
  }

  return {
    get diagram() {
      return diagram;
    },

    /** Follow the props of the last commit. */
    sync() {
      if (disposed) return;
      /** @type {Request | null | undefined} `undefined` if the input is wrong. */
      let next;
      try {
        next = requestOf(latest.current);
        // Other options can show what could not be shown.
        if (unmounted && !sameInput(unmounted.options, latest.current.mountOptions)) {
          unmounted = null;
          requested = null;
        }
        problems.delete("input");
      } catch (error) {
        note("input", error);
      }
      apply(false);
      try {
        if (next !== undefined) request(next);
      } catch (error) {
        note("input", error);
      }
      report(news);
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
