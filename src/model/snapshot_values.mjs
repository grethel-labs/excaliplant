/**
 * Read values of a layout snapshot, which is untrusted.
 * @module model/snapshot_values
 */

import { SNAPSHOT_LIMITS } from "../core/limits.mjs";

/** Raised for a value that a snapshot cannot have. */
export class Invalid extends Error {}

/** @param {unknown} value @param {string} where @returns {object} */
export function record(value, where) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Invalid(`${where} is not an object`);
  return value;
}

/** @param {object} object @param {string} key */
export const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/** Inherited properties do not count. @param {object} object @param {string} key @returns {any} */
export const own = (object, key) =>
  has(object, key) ? /** @type {any} */ (object)[key] : undefined;

/** @param {unknown} v @param {string} where @param {number} [least] @returns {number} */
function finite(v, where, least = -SNAPSHOT_LIMITS.maxCoordinate) {
  if (typeof v !== "number" || !(v >= least && v <= SNAPSHOT_LIMITS.maxCoordinate))
    throw new Invalid(`${where} has an invalid number`);
  return v;
}

/** @param {object} object @param {string} key @param {string} where @param {number} [least] */
export const coordinate = (object, key, where, least) => finite(own(object, key), where, least);

/** @param {object} item @param {string} where @returns {import("../layout/labels.mjs").Box} */
export const box = (item, where) => ({
  x: coordinate(item, "x", where),
  y: coordinate(item, "y", where),
  w: coordinate(item, "width", where, 0),
  h: coordinate(item, "height", where, 0),
});

/** @param {unknown} p @param {string} where @returns {[number, number]} */
export function point(p, where) {
  if (!Array.isArray(p) || p.length !== 2) throw new Invalid(`${where} has an invalid point`);
  return [finite(p[0], where), finite(p[1], where)];
}

/** Short text of a value for a message. @param {unknown} value */
export function preview(value) {
  const text =
    typeof value === "string"
      ? JSON.stringify(value)
      : String(typeof value === "object" ? "of this kind" : value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}
