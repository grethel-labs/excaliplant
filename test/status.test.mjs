// Status symbols and badges on nodes and groups: the directives, the JSON
// fields, drawing, scene and SVG output, and the diagnostics.

import assert from "node:assert/strict";
import { test } from "node:test";
import { render, renderGraph, GraphDataError, LimitError, ParseError } from "../src/index.mjs";
import { GRAPH_DATA_FIELDS, GRAPH_DATA_STATUSES } from "../src/diagrams/graph/data.mjs";
import { THEME_NAMES, THEMES } from "../src/draw/theme.mjs";
import {
  MAX_BADGES,
  MAX_BADGE_LENGTH,
  MAX_STATUS_TEXT,
  STATUS_STATES,
  statusPieces,
} from "../src/draw/status.mjs";
import { excalidrawToSvg } from "../src/render/svg.mjs";
import { readFile } from "node:fs/promises";

const STATES = ["ok", "warning", "error", "busy", "off", "unknown"];
const marked = (elements, kind) =>
  elements.filter((e) => e.customData?.excaliplantMark?.kind === kind);
const unmarked = (elements) => elements.filter((e) => !e.customData?.excaliplantMark);
const wrap = (lines) => `@startuml\n${lines.join("\n")}\n@enduml`;

test("the six statuses have symbols that differ in shape, not only in colour", () => {
  assert.deepEqual([...STATUS_STATES], STATES);
  assert.deepEqual([...GRAPH_DATA_STATUSES], STATES);
  const outline = (state) => JSON.stringify(statusPieces(state));
  assert.equal(new Set(STATES.map(outline)).size, 6);
  // Also without the outline: the marks inside differ.
  const inside = (state) =>
    JSON.stringify(statusPieces(state).filter((piece) => piece.paint === "glyph"));
  assert.equal(new Set(STATES.map(inside)).size, 6);
});

test("@status and @badge draw a symbol and badges and keep every other element as it was", async () => {
  const plain = [
    "component Orders as orders",
    "component Billing as billing",
    "orders --> billing",
  ];
  const before = await render(wrap(plain), { strict: true, theme: "plain" });
  const after = await render(
    wrap([
      '@status alias:orders warning "Queue is 91% full"',
      '@badge alias:orders "3"',
      '@badge alias:orders "new"',
      "@status alias:billing ok",
      ...plain,
    ]),
    { strict: true, theme: "plain" },
  );
  assert.deepEqual(after.diagnostics, []);
  const base = before.excalidraw.elements;
  const full = after.excalidraw.elements;
  // Marks are added after everything else and take their own part numbers.
  assert.equal(
    full.length,
    base.length + marked(full, "status").length + marked(full, "badge").length,
  );
  const rest = unmarked(full);
  assert.deepEqual(
    rest.map((e) => [e.id, e.type, e.seed, e.versionNonce, e.text, e.width, e.height]),
    base.map((e) => [e.id, e.type, e.seed, e.versionNonce, e.text, e.width, e.height]),
  );
  // The layout did not move: all offsets between elements are the same.
  const dx = rest[0].x - base[0].x;
  const dy = rest[0].y - base[0].y;
  for (const [i, e] of rest.entries()) {
    assert.ok(Math.abs(e.x - base[i].x - dx) < 0.01 && Math.abs(e.y - base[i].y - dy) < 0.01);
    for (const [k, p] of (e.points ?? []).entries()) assert.deepEqual(p, base[i].points[k]);
  }
  // Marks carry the metadata of their node and the hook-free alt text.
  for (const part of [...marked(full, "status"), ...marked(full, "badge")]) {
    assert.equal(part.customData.excaliplantElement.kind, "node");
    assert.ok(["orders", "billing"].includes(part.customData.excaliplantElement.id));
  }
  const alts = full.map((e) => e.customData?.excaliplantMark?.alt).filter(Boolean);
  assert.deepEqual(alts, [
    "Status: warning. Queue is 91% full",
    "Badge: 3",
    "Badge: new",
    "Status: ok",
  ]);
  // The scene is bigger, so the bounds cover the marks.
  const box = (elements) => {
    const xs = elements.flatMap((e) => [e.x, e.x + e.width]);
    const ys = elements.flatMap((e) => [e.y, e.y + e.height]);
    return [Math.min(...xs), Math.min(...ys)];
  };
  assert.deepEqual(box(full), [0, 0]);
  assert.equal(
    JSON.stringify(full.map((e) => e.id)),
    JSON.stringify([...new Set(full.map((e) => e.id))]),
  );
});

test("marks stay inside the part numbering: no ID or seed of another element changes", async () => {
  const source = (status) =>
    wrap([
      ...status,
      "rectangle A as a",
      "rectangle B as b",
      "package P as p {",
      "rectangle C as c",
      "}",
      "a --> b",
      "b --> c",
    ]);
  const first = await render(source([]), { theme: "plain" });
  const second = await render(
    source(['@status alias:b error "x"', "@status alias:p busy", '@badge alias:c "9"']),
    {
      theme: "plain",
    },
  );
  const ids = new Map(first.excalidraw.elements.map((e) => [e.id, e.seed]));
  for (const e of unmarked(second.excalidraw.elements)) assert.equal(ids.get(e.id), e.seed, e.id);
  assert.equal(unmarked(second.excalidraw.elements).length, ids.size);
});

test("a status is drawn on every graph shape without changing the node's label", async () => {
  const shapes = [
    "actor",
    "interface",
    "database",
    "cloud",
    "node",
    "package",
    "usecase",
    "folder",
    "frame",
    "queue",
    "component",
    "card",
    "hexagon",
  ];
  const lines = [
    ...shapes.map((shape) => `@status alias:${shape}x warning "w"`),
    ...shapes.map((shape) => `${shape} "${shape}" as ${shape}x`),
  ];
  const result = await render(wrap(lines), { strict: true, theme: "plain" });
  assert.deepEqual(result.diagnostics, []);
  const status = marked(result.excalidraw.elements, "status");
  const owners = new Set(
    status
      .filter((e) => e.customData.excaliplantMark.alt)
      .map((e) => e.customData.excaliplantElement.id),
  );
  assert.equal(owners.size, shapes.length);
  // Never over a label: no text of a node overlaps the symbol.
  const texts = result.excalidraw.elements.filter(
    (e) => e.type === "text" && !e.customData?.excaliplantMark,
  );
  for (const symbol of status) {
    const own = texts.filter(
      (t) => t.customData?.excaliplantElement?.id === symbol.customData.excaliplantElement.id,
    );
    for (const t of own) {
      const box = { x: symbol.x, y: symbol.y, w: symbol.width, h: symbol.height };
      const overlaps =
        t.x < box.x + box.w &&
        t.x + t.width > box.x &&
        t.y < box.y + box.h &&
        t.y + t.height > box.y;
      assert.ok(!overlaps, `${t.customData.excaliplantElement.id}: ${t.text}`);
    }
  }
});

test("a row of badges that does not fit above the shape continues in a row above", async () => {
  const result = await render(
    wrap([
      '@badge alias:a "aaaaaaaaaa"',
      '@badge alias:a "bbbbbbbbbb"',
      '@badge alias:a "cccccccccc"',
      '@badge alias:a "dddddddddd"',
      'rectangle "Node name" as a',
    ]),
    { strict: true, theme: "plain" },
  );
  const pills = marked(result.excalidraw.elements, "badge").filter((e) => e.type === "rectangle");
  assert.equal(pills.length, 4);
  const [shape] = result.excalidraw.elements;
  assert.ok(
    pills.every((p) => p.x >= shape.x - 0.01),
    "no badge reaches beyond the left edge",
  );
  assert.ok(new Set(pills.map((p) => p.y)).size >= 2, "badges use more than one row");
});

test("diagnostics: invalid status, duplicates, unknown targets and unsupported diagrams", async () => {
  const messages = async (lines) =>
    (await render(wrap(lines), { theme: "plain" })).diagnostics.map(
      (d) => `${d.line}: ${d.message}`,
    );
  assert.deepEqual(await messages(["@status alias:a fine", "rectangle a"]), [
    '2: Unknown status "fine", use ok, warning, error, busy, off, unknown',
  ]);
  assert.deepEqual(await messages(["@status alias:a ok", "@status alias:a error", "rectangle a"]), [
    '3: Duplicate status for "alias:a"',
  ]);
  assert.deepEqual(
    await messages(["@status alias:ghost ok", '@badge alias:ghost "1"', "rectangle a"]),
    ['2: Unknown @status target "alias:ghost"', '3: Unknown @badge target "alias:ghost"'],
  );
  assert.deepEqual(await messages(["@status element:abc ok", "rectangle a"]), [
    "2: Invalid @status declaration",
  ]);
  assert.deepEqual(await messages(["@status alias:a ok text", "rectangle a"]), [
    "2: Invalid @status declaration",
  ]);
  assert.deepEqual(await messages(['@status alias:a ok ""', "rectangle a"]), [
    "2: Invalid @status declaration",
  ]);
  assert.deepEqual(await messages(['@badge alias:a "line\\nbreak"', "rectangle a"]), [
    "2: Invalid @badge declaration",
  ]);
  assert.deepEqual(await messages(["@badge alias:a 3", "rectangle a"]), [
    "2: Invalid @badge declaration",
  ]);
  const unsupported = await render(
    "@startgantt\n@status alias:x ok\n[Task] lasts 3 days\n@endgantt",
    {
      theme: "plain",
    },
  );
  assert.deepEqual(
    unsupported.diagnostics.map((d) => d.message),
    ["@status is not supported in this diagram type"],
  );
  await assert.rejects(
    render(wrap(["@status alias:a nope", "rectangle a"]), { strict: true }),
    (error) => error instanceof ParseError && error.code === "INVALID_STATUS" && error.line === 2,
  );
  await assert.rejects(
    render(wrap(['@badge alias:a "x" y', "rectangle a"]), { strict: true }),
    (error) => error instanceof ParseError && error.code === "INVALID_BADGE",
  );
});

test("limits: status text, badge text and the number of badges", async () => {
  await assert.rejects(
    render(
      wrap([
        `@status alias:a ok ${JSON.stringify("x".repeat(MAX_STATUS_TEXT + 1))}`,
        "rectangle a",
      ]),
    ),
    (error) => error instanceof LimitError && /Status text/.test(error.message),
  );
  await assert.rejects(
    render(
      wrap([`@badge alias:a ${JSON.stringify("x".repeat(MAX_BADGE_LENGTH + 1))}`, "rectangle a"]),
    ),
    (error) => error instanceof LimitError && /Badge text/.test(error.message),
  );
  const many = Array.from({ length: MAX_BADGES + 1 }, (_, i) => `@badge alias:a "${i}"`);
  await assert.rejects(
    render(wrap([...many, "rectangle a"])),
    (error) => error instanceof LimitError && error.line === MAX_BADGES + 2,
  );
  const exact = await render(wrap([...many.slice(0, MAX_BADGES), "rectangle a"]), { strict: true });
  assert.equal(
    marked(exact.excalidraw.elements, "badge").filter((e) => e.type === "rectangle").length,
    MAX_BADGES,
  );
});

test("in raw formats a line that is not a valid directive stays payload", async () => {
  // Not a directive: the line is the start of the payload, which is not JSON.
  await assert.rejects(
    render('@startjson\n@status of the system\n{"a": 1}\n@endjson', { theme: "plain" }),
    /Invalid JSON: Unexpected token '@', "@status of"/,
  );
  // A valid directive opens the preamble, and a format without nodes says so.
  const result = await render('@startjson\n@status alias:x ok\n{"a": 1}\n@endjson', {
    theme: "plain",
  });
  assert.deepEqual(
    result.diagnostics.map((d) => d.message),
    ["@status is not supported in this diagram type"],
  );
});

test("graph data: status and badges, with the JSON path in every error", async () => {
  const options = { theme: "plain", strict: true };
  const result = await renderGraph(
    {
      version: 1,
      nodes: [
        { id: "a", status: { state: "error", text: "Down since 10:42" }, badges: ["3", "eu"] },
        { id: "b", status: { state: "ok", text: null }, badges: null },
        { id: "g", group: true, status: { state: "busy" } },
        { id: "c", parent: "g", status: null },
      ],
      edges: [{ from: "a", to: "b" }],
    },
    options,
  );
  const status = marked(result.excalidraw.elements, "status");
  assert.deepEqual(
    [
      ...new Set(
        status.map(
          (e) =>
            `${e.customData.excaliplantElement.kind}:${e.customData.excaliplantElement.id}:${e.customData.excaliplantMark.state}`,
        ),
      ),
    ],
    ["group:g:busy", "node:a:error", "node:b:ok"],
  );
  assert.ok(
    status.some((e) => e.customData.excaliplantMark.alt === "Status: error. Down since 10:42"),
  );
  const bad = async (node, path, message) =>
    await assert.rejects(
      renderGraph({ version: 1, nodes: [{ id: "a", ...node }] }, options),
      (error) => {
        assert.ok(error instanceof GraphDataError || error instanceof LimitError, String(error));
        assert.match(error.message, new RegExp(`^${path.replace(/[[\].]/g, "\\$&")}: ${message}`));
        return true;
      },
    );
  await bad({ status: "ok" }, "nodes[0].status", "must be an object");
  await bad({ status: {} }, "nodes[0].status.state", "is required");
  await bad({ status: { state: "great" } }, "nodes[0].status.state", "must be one of ok, warning");
  await bad({ status: { state: "ok", text: 5 } }, "nodes[0].status.text", "must be a string");
  await bad({ status: { state: "ok", text: " " } }, "nodes[0].status.text", "must not be empty");
  await bad({ status: { state: "ok", text: "a\nb" } }, "nodes[0].status.text", "must be one line");
  await bad(
    { status: { state: "ok", text: "x".repeat(MAX_STATUS_TEXT + 1) } },
    "nodes[0].status.text",
    "longer than 200",
  );
  await bad({ badges: "3" }, "nodes[0].badges", "must be an array");
  await bad({ badges: [3] }, "nodes[0].badges[0]", "must be a string");
  await bad({ badges: ["a", ""] }, "nodes[0].badges[1]", "must not be empty");
  await bad({ badges: ["a\u0000"] }, "nodes[0].badges[0]", "must be one line");
  await bad({ badges: ["x".repeat(MAX_BADGE_LENGTH + 1)] }, "nodes[0].badges[0]", "longer than 24");
  await bad({ badges: ["1", "2", "3", "4", "5"] }, "nodes[0].badges", "more than 4");
  await assert.rejects(
    renderGraph({ version: 1, nodes: [{ id: "a", status: { state: "ok", glow: 1 } }] }, options),
    /nodes\[0\]\.status\.glow: unknown field/,
  );
  // The fields are in the schema.
  const schema = JSON.parse(
    await readFile(new URL("../docs/graph-data.schema.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(
    Object.keys(schema.$defs.status.properties).sort(),
    [...GRAPH_DATA_FIELDS.status].sort(),
  );
  assert.deepEqual(schema.$defs.status.properties.state.enum, STATES);
  assert.equal(schema.$defs.node.properties.badges.maxItems, MAX_BADGES);
  assert.equal(schema.$defs.badge.maxLength, MAX_BADGE_LENGTH);
  assert.equal(schema.$defs.status.properties.text.anyOf[0].maxLength, MAX_STATUS_TEXT);
});

test("every theme has roles for the six statuses and the badge", () => {
  for (const name of THEME_NAMES) {
    const { roles } = THEMES[name];
    for (const role of [
      "statusOk",
      "statusWarning",
      "statusError",
      "statusBusy",
      "statusOff",
      "statusUnknown",
      "badge",
    ]) {
      assert.ok(roles[role]?.fill && roles[role]?.stroke && roles[role]?.text, `${name}: ${role}`);
    }
  }
});

test("status and badges render in Excalidraw JSON, SVG and PNG with every theme", async () => {
  const source = wrap([
    ...STATES.map((s, i) => `@status alias:n${i} ${s} "${s}"`),
    '@badge alias:n0 "3"',
    ...STATES.map((_, i) => `rectangle "Node ${i}" as n${i}`),
  ]);
  for (const theme of THEME_NAMES) {
    const result = await render(source, { theme, strict: true });
    assert.equal(
      marked(result.excalidraw.elements, "status").filter((e) => e.customData.excaliplantMark.alt)
        .length,
      6,
      theme,
    );
    const svg = await result.toSvg({ embedFont: false });
    assert.doesNotMatch(svg, /data-excaliplant|aria-label/, theme);
    const png = await result.toPng({ scale: 1 });
    assert.equal(png.subarray(1, 4).toString(), "PNG", theme);
  }
});

test("the interactive SVG describes symbols and badges and hides their parts from screen readers", async () => {
  const result = await render(
    wrap([
      '@status alias:a warning "Disk 91%"',
      '@badge alias:a "3"',
      "@hook #n alias:a",
      "rectangle Node as a",
    ]),
    { strict: true, theme: "plain" },
  );
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.equal(svg.match(/role="img" aria-label="Status: warning\. Disk 91%"/g).length, 1);
  assert.equal(svg.match(/role="img" aria-label="Badge: 3"/g).length, 1);
  assert.ok(svg.match(/data-excaliplant-mark="status"[^>]*aria-hidden="true"/g).length >= 2);
  assert.match(svg, /<title>Status: warning\. Disk 91%<\/title>/);
  // Hovering or clicking the node does not recolour its symbol: no variants for marks.
  const marks = svg.split("<g ").filter((part) => part.includes("data-excaliplant-mark"));
  assert.ok(marks.length > 0);
  assert.ok(marks.every((part) => !part.includes('data-excaliplant-variant="hover"')));
});

test("liveStatus keeps the place of a status symbol on every node", async () => {
  const source = wrap(["rectangle A as a", "package P as p {", "rectangle B as b", "}", "a --> b"]);
  const fixed = await render(source, { theme: "plain" });
  const live = await render(source, { theme: "plain", liveStatus: true });
  // Without the option nothing changes.
  assert.deepEqual(fixed.excalidraw, (await render(source, { theme: "plain" })).excalidraw);
  assert.equal(
    fixed.excalidraw.elements.filter((e) => e.customData?.excaliplantStatusSlot).length,
    0,
  );
  const slots = live.excalidraw.elements.filter((e) => e.customData?.excaliplantStatusSlot);
  assert.deepEqual(slots.map((e) => e.customData.excaliplantElement.id).sort(), ["a", "b", "p"]);
  for (const e of slots) {
    const { x, y, colors } = e.customData.excaliplantStatusSlot;
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
    assert.equal(colors.split(";").length, 6);
  }
  const svg = await live.toSvg({ interactive: true, embedFont: false });
  assert.equal(svg.match(/data-excaliplant-status-slot="/g).length, 3);
  assert.doesNotMatch(await live.toSvg({ embedFont: false }), /data-excaliplant/);
  // A first badge leaves the room of the symbol free.
  const badgeWith = async (liveStatus) =>
    marked(
      (
        await render(wrap(['@badge alias:a "1"', "rectangle A as a"]), {
          theme: "plain",
          liveStatus,
        })
      ).excalidraw.elements,
      "badge",
    )[0].x;
  const [withoutRoom, withRoom] = [await badgeWith(false), await badgeWith(true)];
  assert.ok(withoutRoom > withRoom + 10);
});

test("sequence participants take a status and badges on the head at the top only", async () => {
  const result = await render(
    wrap([
      '@status alias:A ok "up"',
      '@badge alias:B "2"',
      "actor Alice as A",
      "participant Bob as B",
      "A -> B : hi",
    ]),
    { strict: true, theme: "plain" },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.equal(
    marked(result.excalidraw.elements, "status").filter((e) => e.customData.excaliplantMark.alt)
      .length,
    1,
  );
  const alice = marked(result.excalidraw.elements, "status")[0];
  const [head] = result.excalidraw.elements.filter(
    (e) => e.customData?.excaliplantElement?.id === "A" && e.type === "text",
  );
  assert.ok(alice.y < head.y, "the symbol is on the head at the top");
});

test("a JSON file with excalidraw output keeps working without marks", async () => {
  const result = await render(wrap(["rectangle A"]), { theme: "plain" });
  assert.equal(
    excalidrawToSvg(result.excalidraw, { interactive: true, embedFont: false }).includes(
      "data-excaliplant-mark",
    ),
    false,
  );
});

test("marks never cover a label or title or the marks of another element", async () => {
  const { GRAPH_DATA_SHAPES } = await import("../src/diagrams/graph/data.mjs");
  const badges = ["1", "22", "prod", "a long badge text here"];
  const mark = { status: { state: "warning", text: "w" }, badges };
  const extent = (e) => {
    if (!e.points) return { x: e.x, y: e.y, width: e.width, height: e.height };
    const xs = e.points.map(([px]) => e.x + px);
    const ys = e.points.map(([, py]) => e.y + py);
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    };
  };
  const overlap = (p, q) => {
    const a = extent(p);
    const b = extent(q);
    return (
      a.x < b.x + b.width - 0.01 &&
      a.x + a.width > b.x + 0.01 &&
      a.y < b.y + b.height - 0.01 &&
      a.y + a.height > b.y + 0.01
    );
  };
  const failures = [];
  for (const direction of ["TB", "LR"]) {
    for (const shape of GRAPH_DATA_SHAPES) {
      // These shapes are always groups: without children they are not leaves.
      const alwaysGroup = ["package", "folder", "frame"].includes(shape);
      for (const kind of alwaysGroup ? ["group"] : ["leaf", "group", "leaves"]) {
        const nodes =
          kind === "leaf"
            ? [{ id: "x", label: "Name", shape, ...mark }]
            : kind === "group"
              ? [
                  { id: "x", label: "Name", shape, group: true, ...mark },
                  { id: "c", label: "Child", parent: "x", status: { state: "ok" }, badges: ["eu"] },
                ]
              : [
                  { id: "x", label: "Name", shape, ...mark },
                  { id: "y", label: "Other", shape, ...mark },
                  { id: "z", label: "Third", shape },
                ];
        const edges =
          kind === "leaves"
            ? [
                { from: "x", to: "y" },
                { from: "y", to: "z" },
              ]
            : [];
        let doc;
        try {
          doc = (await renderGraph({ version: 1, direction, nodes, edges }, { theme: "plain" }))
            .excalidraw;
        } catch (error) {
          // A shape that cannot be a group says so with the path of the field.
          if (!(error instanceof GraphDataError)) throw error;
          continue;
        }
        const all = doc.elements;
        const owner = (e) => e.customData?.excaliplantElement?.id;
        const labels = all.filter(
          (e) =>
            e.type === "text" && !e.customData?.excaliplantMark && e.customData?.excaliplantElement,
        );
        const marks = all.filter((e) => e.customData?.excaliplantMark && e.type !== "text");
        for (const m of marks) {
          for (const label of labels) {
            if (overlap(m, label))
              failures.push(
                `${direction} ${shape} ${kind}: ${owner(m)} mark covers "${label.text}"`,
              );
          }
          for (const other of marks) {
            // A port is a 16 px stub: its row of badges can reach the next node's in a tight layout.
            if (shape !== "port" && owner(other) !== owner(m) && overlap(m, other))
              failures.push(
                `${direction} ${shape} ${kind}: marks of ${owner(m)} and ${owner(other)} overlap`,
              );
          }
        }
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("the reserved slot is where the symbol is drawn, and inside the scene bounds", async () => {
  const { GRAPH_DATA_SHAPES } = await import("../src/diagrams/graph/data.mjs");
  for (const shape of GRAPH_DATA_SHAPES) {
    const nodes = [
      { id: "x", label: "Name", shape, status: { state: "ok" } },
      { id: "y", label: "Other", shape },
    ];
    const doc = (await renderGraph({ version: 1, nodes }, { theme: "plain", liveStatus: true }))
      .excalidraw;
    const slots = doc.elements.filter((e) => e.customData?.excaliplantStatusSlot);
    const slotOf = (id) =>
      slots.find((e) => e.customData.excaliplantElement.id === id).customData.excaliplantStatusSlot;
    // The slot is the centre of the symbol, after the scene was moved to the origin.
    const disc = doc.elements.find(
      (e) => e.customData?.excaliplantMark?.kind === "status" && e.customData.excaliplantMark.alt,
    );
    const centre =
      disc.type === "ellipse" ? [disc.x + disc.width / 2, disc.y + disc.height / 2] : null;
    if (centre) {
      assert.ok(Math.abs(slotOf("x").x - centre[0]) < 0.02, shape);
      assert.ok(Math.abs(slotOf("x").y - centre[1]) < 0.02, shape);
    }
    // The symbol is near the corner of the shape it belongs to.
    const own = doc.elements.filter(
      (e) => e.customData?.excaliplantElement?.id === "x" && !e.customData.excaliplantMark,
    );
    const xs = own.flatMap((e) =>
      e.points ? e.points.map(([px]) => e.x + px) : [e.x, e.x + e.width],
    );
    const ys = own.flatMap((e) =>
      e.points ? e.points.map(([, py]) => e.y + py) : [e.y, e.y + e.height],
    );
    const box = { l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
    const { x, y } = slotOf("x");
    assert.ok(x > (box.l + box.r) / 2 && x <= box.r + 12, `${shape}: right half, x=${x}`);
    assert.ok(y >= box.t - 12 && y < (box.t + box.b) / 2 + 1, `${shape}: upper half, y=${y}`);
    // Padding 0 does not cut a symbol that is placed later.
    const svg = excalidrawToSvg(doc, { padding: 0, embedFont: false });
    const [w, h] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg).slice(1).map(Number);
    const offset = /translate\((-?[\d.]+) (-?[\d.]+)\)/.exec(svg).slice(1).map(Number);
    for (const id of ["x", "y"]) {
      const slot = slotOf(id);
      assert.ok(
        slot.x - 8 + offset[0] >= 0 && slot.y - 8 + offset[1] >= 0,
        `${shape} ${id} left/top`,
      );
      assert.ok(
        slot.x + 8 + offset[0] <= w && slot.y + 8 + offset[1] <= h,
        `${shape} ${id} right/bottom`,
      );
    }
  }
});

test("badges read in the order they were written, from left to right", async () => {
  for (const shape of ["rectangle", "actor", "package"]) {
    const doc = (
      await renderGraph(
        {
          version: 1,
          nodes: [
            {
              id: "x",
              label: "A node with a wide label",
              shape,
              group: shape === "package",
              badges: ["one", "two", "three"],
            },
          ],
        },
        { theme: "plain" },
      )
    ).excalidraw;
    const texts = doc.elements
      .filter((e) => e.type === "text" && e.customData?.excaliplantMark?.kind === "badge")
      // The row at the symbol first, then the rows above it, each from left to right.
      .sort((a, b) => b.y - a.y || a.x - b.x)
      .map((e) => e.text);
    assert.deepEqual(texts, ["one", "two", "three"], shape);
  }
});

test("a badge wider than its shape is cut with an ellipsis and keeps its full text alternative", async () => {
  const text = "a long badge text here";
  const doc = (
    await renderGraph({ version: 1, nodes: [{ id: "x", badges: [text] }] }, { theme: "plain" })
  ).excalidraw;
  const shown = doc.elements.find((e) => e.type === "text" && e.customData?.excaliplantMark);
  assert.match(shown.text, /^a.*…$/);
  assert.ok(shown.text.length < text.length);
  assert.ok(doc.elements.some((e) => e.customData?.excaliplantMark?.alt === `Badge: ${text}`));
});

test("badges keep off the ends of the edges of their node", async () => {
  const { GRAPH_DATA_SHAPES } = await import("../src/diagrams/graph/data.mjs");
  const sets = [["1"], ["12k", "replica"], ["1 update", "prod", "a long badge text here"]];
  const END = 20;
  const failures = [];
  let checked = 0;
  for (const direction of ["TB", "LR"]) {
    for (const shape of GRAPH_DATA_SHAPES) {
      if (["package", "folder", "frame", "port"].includes(shape)) continue;
      for (const incoming of [1, 2, 3, 4]) {
        const badges = sets[incoming % sets.length];
        const nodes = [
          { id: "t", label: "Target", shape, status: { state: "error" }, badges },
          ...Array.from({ length: incoming }, (_, i) => ({ id: `s${i}`, label: `S${i}` })),
        ];
        const edges = nodes.slice(1).map((n) => ({ from: n.id, to: "t", endHead: "arrow" }));
        let doc;
        try {
          doc = (await renderGraph({ version: 1, direction, nodes, edges }, { theme: "plain" }))
            .excalidraw;
        } catch (error) {
          if (!(error instanceof GraphDataError)) throw error;
          continue;
        }
        const own = (e) => e.customData?.excaliplantElement?.id === "t";
        const target = doc.elements.find((e) => own(e) && !e.customData?.excaliplantMark);
        const boxes = doc.elements.filter(
          (e) =>
            own(e) && e.customData?.excaliplantMark?.kind === "badge" && e.type === "rectangle",
        );
        const lines = doc.elements.filter(
          (e) => e.points && !own(e) && !e.customData?.excaliplantMark,
        );
        for (const line of lines) {
          const pts = line.points.map(([px, py]) => [line.x + px, line.y + py]);
          // The end that is nearer to the target.
          const cx = target.x + target.width / 2;
          const cy = target.y + target.height / 2;
          const d = (p) => Math.hypot(p[0] - cx, p[1] - cy);
          if (d(pts[0]) < d(pts[pts.length - 1])) pts.reverse();
          if (d(pts[pts.length - 1]) > Math.max(target.width, target.height)) continue;
          const near = [pts[pts.length - 1]];
          let left = END;
          for (let i = pts.length - 1; i > 0 && left > 0; i--) {
            const [ax, ay] = pts[i];
            const [bx, by] = pts[i - 1];
            const len = Math.hypot(bx - ax, by - ay);
            near.push(
              len <= left
                ? pts[i - 1]
                : [ax + ((bx - ax) * left) / len, ay + ((by - ay) * left) / len],
            );
            left -= len;
          }
          const x0 = Math.min(...near.map((p) => p[0]));
          const x1 = Math.max(...near.map((p) => p[0]));
          const y0 = Math.min(...near.map((p) => p[1]));
          const y1 = Math.max(...near.map((p) => p[1]));
          checked++;
          for (const b of boxes) {
            if (
              b.x < x1 - 0.01 &&
              b.x + b.width > x0 + 0.01 &&
              b.y < y1 - 0.01 &&
              b.y + b.height > y0 + 0.01
            )
              failures.push(`${direction} ${shape} ${incoming} edges: a badge covers an edge end`);
          }
        }
      }
    }
  }
  assert.ok(checked > 50, `only ${checked} edge ends were checked`);
  assert.deepEqual(failures, []);
});

test("the badge place is the first free one, and the symbol stays in its corner", async () => {
  const nodes = [
    { id: "t", label: "Target", status: { state: "ok" }, badges: ["12k"] },
    { id: "s", label: "Source" },
  ];
  const place = async (edges) => {
    const doc = (await renderGraph({ version: 1, nodes, edges }, { theme: "plain" })).excalidraw;
    const own = (e) => e.customData?.excaliplantElement?.id === "t";
    const badge = doc.elements.find(
      (e) => own(e) && e.customData?.excaliplantMark?.kind === "badge" && e.type === "rectangle",
    );
    const body = doc.elements.find((e) => own(e) && !e.customData?.excaliplantMark);
    const symbol = doc.elements.find(
      (e) => own(e) && e.customData?.excaliplantMark?.kind === "status",
    );
    return { badge, body, symbol };
  };
  const free = await place([]);
  assert.ok(free.badge.x + free.badge.width <= free.symbol.x + 1, "free: left of the symbol");
  const hit = await place([{ from: "s", to: "t", endHead: "arrow" }]);
  assert.equal(hit.symbol.x - hit.body.x, free.symbol.x - free.body.x);
  assert.equal(hit.symbol.y - hit.body.y, free.symbol.y - free.body.y);
  assert.ok(hit.badge.x >= hit.symbol.x + hit.symbol.width - 1 || hit.badge.y !== free.badge.y);
});
