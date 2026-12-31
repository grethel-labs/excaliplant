/**
 * Make the controls of groups in an inline excaliplant SVG usable, so that
 * people can collapse and expand a group.
 * @module browser/groups
 */

/**
 * What the control of a group shows.
 * @typedef {object} GroupControl
 * @property {string} id ID of the group.
 * @property {string} title Title of the group in one line, or its ID.
 * @property {boolean} collapsed
 * @property {number} hidden Number of nodes and groups that a collapsed group hides, else 0.
 */

/**
 * @typedef {object} GroupsOptions
 * @property {(group: GroupControl) => string} [label] Name of a control for
 *   screen readers. By default the title, and the number of hidden elements
 *   for a collapsed group. That it is expanded or collapsed is said anyway.
 */

/**
 * Detail of an `excaliplant:toggle-group` event.
 * @typedef {{ id: string, collapsed: boolean }} ToggleGroupDetail `collapsed` is the wanted state.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const TOGGLE = '[data-excaliplant-mark="toggle"]';
const NAME = "data-excaliplant-toggle-name";
/** Smallest size in CSS pixels in which a control reacts, by pointer. @type {Record<string, number>} */
const TARGET = { mouse: 24, pen: 24, touch: 40 };
const MAX_LABEL = 200;
/** How long a finger or pen may take to send its click after the release, in milliseconds. */
const LATE_CLICK_MS = 700;
/**
 * Properties of the SVG, shared with other files without imports: the cleanup of
 * the running binding, which `destroy()` of a mounted diagram calls too, and how
 * to give up an attribute that bound hooks keep.
 */
const RUNNING = Symbol.for("excaliplant.groups");
const HAND_OVER = Symbol.for("excaliplant.hand-over");

/** @param {unknown} options */
function checkOptions(options) {
  const proto =
    typeof options === "object" && options !== null ? Object.getPrototypeOf(options) : 0;
  if (options !== undefined && proto !== Object.prototype && proto !== null)
    throw new TypeError("Expected an options object");
  const given = /** @type {Record<string, any>} */ (options ?? {});
  const label = Object.hasOwn(given, "label") ? given.label : undefined;
  if (label !== undefined && typeof label !== "function")
    throw new TypeError("label is a function");
  return { label: /** @type {GroupsOptions["label"]} */ (label) };
}

/**
 * Enable the controls that a render with `collapsible: true` draws before the
 * titles of groups, on an SVG rendered with `interactive: true`. A click, a tap
 * or Enter or Space on a control sends one bubbling, cancelable
 * `excaliplant:toggle-group` CustomEvent with a {@link ToggleGroupDetail} to the
 * SVG. The diagram is not changed: the host adds the ID to the render option
 * `collapsed` or takes it away, renders again and updates the diagram.
 *
 * Each control is a button with its state and the title of the group. Hooks,
 * links and `enableConnect()` do not react to it. The binding follows a mounted
 * diagram, and the keyboard focus stays on the control. A second call on the
 * same SVG replaces the first one, and `destroy()` of a mounted diagram ends it.
 *
 * @param {SVGSVGElement} svg
 * @param {GroupsOptions} [options]
 * @returns {() => void} Remove everything it added.
 * @throws {TypeError} For an SVG that is not inline, or options of the wrong type.
 * @public
 */
export function enableGroups(svg, options) {
  const view = svg?.ownerDocument?.defaultView;
  if (svg?.localName !== "svg" || svg.namespaceURI !== SVG_NS || !view)
    throw new TypeError("Expected an inline SVG element");
  const { label } = checkOptions(options);
  const shared = /** @type {any} */ (svg);
  // Replacing a binding takes its tab stops away for a moment.
  const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
  const held = /** @type {SVGElement | null} */ (root.activeElement ?? null);
  const heldVisibly = Boolean(held?.matches(":focus-visible"));
  shared[RUNNING]?.();

  /** The first primitive of each control, by group. @type {Map<string, SVGElement>} */
  let controls = new Map();
  /**
   * Attributes set for focus and screen readers, with what was there before.
   * @type {Map<Element, Map<string, { value: string, original: string | null }>>}
   */
  const added = new Map();
  /**
   * The press on a control whose click has not come yet. Only some browsers name
   * the pointer and its kind in a click.
   * @type {{ control: string, id: number, type: string, timer: number | null } | null}
   */
  let press = null;
  /** The control on which Space went down. @type {string | null} */
  let space = null;
  let reported = false;
  let stopped = false;

  /** @param {Element} el @param {string} name @param {string} value @param {boolean} [replace] */
  function add(el, name, value, replace = false) {
    const original = el.getAttribute(name);
    if (original !== null && !replace) return;
    el.setAttribute(name, value);
    if (!added.has(el)) added.set(el, new Map());
    added.get(el)?.set(name, { value, original });
  }

  /** @param {Element} el @returns {GroupControl} */
  function read(el) {
    const id = /** @type {string} */ (el.getAttribute("data-excaliplant-key"));
    const collapsed = el.getAttribute("data-excaliplant-toggle") === "collapsed";
    const hidden = Number(el.getAttribute("data-excaliplant-hidden")) || 0;
    return { id, title: el.getAttribute(NAME) || id, collapsed, hidden };
  }

  /** @param {GroupControl} group */
  function nameOf(group) {
    const { title, collapsed, hidden } = group;
    try {
      const text = label?.({ ...group });
      if (typeof text === "string" && text.trim()) return text;
    } catch (error) {
      // Once: the same mistake would repeat for every group.
      if (!reported) {
        reported = true;
        if (view.reportError) view.reportError(error);
        else
          view.setTimeout(() => {
            throw error;
          });
      }
    }
    return `${title.slice(0, MAX_LABEL)}${collapsed ? ` (${hidden})` : ""}`;
  }

  function scan() {
    controls = new Map();
    for (const el of svg.querySelectorAll(TOGGLE)) {
      const id = el.getAttribute("data-excaliplant-key");
      if (id === null || el.closest("svg") !== svg) continue;
      add(el, "cursor", "pointer");
      if (controls.has(id) || !el.hasAttribute(NAME)) continue;
      controls.set(id, /** @type {SVGElement} */ (el));
      const group = read(el);
      // Without this binding the control is an image that says its state.
      const isImage = el.getAttribute("role") === "img";
      add(el, "role", "button", isImage);
      add(el, "tabindex", "0");
      add(el, "aria-expanded", String(!group.collapsed));
      add(el, "aria-label", nameOf(group), isImage);
    }
  }

  function removeAdded() {
    for (const [el, attributes] of added) {
      for (const [name, { value, original }] of attributes) {
        // Hooks bound later keep it. Somebody else's value stays.
        if (shared[HAND_OVER]?.(el, name, value, original) || el.getAttribute(name) !== value)
          continue;
        if (original === null) el.removeAttribute(name);
        else el.setAttribute(name, original);
      }
    }
    added.clear();
  }

  /** The control that an element in the SVG belongs to. @param {unknown} target @returns {string | null} */
  function controlOf(target) {
    if (!(target instanceof view.Element) || target.closest("svg") !== svg) return null;
    const id = target.closest(TOGGLE)?.getAttribute("data-excaliplant-key") ?? null;
    return id !== null && controls.has(id) ? id : null;
  }

  /**
   * The control under a pointer. A small one reacts to a larger area, as far as
   * that shows the group itself or the background, not something else.
   * @param {MouseEvent} event
   * @param {string} type
   * @returns {string | null}
   */
  function controlAt(event, type) {
    const target = /** @type {Element} */ (event.composedPath()[0]);
    const direct = controlOf(target);
    if (direct !== null) return direct;
    if (!(target instanceof view.Element) || target.closest("svg") !== svg) return null;
    const over = target.closest("[data-excaliplant-key]")?.getAttribute("data-excaliplant-key");
    const size = TARGET[type] ?? TARGET.mouse;
    for (const [id, el] of controls) {
      if (over !== undefined && over !== id) continue;
      const { left, top, width, height } = el.getBoundingClientRect();
      if (!width || !height) continue;
      const dx = Math.abs(event.clientX - left - width / 2);
      const dy = Math.abs(event.clientY - top - height / 2);
      if (dx <= Math.max(width, size) / 2 && dy <= Math.max(height, size) / 2) return id;
    }
    return null;
  }

  /** @param {string} id */
  function toggle(id) {
    const el = controls.get(id);
    if (!el) return;
    const detail = { id, collapsed: !read(el).collapsed };
    svg.dispatchEvent(
      new view.CustomEvent("excaliplant:toggle-group", { bubbles: true, cancelable: true, detail }),
    );
  }

  /** @param {Event} event */
  function swallow(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function endPress() {
    if (press?.timer) view.clearTimeout(press.timer);
    press = null;
  }

  /** @param {PointerEvent} event */
  function pointerdown(event) {
    if (!event.isPrimary || event.button !== 0) return;
    endPress();
    const control = controlAt(event, event.pointerType);
    if (control === null) return;
    press = { control, id: event.pointerId, type: event.pointerType, timer: null };
    // Whatever starts with a press leaves one alone that is taken already.
    event.preventDefault();
  }

  /** The pointer is gone without a click, or sends it about now. @param {PointerEvent} event */
  function pointerend(event) {
    if (!press || event.pointerId !== press.id) return;
    if (event.type === "pointercancel") endPress();
    // The button of a chord is released without a pointerup.
    else if (event.type === "pointerup" || !(event.buttons & 1))
      press.timer ??= view.setTimeout(endPress, press.type === "mouse" ? 0 : LATE_CLICK_MS);
  }

  /** @param {MouseEvent} event */
  function click(event) {
    if (event.button !== 0 || !event.composedPath().includes(svg)) return;
    // Keys, scripts and screen readers send a click without a press.
    const last = event.isTrusted && event.detail > 0 ? press : null;
    if (last) endPress();
    // A press and a release on different elements never give a click on a control itself.
    const id =
      controlOf(event.composedPath()[0]) ??
      (last && controlAt(event, last.type) === last.control ? last.control : null);
    if (last || id !== null) swallow(event);
    if (id === null || (last && last.control !== id)) return;
    // Like a button of the page. The default action of the press was prevented.
    controls.get(id)?.focus(/** @type {any} */ ({ preventScroll: true, focusVisible: false }));
    toggle(id);
  }

  /** @param {KeyboardEvent} event */
  function keyTarget(event) {
    if (event.key !== "Enter" && event.key !== " ") return null;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
    return controlOf(event.composedPath()[0]);
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    const id = keyTarget(event);
    if (!event.repeat) space = null;
    if (id === null) return;
    swallow(event);
    if (event.repeat) return;
    if (event.key === "Enter") toggle(id);
    else space = id;
  }

  /** @param {KeyboardEvent} event */
  function keyup(event) {
    const id = keyTarget(event);
    if (id === null) return;
    swallow(event);
    const started = space;
    if (event.key !== " ") return;
    space = null;
    if (started === id) toggle(id);
  }

  // Before every listener on the SVG, in whatever order features were enabled.
  const page = root instanceof view.ShadowRoot ? root : svg.ownerDocument;
  /** @type {[EventTarget, string, any, boolean?][]} */
  const listeners = [
    [page, "pointerdown", pointerdown, true],
    // Anywhere, also outside of a shadow root.
    [view, "pointerup", pointerend, true],
    [view, "pointercancel", pointerend, true],
    [view, "pointermove", pointerend, true],
    [page, "click", click, true],
    [page, "keydown", keydown, true],
    [page, "keyup", keyup, true],
    // Other features must not take the attributes for those of the drawing.
    [svg, "excaliplant:update", removeAdded, true],
    [svg, "excaliplant:update", () => stopped || scan()],
  ];

  function cleanup() {
    if (stopped) return;
    stopped = true;
    for (const [target, type, listener, capture] of listeners)
      target.removeEventListener(type, listener, capture);
    endPress();
    removeAdded();
    if (shared[RUNNING] === cleanup) delete shared[RUNNING];
  }

  scan();
  for (const [target, type, listener, capture] of listeners)
    target.addEventListener(type, listener, capture);
  shared[RUNNING] = cleanup;
  if (held && svg.contains(held) && root.activeElement !== held)
    held.focus(/** @type {any} */ ({ preventScroll: true, focusVisible: heldVisibly }));
  return cleanup;
}
