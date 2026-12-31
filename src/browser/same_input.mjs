/**
 * Tell whether two inputs of a diagram are the same, so that a new but equal
 * object does not render again. Works without a DOM.
 * @module browser/same_input
 */

/** Comparing more values than this counts as a change. */
export const MAX_COMPARED_VALUES = 1_000_000;

/** A plain object, also one of another frame or without a prototype. @param {unknown} value */
export function isPlain(value) {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** Own keys that have a value: a key set to `undefined` is like a missing one. */
const keysOf = (/** @type {Record<string, unknown>} */ value) =>
  Object.keys(value).filter((key) => value[key] !== undefined);

/**
 * Whether two values are of the same sort of thing that can only be compared by
 * identity: functions, or instances of one class.
 * @param {unknown} a
 * @param {unknown} b
 */
function alike(a, b) {
  if (typeof a === "function") return typeof b === "function";
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return !isPlain(a) && !Array.isArray(a) && Object.getPrototypeOf(a) === Object.getPrototypeOf(b);
}

/**
 * Compare plain JSON data by value: arrays item by item, plain objects key by
 * key in any order, dates by their time. Everything else, such as functions and
 * instances of classes, is compared by identity.
 *
 * The inputs are not trusted: the comparison does not recurse, so deep nesting
 * and cycles cannot overflow the stack, and it gives up after
 * {@link MAX_COMPARED_VALUES} values.
 * @param {unknown} first
 * @param {unknown} second
 * @returns {"same" | "changed" | "unknown"} `unknown` if nothing is known to
 *   differ, but not all of it can be compared: the two have other functions or
 *   instances, or are too large.
 */
export function compareInput(first, second) {
  /** Pairs that are still to be compared. @type {unknown[]} */
  const open = [first, second];
  let count = 1;
  let unknown = false;
  while (open.length) {
    const b = /** @type {any} */ (open.pop());
    const a = /** @type {any} */ (open.pop());
    if (Object.is(a, b)) continue;
    if (alike(a, b) && !(a instanceof Date)) {
      unknown = true;
      continue;
    }
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
      return "changed";
    }
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return "changed";
      if ((count += a.length) > MAX_COMPARED_VALUES) return "unknown";
      for (let i = 0; i < a.length; i++) open.push(a[i], b[i]);
    } else if (a instanceof Date) {
      if (!(b instanceof Date) || !Object.is(a.getTime(), b.getTime())) return "changed";
    } else {
      if (!isPlain(a) || !isPlain(b)) return "changed";
      const keys = keysOf(a);
      if (keys.length !== keysOf(b).length) return "changed";
      if ((count += keys.length) > MAX_COMPARED_VALUES) return "unknown";
      for (const key of keys) {
        if (!Object.hasOwn(b, key)) return "changed";
        open.push(a[key], b[key]);
      }
    }
  }
  return unknown ? "unknown" : "same";
}

/**
 * Whether {@link compareInput} finds the two to be the same.
 * @param {unknown} first
 * @param {unknown} second
 */
export function sameInput(first, second) {
  return compareInput(first, second) === "same";
}
