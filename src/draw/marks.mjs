/**
 * Draw the status symbol and the badges of a node or group at one corner of
 * its shape. Nothing here changes the layout: the marks are drawn after
 * everything else, on top of the outline.
 * @module draw/marks
 */

import { roleStyle } from "./theme.mjs";
import { layoutText } from "../layout/measure.mjs";
import {
  BADGE_FONT,
  BADGE_HEIGHT,
  MARK_GAP,
  ROW_STEP,
  STATUS_SIZE,
  STATUS_STATES,
  statusAlt,
  statusPieces,
} from "./status.mjs";

/** @typedef {import("./canvas.mjs").Canvas} Canvas */
/** @typedef {import("./status.mjs").MarkAnchor} MarkAnchor */
/** @typedef {import("./status.mjs").StatusState} StatusState */

/**
 * The theme role of each status.
 * @type {Readonly<Record<StatusState, { role: string }>>}
 */
const STATUS_ROLES = Object.freeze({
  ok: { role: "statusOk" },
  warning: { role: "statusWarning" },
  error: { role: "statusError" },
  busy: { role: "statusBusy" },
  off: { role: "statusOff" },
  unknown: { role: "statusUnknown" },
});

/**
 * Space from the centre of the symbol to where badges can start on its left.
 * The widest symbol, the diamond, reaches 9.5 from the centre.
 */
const SYMBOL_REACH = STATUS_SIZE / 2 + 2;

/**
 * Fill, outline and glyph colour of every status, as the browser needs them to
 * draw a status that the scene did not have: `fill,stroke,text` per status in
 * the order of {@link STATUS_STATES}, separated by `;`.
 * @param {import("./theme.mjs").Theme} theme
 */
export function statusColors(theme) {
  return STATUS_STATES.map((state) => {
    const { fill, stroke, text } = roleStyle(theme, STATUS_ROLES[state].role);
    return [fill, stroke, text].join(",");
  }).join(";");
}

/**
 * Draw what `@status`, `@badge` or graph data gave a node or group.
 * @param {Canvas} canvas
 * @param {string} alias Alias of the node or group.
 * @param {MarkAnchor} anchor
 * @param {any} [first] First primitive of the node. It keeps the place of the
 *   symbol when the scene is rendered with `liveStatus`.
 */
export function drawMarks(canvas, alias, anchor, first) {
  const marks = canvas.marksOf(alias);
  const reserved = canvas.liveStatus;
  if (!marks && !reserved) return;
  const status = marks?.status;
  if (reserved && first) canvas.markSlot(first, anchor.x, anchor.y, statusColors(canvas.theme));
  if (status) {
    canvas.withPart("status", () =>
      canvas.markPart({ kind: "status", state: status.state, alt: statusAlt(status) }, () =>
        drawStatus(canvas, status.state, anchor),
      ),
    );
  }
  const badges = marks?.badges ?? [];
  if (status || reserved) anchor.taken?.push(boxAround(anchor.x, anchor.y, STATUS_SIZE));
  if (badges.length) {
    const texts = badges.map((badge) => badge.text);
    const hasSymbol = status !== undefined || reserved;
    const chosen = chooseBadges(canvas, texts, anchor, hasSymbol);
    anchor.taken?.push(...chosen.boxes);
    canvas.withPart("badges", () => paintBadges(canvas, texts, chosen));
  }
}

/** @param {number} x @param {number} y @param {number} size */
const boxAround = (x, y, size) => ({ x: x - size / 2, y: y - size / 2, w: size, h: size });

/** @param {Box} a @param {Box} b */
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Lay the badges out at the first place that covers no edge end and no mark
 * already drawn: the anchor itself, then each of `anchor.alternatives`. If every
 * place is taken, the first one is used. Only the boxes of this node are compared
 * with the list the caller gives, so the choice is cheap and always the same.
 * @param {Canvas} canvas
 * @param {string[]} texts
 * @param {MarkAnchor} anchor
 * @param {boolean} hasSymbol
 */
function chooseBadges(canvas, texts, anchor, hasSymbol) {
  const variants = [anchor, ...(anchor.alternatives ?? []).map((v) => ({ ...anchor, ...v }))];
  const blocked = [...(anchor.avoid ?? []), ...(anchor.taken ?? [])];
  let first;
  for (const variant of variants) {
    const laid = layoutBadges(canvas, texts, variant, variant.free ? false : hasSymbol);
    first ??= laid;
    if (!laid.boxes.some((box) => blocked.some((other) => overlaps(box, other)))) return laid;
  }
  return /** @type {NonNullable<typeof first>} */ (first);
}

/**
 * @param {Canvas} canvas
 * @param {StatusState} state
 * @param {MarkAnchor} anchor
 */
function drawStatus(canvas, state, anchor) {
  const { fill, stroke, text } = roleStyle(canvas.theme, STATUS_ROLES[state].role);
  for (const piece of statusPieces(state)) {
    const body = piece.paint === "body";
    if (piece.type === "ellipse") {
      const r = piece.r;
      canvas.ellipse(anchor.x + piece.cx - r, anchor.y + piece.cy - r, r * 2, r * 2, {
        fill: body ? fill : text,
        fillStyle: "solid",
        stroke: body ? stroke : text,
        strokeWidth: 1.5,
        roughness: 0,
      });
    } else {
      canvas.line(
        piece.points.map(([x, y]) => [anchor.x + x, anchor.y + y]),
        {
          closed: piece.closed,
          ...(body && { fill, fillStyle: "solid" }),
          stroke: body ? stroke : text,
          strokeWidth: piece.width,
          roughness: 0,
        },
      );
    }
  }
}

/** @typedef {{ x: number, y: number, w: number, h: number }} Box */

/** Widest badge when the shape does not say otherwise. */
const DEFAULT_MAX_BADGE = 140;

/** @param {string} text */
const measure = (text) => layoutText(text, { fontSize: BADGE_FONT, literal: true }).width;

/**
 * The text, or its start and an ellipsis if it is wider than `width`. The full
 * text stays in the text alternative.
 * @param {string} text
 * @param {number} width
 */
function fitText(text, width) {
  if (measure(text) <= width) return text;
  let end = text.length;
  while (end > 1 && measure(`${text.slice(0, end)}\u2026`) > width) end--;
  return `${text.slice(0, end).trimEnd()}\u2026`;
}

/**
 * Place the badges, in the order they were written from left to right.
 * - Badges on the left (the default): they end at the symbol. The first ones that fit stand there,
 *   the next ones in rows above the shape, or with `spill` continues to the
 *   right of the symbol, so that nothing wraps onto a title.
 * - Badges on the right: they start after the symbol. Used where the left is the shape,
 *   such as an icon.
 * @param {Canvas} canvas
 * @param {string[]} texts
 * @param {MarkAnchor} anchor
 * @param {boolean} afterSymbol Keep clear of the symbol, which is there or has its place reserved.
 */
function layoutBadges(canvas, texts, anchor, afterSymbol) {
  const s = roleStyle(canvas.theme, "badge");
  const cap = anchor.maxWidth ?? DEFAULT_MAX_BADGE;
  const shown = texts.map((text) => fitText(text, cap - 10));
  const widths = shown.map((text) => Math.max(BADGE_HEIGHT, measure(text) + 10));
  const reach = afterSymbol ? SYMBOL_REACH + MARK_GAP : 0;
  const half = STATUS_SIZE / 2;
  /** @type {{ index: number, left: number, row: number }[]} */
  const placed = [];
  /** Place texts[from..to) in one row, from `start` towards the right. */
  const row = (
    /** @type {number} */ from,
    /** @type {number} */ to,
    /** @type {number} */ start,
    /** @type {number} */ at,
  ) => {
    let x = start;
    for (let i = from; i < to; i++) {
      placed.push({ index: i, left: x, row: at });
      x += widths[i] + MARK_GAP;
    }
  };
  const total = (/** @type {number} */ from, /** @type {number} */ to) =>
    widths.slice(from, to).reduce((sum, w) => sum + w + MARK_GAP, 0);
  if (anchor.badges === "right") {
    // From the symbol to the right. What does not fit before the end continues in a row above.
    const stop = anchor.limit ?? Infinity;
    let from = 0;
    let at = 0;
    let start = anchor.x + (afterSymbol ? reach : -half);
    while (from < texts.length) {
      let to = from + 1;
      while (to < texts.length && start + total(from, to + 1) - MARK_GAP <= stop) to++;
      row(from, to, start, at);
      from = to;
      at++;
      start = anchor.x - half;
    }
  } else {
    const end = afterSymbol ? anchor.x - reach : anchor.x + half;
    const limit = anchor.limit ?? -Infinity;
    if (anchor.spill) {
      // The first badges that fit stand left of the symbol, the others follow on its right.
      let k = 0;
      while (k < texts.length && total(0, k + 1) <= end - limit + MARK_GAP) k++;
      row(0, k, end - total(0, k) + MARK_GAP, 0);
      row(k, texts.length, anchor.x + (afterSymbol ? reach : half + MARK_GAP), 0);
    } else {
      // The first badges stand at the symbol, the next ones in rows above it.
      let from = 0;
      let at = 0;
      let rowEnd = end;
      while (from < texts.length) {
        let to = from + 1;
        while (to < texts.length && total(from, to + 1) <= rowEnd - limit + MARK_GAP) to++;
        row(from, to, rowEnd - total(from, to) + MARK_GAP, at);
        from = to;
        at++;
        rowEnd = anchor.x + half;
      }
    }
  }
  const list = placed.sort((a, b) => a.index - b.index);
  const boxes = list.map(({ index, left, row: at }) => ({
    x: left,
    y: anchor.y - at * ROW_STEP - BADGE_HEIGHT / 2,
    w: widths[index],
    h: BADGE_HEIGHT,
  }));
  return { shown, widths, list, boxes, s };
}

/**
 * @param {Canvas} canvas
 * @param {string[]} texts
 * @param {ReturnType<typeof layoutBadges>} laid
 */
function paintBadges(canvas, texts, laid) {
  const { shown, widths, list, s } = laid;
  for (const [n, { index, left }] of list.entries()) {
    const width = widths[index];
    const text = shown[index];
    const cy = laid.boxes[n].y + BADGE_HEIGHT / 2;
    canvas.markPart({ kind: "badge", alt: `Badge: ${texts[index]}` }, () => {
      canvas.rect(left, cy - BADGE_HEIGHT / 2, width, BADGE_HEIGHT, {
        fill: s.fill,
        fillStyle: "solid",
        stroke: s.stroke,
        strokeWidth: 1,
        roughness: 0,
        rounded: true,
      });
      canvas.text(text, left + width / 2, cy - (BADGE_FONT * 1.25) / 2, {
        size: BADGE_FONT,
        color: s.text,
        align: "center",
        width: width - 10,
      });
    });
  }
}
