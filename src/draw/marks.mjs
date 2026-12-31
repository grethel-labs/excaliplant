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
  if (badges.length) {
    canvas.withPart("badges", () =>
      drawBadges(
        canvas,
        badges.map((badge) => badge.text),
        anchor,
        status !== undefined || reserved,
      ),
    );
  }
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

/**
 * Badges in a row that grows to the left of the symbol. A badge that would
 * reach beyond the left edge of the shape starts a row above it.
 * @param {Canvas} canvas
 * @param {string[]} texts
 * @param {MarkAnchor} anchor
 * @param {boolean} afterSymbol Keep clear of the symbol, which is there or has its place reserved.
 */
function drawBadges(canvas, texts, anchor, afterSymbol) {
  const s = roleStyle(canvas.theme, "badge");
  const rowEnd = anchor.x + STATUS_SIZE / 2;
  let row = 0;
  let cursor = afterSymbol ? anchor.x - SYMBOL_REACH - MARK_GAP : rowEnd;
  let first = true;
  for (const text of texts) {
    const width = Math.max(
      BADGE_HEIGHT,
      layoutText(text, { fontSize: BADGE_FONT, literal: true }).width + 10,
    );
    if (!first && anchor.limit !== undefined && cursor - width < anchor.limit) {
      row++;
      cursor = rowEnd;
    }
    first = false;
    const left = cursor - width;
    const cy = anchor.y - row * ROW_STEP;
    canvas.markPart({ kind: "badge", alt: `Badge: ${text}` }, () => {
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
    cursor = left - MARK_GAP;
  }
}
