/**
 * What the features that take over pointer and keyboard on a diagram share:
 * telling a click from a drag, keeping a click from hooks and links, tab stops,
 * and messages for screen readers.
 * @module browser/gestures
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
/** Movement in CSS pixels that still counts as a click. @type {Record<string, number>} */
export const THRESHOLD = { mouse: 5, pen: 8, touch: 10 };
/** How long the click of a pen or a finger may take after the release. */
const LATE_CLICK_MS = 700;
/** A property of the SVG: how to give up an attribute that bound hooks keep. */
const HAND_OVER = Symbol.for("excaliplant.hand-over");
/** A property of an element whose tab stop outlives its binding, because it has the focus. */
const KEPT = Symbol.for("excaliplant.kept-tab-stop");
/** What a focused element needs to keep the focus, and to say what it is. */
const FOR_FOCUS = ["tabindex", "role", "aria-label"];

/** @param {SVGSVGElement} svg */
export function checkSvg(svg) {
  if (svg?.localName !== "svg" || svg.namespaceURI !== SVG_NS || !svg.ownerDocument.defaultView) {
    throw new TypeError("Expected an inline SVG element");
  }
}

/**
 * Check that `options` is a plain object.
 * @param {unknown} options
 * @returns {(key: string) => any} Reads own properties only.
 */
export function ownOptions(options) {
  const proto =
    typeof options === "object" && options !== null ? Object.getPrototypeOf(options) : 0;
  if (options !== undefined && proto !== Object.prototype && proto !== null) {
    throw new TypeError("Expected an options object");
  }
  const value = /** @type {Record<string, any>} */ (options ?? {});
  return (key) => (Object.hasOwn(value, key) ? value[key] : undefined);
}

/** Controls in the drawing that a press or a key is meant for, such as the ones that collapse a group. */
const CONTROL = '[data-excaliplant-mark="toggle"]';

/** Whether something belongs to a control, which has its own tab stop. @param {unknown} target */
export const isControl = (target) =>
  !!(/** @type {Partial<Element>} */ (target)?.closest?.(CONTROL));

/**
 * What a movement of the pointer that is down says about its button. With more
 * than one mouse button down, pressing and releasing one of them is a
 * `pointermove` as well.
 * @param {{ chord: boolean }} gesture Remembers another button that was pressed.
 * @param {PointerEvent} event
 * @returns {"down" | "released" | "lost"} "lost" was released outside of the
 *   window, and nothing said so.
 */
export function mainButton(gesture, event) {
  if (event.button > 0) gesture.chord = true;
  if (event.pointerType !== "mouse" || event.buttons & 1) return "down";
  return event.button === 0 ? "released" : "lost";
}

/**
 * Whether a lost pointer capture means nothing. Chrome ends the capture when any
 * button is released, also another one. The main one is still down then, and the
 * window hears of all that follows.
 * @param {{ chord: boolean }} gesture
 * @param {PointerEvent} event
 */
export const isStillDown = (gesture, event) => gesture.chord && (event.buttons & 1) === 1;

/** @param {MouseEvent | KeyboardEvent} event */
export const modified = (event) => event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

/**
 * Report an error of a host function without stopping the feature.
 * @param {Window & typeof globalThis} view
 * @param {unknown} error
 */
export function reportError(view, error) {
  if (view.reportError) view.reportError(error);
  else
    view.setTimeout(() => {
      throw error;
    });
}

/**
 * Swallow the click that the release of a pointer on a node sends, before
 * anything else sees it: no hook, no link, no other binding. It does not
 * depend on the binding that saw the pointer go down, because host code may
 * stop or replace that one before the click arrives. It takes one click of the
 * browser and ends.
 * @param {Window & typeof globalThis} view
 * @param {{ id: number, type: string, claimed: boolean }} gesture A `claimed` touch sends no click.
 */
export function swallowClick(view, gesture) {
  /** Set once the pointer is released. @type {number | null} */
  let timer = null;
  const release = () => {
    // A claimed touch sends no click.
    if (gesture.claimed) return end();
    // A mouse sends its click in this task. Others may send it in a later one.
    timer ??= view.setTimeout(end, gesture.type === "mouse" ? 0 : LATE_CLICK_MS);
  };
  /** @type {[string, (event: any) => void][]} */
  const listeners = [
    [
      "click",
      (event) => {
        // A click from a script is not the one of the pointer.
        if (!event.isTrusted) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        end();
      },
    ],
    ["pointerup", (event) => event.pointerId === gesture.id && release()],
    ["pointercancel", (event) => event.pointerId === gesture.id && end()],
    // The button of a chord was released, without a pointerup.
    ["pointermove", (event) => event.pointerId === gesture.id && !(event.buttons & 1) && release()],
    // The next action. Its click is its own.
    ["pointerdown", (event) => event.pointerType === gesture.type && end()],
    ["keydown", () => timer !== null && end()],
  ];
  function end() {
    if (timer !== null) view.clearTimeout(timer);
    for (const [type, listener] of listeners) view.removeEventListener(type, listener, true);
  }
  for (const [type, listener] of listeners) view.addEventListener(type, listener, true);
}

/**
 * An element beside the diagram whose text screen readers read when it changes.
 * @param {SVGSVGElement} svg
 * @param {string} attribute Marks the element.
 */
export function createAnnouncer(svg, attribute) {
  const page = svg.ownerDocument;
  const view = /** @type {Window & typeof globalThis} */ (page.defaultView);
  const announcer = page.createElement("div");
  announcer.setAttribute(attribute, "");
  announcer.setAttribute("role", "status");
  announcer.setAttribute("aria-live", "polite");
  Object.assign(announcer.style, {
    position: "absolute",
    width: "1px",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    pointerEvents: "none",
  });

  /** Beside the diagram, so that it is also read inside a modal dialog. */
  function place() {
    const parent = svg.parentNode;
    if (parent instanceof view.HTMLElement || parent instanceof view.ShadowRoot) {
      svg.after(announcer);
    } else page.body.append(announcer);
  }

  /** @param {string} text */
  function say(text) {
    // The SVG may have moved, and its old container is gone.
    if (!announcer.isConnected) place();
    announcer.textContent = text;
  }

  return { place, say, remove: () => announcer.remove() };
}

/** A tab stop of its own: a link or an element with a tabindex. @param {Element} el */
function isTabStop(el) {
  const index = el.getAttribute("tabindex");
  if (index !== null) return index !== "-1";
  return el.localName === "a" && (el.hasAttribute("href") || el.hasAttributeNS(XLINK_NS, "href"));
}

/**
 * Attributes that make nodes and groups reachable with the keyboard, and other
 * attributes to take away again.
 * @param {SVGSVGElement} svg
 */
export function createTabStops(svg) {
  /** @type {Map<Element, Map<string, string>>} */
  const added = new Map();

  /** @param {Element} el @param {string} name @param {string} value */
  function add(el, name, value) {
    // What a binding before this one left for the focus is this one's now.
    const kept = /** @type {any} */ (el)[KEPT];
    if (!kept?.take(name) && el.hasAttribute(name)) return;
    el.setAttribute(name, value);
    if (!added.has(el)) added.set(el, new Map());
    added.get(el)?.set(name, value);
  }

  /**
   * Give a node or group a tab stop if it has none. One of a hook, a link or the
   * host stays, with its name and role.
   * @param {import("./vertices.mjs").Vertex} vertex
   * @param {() => string} name
   */
  function offer({ parts, marks }, name) {
    const stop = [...parts, ...marks].some((part) => {
      if (isControl(part)) return false;
      const parent = part.parentElement;
      return (
        (parent?.localName === "a" && isTabStop(parent)) ||
        [part, ...part.querySelectorAll("a, [tabindex]")].some(isTabStop)
      );
    });
    const part = parts[0];
    if (!part) return;
    // A tab stop that was kept for the focus is one to take over.
    if (!(/** @type {any} */ (part)[KEPT]) && (stop || part.hasAttribute("tabindex"))) return;
    add(part, "tabindex", "0");
    add(part, "role", "button");
    if (!part.hasAttribute("aria-labelledby")) add(part, "aria-label", name());
  }

  /** @param {Element} el @param {string} name @param {string} value */
  function takeAway(el, name, value) {
    // Hooks bound later keep it. Somebody else's value stays.
    if (
      !(/** @type {any} */ (svg)[HAND_OVER]?.(el, name, value)) &&
      el.getAttribute(name) === value
    ) {
      el.removeAttribute(name);
    }
  }

  /** @param {Element} el */
  const hasFocus = (el) =>
    /** @type {Document | ShadowRoot} */ (el.getRootNode()).activeElement === el;

  /**
   * Leave these attributes until the focus leaves the element, or another
   * binding takes them over.
   * @param {Element} el
   * @param {Map<string, string>} attributes
   */
  function keepWhileFocused(el, attributes) {
    const element = /** @type {any} */ (el);
    function end() {
      el.removeEventListener("blur", leave);
      delete element[KEPT];
    }
    function leave() {
      // A window that loses focus blurs the element too, which stays focused.
      if (hasFocus(el)) return;
      end();
      for (const [name, value] of attributes) takeAway(el, name, value);
    }
    element[KEPT] = {
      /** @param {string} name */
      take(name) {
        const taken = attributes.delete(name);
        if (!attributes.size) end();
        return taken;
      },
    };
    el.addEventListener("blur", leave);
  }

  /**
   * Take away everything that was added.
   * @param {boolean} [keepFocus] Leave the tab stop of the focused element until
   *   the focus leaves it, so that the focus is not lost.
   */
  function remove(keepFocus = false) {
    for (const [el, attributes] of added) {
      if (keepFocus && attributes.has("tabindex") && hasFocus(el)) {
        const kept = [...attributes].filter(([name]) => FOR_FOCUS.includes(name));
        keepWhileFocused(el, new Map(kept));
        for (const [name] of kept) attributes.delete(name);
      }
      for (const [name, value] of attributes) takeAway(el, name, value);
    }
    added.clear();
  }

  return { add, offer, remove };
}
