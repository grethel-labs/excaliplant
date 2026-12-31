"use client";

/**
 * A React component for live, interactive diagrams. React is an optional peer
 * dependency of the package, and only this module imports it.
 * @module browser/react
 */

import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { createController } from "./react_diagram.mjs";

/** @typedef {import("../api.mjs").ApiOptions} ApiOptions */
/** @typedef {import("../api.mjs").GraphOptions} GraphOptions */
/** @typedef {import("../api.mjs").RenderResult} RenderResult */
/** @typedef {import("../diagrams/graph/data.mjs").GraphData} GraphData */
/** @typedef {import("../model/layout_snapshot.mjs").LayoutSnapshot} LayoutSnapshot */
/** @typedef {import("../model/positions.mjs").Positions} Positions */
/** @typedef {import("./connect.mjs").ConnectOptions} ConnectOptions */
/** @typedef {import("./drag.mjs").DragOptions} DragOptions */
/** @typedef {import("./drag.mjs").MoveDetail} MoveDetail */
/** @typedef {import("./groups.mjs").GroupsOptions} GroupsOptions */
/** @typedef {import("./groups.mjs").ToggleGroupDetail} ToggleGroupDetail */
/** @typedef {import("./hooks.mjs").HookEventDetail} HookEventDetail */
/** @typedef {import("./live.mjs").DiagramHandle} DiagramHandle */
/** @typedef {import("./live.mjs").MountOptions} MountOptions */
/** @typedef {import("./live.mjs").Scene} Scene */
/** @typedef {import("./path.mjs").PathOptions} PathOptions */
/** @typedef {import("./path_graph.mjs").PathInput} PathInput */
/** @typedef {import("./status.mjs").StatusValue} StatusValue */

/** The options of a render that are props of their own, or managed by the component. */
/** @typedef {"previousLayout" | "positions" | "collapsed" | "collapsible"} OwnOptions */

/**
 * Props that every `<Excaliplant>` has. Objects and arrays are compared by value,
 * see `docs/react.md`. Every other attribute of a `<div>` goes to the container.
 * @typedef {object} CommonProps
 * @property {Record<string, StatusValue | null>} [statuses] Statuses by node or
 *   group ID, set without a render. `null` hides a status of the diagram.
 * @property {PathInput | null} [highlight] A path to highlight, without a render.
 * @property {PathOptions} [highlightOptions]
 * @property {"drag" | "connect" | null} [mode] What pointer and keyboard do:
 *   move elements, or connect two of them. Without it, neither.
 * @property {DragOptions} [dragOptions]
 * @property {ConnectOptions} [connectOptions]
 * @property {boolean} [collapsible] Draw a control at every group and enable it.
 *   With `result`, render it with `collapsible: true` yourself.
 * @property {GroupsOptions} [groupsOptions]
 * @property {MountOptions} [mountOptions] Read when the diagram is first shown.
 * @property {string} [label] Accessible name of the SVG. By default the title of
 *   the diagram, else `Diagram`.
 * @property {(result: any, diagram: DiagramHandle) => void} [onRender] A diagram
 *   is shown. `result` is the render result, or what was passed as `result`.
 * @property {(error: unknown) => void} [onError] A render or a prop failed. The
 *   last diagram stays. Without it the error goes to `reportError()`.
 * @property {(detail: HookEventDetail, event: CustomEvent<HookEventDetail>) => void} [onHook]
 * @property {(detail: MoveDetail, event: CustomEvent<MoveDetail>) => void} [onMove]
 *   Call `event.preventDefault()` to refuse the move.
 * @property {(detail: { from: string, to: string }, event: CustomEvent<{ from: string, to: string }>) => void} [onConnect]
 *   Call `event.preventDefault()` to refuse the connection.
 * @property {(detail: ToggleGroupDetail, event: CustomEvent<ToggleGroupDetail>) => void} [onToggleGroup]
 */

/**
 * PlantUML source, rendered in the browser.
 * @typedef {object} SourceProps
 * @property {string | null} source `null` while there is nothing new to show.
 * @property {never} [graph]
 * @property {never} [result]
 * @property {Omit<ApiOptions, OwnOptions>} [options] Options of `render()`.
 * @property {Positions | null} [positions]
 * @property {string[]} [collapsed]
 * @property {LayoutSnapshot | null} [defaultLayout] `previousLayout` of the
 *   first render, for example one stored with the diagram.
 */

/**
 * Graph data, rendered in the browser.
 * @typedef {object} GraphProps
 * @property {GraphData | null} graph `null` while there is nothing new to show.
 * @property {never} [source]
 * @property {never} [result]
 * @property {Omit<GraphOptions, OwnOptions>} [options] Options of `renderGraph()`.
 * @property {Positions | null} [positions]
 * @property {string[]} [collapsed]
 * @property {LayoutSnapshot | null} [defaultLayout] `previousLayout` of the
 *   first render, for example one stored with the diagram.
 */

/**
 * A finished render, for example from a worker or a server. A new object shows
 * another diagram.
 * @typedef {object} ResultProps
 * @property {Scene | null} result A render result or its Excalidraw document.
 *   `null` while there is nothing new to show.
 * @property {never} [source]
 * @property {never} [graph]
 * @property {never} [options]
 * @property {never} [positions]
 * @property {never} [collapsed]
 * @property {never} [defaultLayout]
 */

/**
 * @typedef {CommonProps
 *   & Omit<import("react").HTMLAttributes<HTMLDivElement>, keyof CommonProps | "children" | "dangerouslySetInnerHTML">
 *   & (SourceProps | GraphProps | ResultProps)} ExcaliplantProps
 */

/**
 * What a `ref` of `<Excaliplant>` gives.
 * @typedef {object} ExcaliplantRef
 * @property {HTMLDivElement | null} element The container.
 * @property {DiagramHandle | null} diagram The mounted diagram, `null` until the
 *   first one is shown. The component updates and destroys it: use its `svg`.
 */

/** Props that do not belong on the container. */
const OWN = new Set([
  "source",
  "graph",
  "result",
  "options",
  "positions",
  "collapsed",
  "defaultLayout",
  "statuses",
  "highlight",
  "highlightOptions",
  "mode",
  "dragOptions",
  "connectOptions",
  "collapsible",
  "groupsOptions",
  "mountOptions",
  "label",
  "onRender",
  "onError",
  "onHook",
  "onMove",
  "onConnect",
  "onToggleGroup",
  "children",
  "dangerouslySetInnerHTML",
]);

/** @param {any} props @param {import("react").ForwardedRef<ExcaliplantRef>} ref */
function Component(props, ref) {
  const container = useRef(/** @type {HTMLDivElement | null} */ (null));
  const latest = useRef(props);
  const controller = useRef(/** @type {ReturnType<typeof createController> | null} */ (null));
  const memory = useRef({ shown: false, layout: null });

  useImperativeHandle(
    ref,
    () => ({
      get element() {
        return container.current;
      },
      get diagram() {
        return controller.current?.diagram ?? null;
      },
    }),
    [],
  );
  useEffect(() => {
    const own = createController(
      /** @type {HTMLDivElement} */ (container.current),
      latest,
      memory.current,
    );
    controller.current = own;
    return () => {
      own.dispose();
      controller.current = null;
    };
  }, []);
  useEffect(() => {
    latest.current = props;
    controller.current?.sync();
  });

  const attributes = Object.fromEntries(Object.entries(props).filter(([key]) => !OWN.has(key)));
  // The component renders no children: the SVG is added to the empty element.
  return createElement("div", { ...attributes, ref: container });
}

const Forwarded = forwardRef(Component);
Forwarded.displayName = "Excaliplant";

/**
 * Show a diagram and keep it up to date with the props. It renders nothing on
 * the server except the empty container.
 * @type {(props: ExcaliplantProps & import("react").RefAttributes<ExcaliplantRef>) => import("react").ReactElement}
 * @public
 */
export const Excaliplant = /** @type {any} */ (Forwarded);
