/**
 * Tell whether two inputs of a diagram are the same, so that a new but equal
 * object does not render again. Works without a DOM.
 * @module browser/same_input
 */

/** Comparing more values than this counts as a change. */
export const MAX_COMPARED_VALUES = 1_000_000;

/** A plain object, also one of another frame or without a prototype. @param {unknown} value */
function isPlain(value) {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** Own keys that have a value: a key set to `undefined` is like a missing one. */
const keysOf = (/** @type {Record<string, unknown>} */ value) =>
  Object.keys(value).filter((key) => value[key] !== undefined);

/**
 * Compare plain JSON data by value: arrays item by item, plain objects key by
 * key in any order, dates by their time. Everything else, such as functions and
 * instances of classes, is compared by identity.
 *
 * The inputs are not trusted: the comparison does not recurse, so deep nesting
 * and cycles cannot overflow the stack, and it gives up after
 * {@link MAX_COMPARED_VALUES} values. Giving up answers `false`, which only
 * costs a render.
 * @param {unknown} first
 * @param {unknown} second
 */
export function sameInput(first, second) {
  /** Pairs that are still to be compared. @type {unknown[]} */
  const open = [first, second];
  let count = 1;
  while (open.length) {
    const b = /** @type {any} */ (open.pop());
    const a = /** @type {any} */ (open.pop());
    if (Object.is(a, b)) continue;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      if ((count += a.length) > MAX_COMPARED_VALUES) return false;
      for (let i = 0; i < a.length; i++) open.push(a[i], b[i]);
    } else if (a instanceof Date) {
      if (!(b instanceof Date) || !Object.is(a.getTime(), b.getTime())) return false;
    } else {
      if (!isPlain(a) || !isPlain(b)) return false;
      const keys = keysOf(a);
      if (keys.length !== keysOf(b).length) return false;
      if ((count += keys.length) > MAX_COMPARED_VALUES) return false;
      for (const key of keys) {
        if (!Object.hasOwn(b, key)) return false;
        open.push(a[key], b[key]);
      }
    }
  }
  return true;
}
