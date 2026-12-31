/** PlantUML extension for named, declarative element interactions. */

import { LimitError, ParseError } from "../core/errors.mjs";
import { parseStyleProperty } from "./skin.mjs";
import {
  MAX_BADGES,
  MAX_BADGE_LENGTH,
  MAX_STATUS_TEXT,
  STATUS_STATES,
  isStatusState,
} from "../draw/status.mjs";

/** @typedef {import("../draw/theme.mjs").RoleStyle} RoleStyle */
/** @typedef {import("../core/diagnostics.mjs").Diagnostics} Diagnostics */
/** @typedef {import("../core/source.mjs").SourceLine} SourceLine */

/**
 * @typedef {object} Hook
 * @property {string} name Internal identity shared across scene primitives.
 * @property {string} [id] Author-defined ID.
 * @property {string[]} classes
 * @property {"alias" | "element"} selector
 * @property {string} target
 * @property {true} [clickFromChildren] Forward descendant clicks to this binding.
 * @property {"toggle" | "button"} [clickMode] Activation behavior. Defaults to toggle.
 * @property {string} [parentId] Explicit author-defined parent ID.
 * @property {number} line
 * @property {RoleStyle} hover
 * @property {RoleStyle} click
 */

/** @typedef {Pick<Hook, "selector" | "target" | "line"> & { text: string }} Tooltip */

/**
 * The status of a node or group, from `@status` or graph data.
 * @typedef {object} Status
 * @property {string} target Alias of the node or group.
 * @property {import("../draw/status.mjs").StatusState} state
 * @property {string} [text] Text alternative of the symbol.
 * @property {number} line Source line, 0 for graph data.
 */

/**
 * A badge on a node or group, from `@badge` or graph data.
 * @typedef {object} Badge
 * @property {string} target Alias of the node or group.
 * @property {string} text
 * @property {number} line Source line, 0 for graph data.
 */

/** @param {Diagnostics} diagnostics @param {number} line @param {string} message */
export function reportHookError(diagnostics, line, message) {
  if (diagnostics.strict) throw new ParseError(message, { line, code: "INVALID_HOOK" });
  diagnostics.warn(message, line);
}

/** @param {Diagnostics} diagnostics @param {number} line @param {string} message */
export function reportTooltipError(diagnostics, line, message) {
  if (diagnostics.strict) throw new ParseError(message, { line, code: "INVALID_TOOLTIP" });
  diagnostics.warn(message, line);
}

/** @param {Diagnostics} diagnostics @param {number} line @param {string} message */
export function reportStatusError(diagnostics, line, message) {
  if (diagnostics.strict) throw new ParseError(message, { line, code: "INVALID_STATUS" });
  diagnostics.warn(message, line);
}

/** @param {Diagnostics} diagnostics @param {number} line @param {string} message */
export function reportBadgeError(diagnostics, line, message) {
  if (diagnostics.strict) throw new ParseError(message, { line, code: "INVALID_BADGE" });
  diagnostics.warn(message, line);
}

/**
 * Remove consecutive hook, tooltip, status and badge directives in a page's preamble. The first
 * body line ends the preamble so notes, diagram labels and raw payloads retain their text.
 * @param {SourceLine[]} lines
 * @param {Diagnostics} diagnostics
 * @param {{ raw?: boolean, maxTextLength: number }} options
 * @returns {{ lines: SourceLine[], hooks: Hook[], tooltips: Tooltip[], statuses: Status[], badges: Badge[] }}
 */
export function extractInteractions(lines, diagnostics, options) {
  /** @type {Hook[]} */
  const hooks = [];
  /** @type {Tooltip[]} */
  const tooltips = [];
  /** @type {Status[]} */
  const statuses = [];
  /** @type {Badge[]} */
  const badges = [];
  /** @type {Map<string, number>} Badges by target. */
  const badgeCounts = new Map();
  /** @type {Set<string>} */
  const statusTargets = new Set();
  /** @type {Map<string, Hook>} */
  const byId = new Map();
  /** @type {Map<string, Pick<Hook, "hover" | "click">>} */
  const byClass = new Map();
  /** @type {{ selector: string, state: "hover" | "click", value: RoleStyle, line: number }[]} */
  const styles = [];
  let index = 0;
  let found = false;
  for (; index < lines.length; index++) {
    const { text, line } = lines[index];
    const trimmed = text.trim();
    if (!trimmed) continue;
    if (/^@tooltip(?:\s|$)/i.test(trimmed)) {
      const tooltip = parseTooltip(trimmed, line);
      if (!tooltip && options.raw) break;
      found = true;
      if (!tooltip) reportTooltipError(diagnostics, line, "Invalid @tooltip declaration");
      else {
        if (tooltip.text.length > options.maxTextLength)
          throw new LimitError(`Tooltip longer than ${options.maxTextLength} characters`, { line });
        tooltips.push(tooltip);
      }
      continue;
    }
    if (/^@status(?:\s|$)/i.test(trimmed)) {
      const status = parseStatus(trimmed, line);
      if (!status && options.raw) break;
      found = true;
      if (!status) {
        reportStatusError(diagnostics, line, "Invalid @status declaration");
      } else if (!isStatusState(status.state)) {
        reportStatusError(
          diagnostics,
          line,
          `Unknown status "${status.state}", use ${STATUS_STATES.join(", ")}`,
        );
      } else if (status.text !== undefined && status.text.length > MAX_STATUS_TEXT) {
        throw new LimitError(`Status text longer than ${MAX_STATUS_TEXT} characters`, { line });
      } else if (statusTargets.has(status.target)) {
        reportStatusError(diagnostics, line, `Duplicate status for "alias:${status.target}"`);
      } else {
        statusTargets.add(status.target);
        statuses.push(/** @type {Status} */ (status));
      }
      continue;
    }
    if (/^@badge(?:\s|$)/i.test(trimmed)) {
      const badge = parseBadge(trimmed, line);
      if (!badge && options.raw) break;
      found = true;
      if (!badge) {
        reportBadgeError(diagnostics, line, "Invalid @badge declaration");
        continue;
      }
      if (badge.text.length > MAX_BADGE_LENGTH)
        throw new LimitError(`Badge text longer than ${MAX_BADGE_LENGTH} characters`, { line });
      const count = badgeCounts.get(badge.target) ?? 0;
      if (count >= MAX_BADGES)
        throw new LimitError(`More than ${MAX_BADGES} badges for "alias:${badge.target}"`, {
          line,
        });
      badgeCounts.set(badge.target, count + 1);
      badges.push(badge);
      continue;
    }
    if (!/^@hook(?:\s|$)/i.test(trimmed)) break;
    const declaration =
      /^@hook\s+(?:#?([A-Za-z_][\w-]{0,63})\s+)?(alias|element):(?:"([^"\r\n]+)"|([^"\s]+))((?:\s+\.[A-Za-z_][\w-]{0,63})*)((?:\s+(?:click-from-children|parent:#[A-Za-z_][\w-]{0,63}|click-mode:(?:toggle|button))){0,3})$/i.exec(
        trimmed,
      );
    const style = declaration
      ? null
      : /^@hook\s+([#.]?[A-Za-z_][\w-]{0,63})\s+(hover|click)\s+([A-Za-z][\w-]*)(?:\s*:\s*|\s+)(.+)$/i.exec(
          trimmed,
        );
    // Raw formats can start with literal @hook text, such as a Ditaa row.
    if (options.raw && !declaration && !(found && style)) break;
    found = true;
    if (declaration) {
      const [, id, selector, quoted, token, classList, modifierList] = declaration;
      const classes = [
        ...new Set(
          classList
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((s) => s.slice(1)),
        ),
      ];
      if (!id && classes.length === 0) {
        reportHookError(diagnostics, line, "A hook needs an ID or a class");
        continue;
      }
      if (classes.length > 32) {
        reportHookError(diagnostics, line, "A hook can have up to 32 classes");
        continue;
      }
      if (id && byId.has(id)) {
        reportHookError(diagnostics, line, `Duplicate hook ID "${id}"`);
        continue;
      }
      const modifiers = modifierList.trim().split(/\s+/).filter(Boolean);
      const clickFromChildren = modifiers.some((modifier) =>
        /^click-from-children$/i.test(modifier),
      );
      const parentId = modifiers.find((modifier) => /^parent:#/i.test(modifier))?.slice(8);
      const clickMode = modifiers.find((modifier) => /^click-mode:/i.test(modifier))?.slice(11);
      if (
        modifiers.length >
        new Set(modifiers.map((modifier) => modifier.split(":")[0].toLowerCase())).size
      ) {
        reportHookError(diagnostics, line, "Duplicate hook modifier");
        continue;
      }
      /** @type {Hook} */
      const hook = {
        name: id ?? `@line:${line}:${hooks.length}`,
        id,
        classes,
        selector: /** @type {Hook["selector"]} */ (selector.toLowerCase()),
        target: quoted ?? token,
        ...(clickFromChildren && { clickFromChildren: true }),
        ...(clickMode && { clickMode: clickMode.toLowerCase() === "button" ? "button" : "toggle" }),
        ...(parentId && { parentId }),
        line,
        hover: {},
        click: {},
      };
      hooks.push(hook);
      if (id) byId.set(id, hook);
      for (const name of classes)
        if (!byClass.has(name)) byClass.set(name, { hover: {}, click: {} });
      continue;
    }
    if (style) {
      const [, selector, state, property, raw] = style;
      const value = parseStyleProperty(property, raw);
      if (!value) reportHookError(diagnostics, line, `Invalid hook style "${property}"`);
      else
        styles.push({
          selector,
          state: /** @type {"hover" | "click"} */ (state.toLowerCase()),
          value,
          line,
        });
      continue;
    }
    reportHookError(diagnostics, line, "Invalid @hook declaration");
  }
  for (const { selector, state, value, line } of styles) {
    const target = selector.startsWith(".")
      ? byClass.get(selector.slice(1))
      : byId.get(selector.replace(/^#/, ""));
    if (!target) reportHookError(diagnostics, line, `Unknown hook "${selector}"`);
    else Object.assign(target[state], value);
  }
  for (const hook of hooks) {
    const hover = {};
    const click = {};
    for (const name of hook.classes) {
      const group = byClass.get(name);
      Object.assign(hover, group.hover);
      Object.assign(click, group.click);
    }
    hook.hover = { ...hover, ...hook.hover };
    hook.click = { ...click, ...hook.click };
  }
  return { lines: found ? lines.slice(index) : lines, hooks, tooltips, statuses, badges };
}

/** One line of plain text: no control characters and no noncharacters. */
const SINGLE_LINE = /^[^\u0000-\u001f\u007f-\u009f\uD800-\uDFFF\uFFFE\uFFFF]+$/u;

/**
 * Decode a JSON string literal into one line of text.
 * @param {string} literal
 * @returns {string | null}
 */
function singleLine(literal) {
  try {
    const text = JSON.parse(literal);
    return typeof text === "string" && text.trim() && SINGLE_LINE.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * `@status alias:<target> <status> ["text"]`. The status word is checked by the caller.
 * @param {string} directive
 * @param {number} line
 * @returns {(Omit<Status, "state"> & { state: string }) | null}
 */
function parseStatus(directive, line) {
  const match =
    /^@status\s+alias:(?:"([^"\r\n]+)"|([^"\s]+))\s+([^\s"]+)(?:\s+("[^\r\n]*"))?$/i.exec(
      directive,
    );
  if (!match) return null;
  const [, quoted, token, state, literal] = match;
  const text = literal === undefined ? undefined : singleLine(literal);
  if (text === null) return null;
  return {
    target: quoted ?? token,
    state: state.toLowerCase(),
    ...(text !== undefined && { text }),
    line,
  };
}

/**
 * `@badge alias:<target> "<text>"`.
 * @param {string} directive
 * @param {number} line
 * @returns {Badge | null}
 */
function parseBadge(directive, line) {
  const match = /^@badge\s+alias:(?:"([^"\r\n]+)"|([^"\s]+))\s+("[^\r\n]*")$/i.exec(directive);
  if (!match) return null;
  const [, quoted, token, literal] = match;
  const text = singleLine(literal);
  return text === null ? null : { target: quoted ?? token, text, line };
}

/** @param {string} directive @param {number} line @returns {Tooltip | null} */
function parseTooltip(directive, line) {
  const match = /^@tooltip\s+(alias|element):(?:"([^"\r\n]+)"|([^"\s]+))\s+("[^\r\n]*")$/i.exec(
    directive,
  );
  if (!match) return null;
  const [, selector, quoted, token, literal] = match;
  try {
    const text = JSON.parse(literal);
    return typeof text === "string" && text.trim()
      ? {
          selector: selector.toLowerCase() === "alias" ? "alias" : "element",
          target: quoted ?? token,
          text,
          line,
        }
      : null;
  } catch {
    return null;
  }
}
