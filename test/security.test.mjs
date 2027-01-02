// Hostile-input regression tests: SVG injection, prototype pollution,
// resource limits, regex backtracking and file-system access.

import { test } from "node:test";
import assert from "node:assert/strict";
import { render, renderGraph, preprocessText, GraphDataError } from "../src/index.mjs";
import { LimitError } from "../src/core/errors.mjs";
import { maxIdLength } from "../src/core/limits.mjs";
import { Canvas } from "../src/draw/canvas.mjs";
import { createTheme } from "../src/draw/theme.mjs";
import { sanitizeHookPreview } from "../src/markdown/sanitize.mjs";
import { excalidrawToSvg } from "../src/render/svg.mjs";
import { svgToPng } from "../src/render/png.mjs";
import { urlFaceCss } from "../src/render/font_face.mjs";
import { problemsOf } from "./graph_geometry.mjs";

test("labels are escaped in SVG output", async () => {
  const r = await render(
    '@startuml\nclass "<script>alert(1)</script>" as X\nX : "a&b<img src=x onerror=alert(1)>"\n@enduml',
  );
  const svg = await r.toSvg({ embedFont: false });
  assert.doesNotMatch(svg, /<script>/);
  assert.doesNotMatch(svg, /<img/);
  assert.match(svg, /&lt;script&gt;/);
});

test("colours that are not colours never reach SVG attributes", async () => {
  const r = await render('@startuml\nclass A #red"onload="alert(1)\n@enduml');
  const svg = await r.toSvg({ embedFont: false });
  assert.doesNotMatch(svg, /onload/);
  const doc = structuredClone(r.excalidraw);
  doc.elements[0].strokeColor = '"/><script>alert(1)</script>';
  assert.doesNotMatch(excalidrawToSvg(doc, { embedFont: false }), /<script>/);
});

test("only http(s)/mailto links survive", async () => {
  const r = await render(
    "@startuml\nclass A [[javascript:alert(1)]]\nclass B [[https://example.com]]\n@enduml",
  );
  const links = r.excalidraw.elements.map((e) => e.link).filter(Boolean);
  assert.deepEqual(links, ["https://example.com"]);
});

test("JSON/YAML keys cannot pollute prototypes", async () => {
  await render(
    '@startjson\n{"__proto__": {"polluted": 1}, "constructor": {"prototype": {"x": 1}}}\n@endjson',
  );
  await render("@startyaml\n__proto__:\n  polluted: 1\n@endyaml");
  preprocessText('!$x = {"__proto__": {"polluted": 1}}\n%set_variable_value("__proto__", 1)');
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  assert.equal(/** @type {any} */ ({}).x, undefined);
});

test("input size, line and element limits are enforced", async () => {
  await assert.rejects(
    render("A -> B\n".repeat(10), { limits: { maxInputBytes: 20 } }),
    LimitError,
  );
  await assert.rejects(
    render(`@startuml\n${"A -> B\n".repeat(50)}@enduml`, { limits: { maxLines: 10 } }),
    LimitError,
  );
  const classes = Array.from({ length: 30 }, (_, i) => `class C${i}`).join("\n");
  await assert.rejects(
    render(`@startuml\n${classes}\n@enduml`, { limits: { maxNodes: 5 } }),
    LimitError,
  );
  await assert.rejects(
    render("@startuml\nA -> B\n@enduml", { limits: { maxElements: 3 } }),
    LimitError,
  );
});

test("preprocessor output explosion is bounded", () => {
  const bomb = `!$s = "x"\n!$i = 0\n!while $i < 40\n!$s = $s + $s\n!$i = $i + 1\n!endwhile\n$s`;
  assert.throws(() => preprocessText(bomb), LimitError);
});

test("PNG width is clamped", async () => {
  const r = await render("@startuml\nA -> B\n@enduml");
  const svg = await r.toSvg({ embedFont: false });
  const png = svgToPng(svg, { width: 10_000_000 });
  assert.equal(png.readUInt32BE(16), 16_000);
  assert.equal(svgToPng(svg, { width: 1 }).readUInt32BE(16), 16);
});

test("pathological lines parse in linear-ish time", async () => {
  const cases = [
    `@startuml\n${"-".repeat(20_000)}\n@enduml`,
    `@startuml\nA ${"-".repeat(5_000)}> B\n@enduml`,
    `@startuml\nclass ${"<".repeat(10_000)}\n@enduml`,
    `@startebnf\nrule = ${"a ".repeat(5_000)};\n@endebnf`,
    `@startuml\n${'"'.repeat(15_000)}\n@enduml`,
    `@startuml\n${"[".repeat(10_000)}\n@enduml`,
  ];
  for (const src of cases) {
    const start = Date.now();
    await render(src).catch(() => {});
    assert.ok(Date.now() - start < 3000, `took too long for ${src.slice(10, 30)}`);
  }
});

test("!include never touches the file system without a resolver", async () => {
  const r = await render("@startuml\n!include /etc/passwd\nA -> B\n@enduml");
  assert.ok(r.diagnostics.some((d) => /Cannot resolve/.test(d.message)));
  const r2 = await render("@startuml\n!includeurl https://example.com/x.puml\nA -> B\n@enduml");
  assert.ok(r2.diagnostics.some((d) => /not supported/.test(d.message)));
});

test("markdown: hostile labels never reach the inline SVG unescaped", async () => {
  const { renderMarkdown, createCache } = await import("../src/markdown/index.mjs");
  const diagram =
    '@startuml\nclass "<script>alert(1)</script>" as X\nX : "<img src=x onerror=alert(1)>"\n@enduml';
  const { markdown } = await renderMarkdown(`\`\`\`plantuml\n${diagram}\n\`\`\``, {
    cache: createCache(),
  });
  assert.doesNotMatch(markdown, /<script|<img|<foreignObject|javascript:/i);
  assert.doesNotMatch(markdown, /\son[a-z]+=/i);
  assert.match(markdown, /&lt;script&gt;/);
});

test("markdown: alt text and info attributes cannot break out of attributes", async () => {
  const { renderMarkdown, createCache } = await import("../src/markdown/index.mjs");
  const cache = createCache();
  const evil = '"><script>alert(1)</script>';
  const fence = (/** @type {string} */ info) => `\`\`\`${info}\n@startuml\nA -> B\n@enduml\n\`\`\``;
  const inline = await renderMarkdown(fence(`plantuml {alt='${evil}'}`), { cache });
  assert.doesNotMatch(inline.markdown, /<script/);
  assert.match(inline.markdown, /aria-label="&quot;&gt;&lt;script&gt;/);
  const file = await renderMarkdown(fence(`plantuml {alt='![x](javascript:alert(1)) <b>'}`), {
    cache,
    mode: "file",
  });
  assert.doesNotMatch(file.markdown, /(^|[^\\])<b>|(^|[^\\])\]\(javascript:/);
  const theme = await renderMarkdown(fence(`plantuml {theme='"><svg onload=alert(1)>'}`), {
    cache,
  });
  assert.equal(theme.changed, false);
  assert.match(theme.blocks[0].error ?? "", /Unknown theme/);
});

test("markdown: source kept in comments cannot close the comment", async () => {
  const { renderMarkdown, createCache } = await import("../src/markdown/index.mjs");
  const { scanMarkdown } = await import("../src/markdown/scan.mjs");
  const payload = "@startuml\nnote: --> <script>alert(1)</script> <!-- --!> -->\nA -> B\n@enduml";
  const { markdown } = await renderMarkdown(`\`\`\`plantuml\n${payload}\n\`\`\``, {
    keepSource: true,
    cache: createCache(),
  });
  const comment = markdown.slice(
    markdown.indexOf("<!-- excaliplant:source"),
    markdown.indexOf("\n-->\n") + 4,
  );
  assert.equal(comment.split("-->").length - 1, 1);
  // Outside the (inert) source comment nothing active remains.
  assert.doesNotMatch(markdown.replace(comment, ""), /<script|--!>/);
  assert.doesNotMatch(markdown, /--!>/);
  assert.equal(scanMarkdown(markdown)[0].source, payload);
});

test("markdown: asset directory and URL prefix are validated", async () => {
  const { renderMarkdown } = await import("../src/markdown/index.mjs");
  const doc = "```plantuml\nA -> B\n```";
  for (const assetsDir of ["/etc", "C:\\x", "a\\..\\b", "x:y", "a\0b"]) {
    await assert.rejects(renderMarkdown(doc, { mode: "file", assetsDir }), RangeError);
  }
  for (const assetsUrl of ["javascript:alert(1)", "data:text/html,x", 'x"y', "a<b"]) {
    await assert.rejects(renderMarkdown(doc, { mode: "file", assetsUrl }), RangeError);
  }
});

test("markdown: scanning pathological documents is fast and bounded", async () => {
  const { extractBlocks, renderMarkdown } = await import("../src/markdown/index.mjs");
  const cases = [
    "```plantuml\n".repeat(20_000),
    "<!-- excaliplant:begin hash=abcdef012345 -->\n".repeat(15_000),
    `${"`".repeat(100_000)}plantuml\n`,
    `\`\`\`plantuml ${"{=".repeat(50_000)}\nA\n\`\`\``,
    `\`\`\`plantuml ${'alt="'.repeat(20_000)}\nA\n\`\`\``,
    "~~~\n".repeat(40_000),
  ];
  for (const doc of cases) {
    const start = Date.now();
    extractBlocks(doc);
    await renderMarkdown(doc, { budget: { maxBlocks: 0 } });
    assert.ok(Date.now() - start < 3000, `took too long for ${doc.slice(0, 20)}`);
  }
});

test("markdown: the document budget caps the number of rendered diagrams", async () => {
  const { renderMarkdown, createCache } = await import("../src/markdown/index.mjs");
  const doc = Array.from({ length: 80 }, (_, i) => `\`\`\`puml\nA -> B : n${i}\n\`\`\``).join(
    "\n\n",
  );
  const r = await renderMarkdown(doc, { cache: createCache(), budget: { maxBlocks: 3 } });
  assert.equal(r.blocks.filter((b) => b.error === undefined).length, 3);
  assert.equal(r.blocks.filter((b) => /budget/.test(b.error ?? "")).length, 77);
  const { extractBlocks } = await import("../src/markdown/index.mjs");
  assert.equal(extractBlocks(r.markdown).length, 77);
});

test("markdown: sanitizer removes active content from foreign SVG", async () => {
  const { sanitizeSvg } = await import("../src/markdown/index.mjs");
  const svg = sanitizeSvg(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script><g onclick="x()"><use href="http://e/x.svg#a"/></g><a href=" jav&#x61;script:x()"><rect/></a><image href="http://e/i.png"/><style>@import "http://e/x.css";</style></svg>',
  );
  assert.doesNotMatch(svg, /script|onclick|<use|<image|@import|http:\/\/e|jav/i);
});

test("playground sanitizer keeps only the SVG attributes needed for live hook previews", async () => {
  const input = `<svg onload="alert(1)" display="none" data-excaliplant-hook="root">
    <style>text{white-space:pre;}</style>
    <script>alert(1)</script>
    <foreignObject><div>foreign</div></foreignObject>
    <g data-excaliplant-hook="@line:0:1" data-excaliplant-hook-id="open" data-excaliplant-hook-classes="first second" data-excaliplant-element-id="abc-1" onclick="alert(1)" role="button" tabindex="0" style="display:block" data-excaliplant-unknown="x" id="doc" class="outer">
      <a href="https://example.com/?a=1&amp;b=2"><g data-excaliplant-variant="hover" display="none" pointer-events="none"/></a>
      <a href="jav&#x61;script:x()"><g aria-hidden="true" pointer-events="painted"/></a>
    </g>
    <g data-excaliplant-hook="@line:0:1\n" data-excaliplant-hook-id="&#x61;" data-excaliplant-hook-classes="first\tsecond" data-excaliplant-element-id="bad\nvalue" data-excaliplant-variant="selected" display="block" pointer-events="all" aria-hidden="false" fill="url(https://example.com/resource)"/>
    <rect data-excaliplant-hook="open" data-excaliplant-variant="base" aria-hidden="true" pointer-events="none" width="10"/>
  </svg>`;
  const preview = sanitizeHookPreview(input).replace(/\s+</g, "<");
  assert.equal(
    preview,
    '<svg xmlns="http://www.w3.org/2000/svg"><g data-excaliplant-hook="@line:0:1" data-excaliplant-hook-id="open" data-excaliplant-hook-classes="first second" data-excaliplant-element-id="abc-1"><a href="https://example.com/?a=1&amp;b=2"><g data-excaliplant-variant="hover" display="none" pointer-events="none"/></a><a><g aria-hidden="true" pointer-events="painted"/></a></g><g/><rect width="10"/></svg>',
  );

  const { sanitizeSvg } = await import("../src/markdown/index.mjs");
  const markdownSvg = sanitizeSvg(input);
  assert.match(markdownSvg, /<style>text\{white-space:pre;\}<\/style>/);
  assert.doesNotMatch(markdownSvg, /data-excaliplant-|display=|pointer-events=|aria-hidden=/);
});

test("hook markers accept only valid parent names and literal opt-in values", async () => {
  const result = await render(
    "@startuml\n@hook #details alias:Details\ncomponent Details\n@enduml",
    { strict: true },
  );
  const doc = result.toJSON();
  const [valid, invalid] = doc.elements.filter((el) => el.customData?.excaliplantHook);
  valid.customData.excaliplantHook = {
    ...valid.customData.excaliplantHook,
    parent: "@line:5:2",
    clickFromChildren: true,
    clickMode: "button",
  };
  invalid.customData.excaliplantHook = {
    ...invalid.customData.excaliplantHook,
    parent: 'details" onload="alert(1)',
    clickFromChildren: "true",
    clickMode: 'button" onload="alert(1)',
  };
  const svg = excalidrawToSvg(doc, { interactive: true, embedFont: false });
  const markers = / data-excaliplant-(?:hook-parent|click-from-children|click-mode)="[^"]*"/g;
  const validMarkers = [
    ' data-excaliplant-hook-parent="@line:5:2"',
    ' data-excaliplant-click-from-children="true"',
    ' data-excaliplant-click-mode="button"',
  ];
  assert.deepEqual(svg.match(markers), validMarkers);

  const preview = sanitizeHookPreview(
    svg.replace(
      "</svg>",
      `<g data-excaliplant-hook-parent="outer" data-excaliplant-click-from-children="True"/>
       <g data-excaliplant-hook-parent="outer\n" data-excaliplant-click-from-children="t&#x72;ue" data-excaliplant-click-mode="Button"/>
       <g data-excaliplant-click-mode="b&#x75;tton"/>
       <g data-excaliplant-hook-parent="@line:5:2:1" data-excaliplant-click-from-children="false"/>
       <rect data-excaliplant-hook-parent="outer" data-excaliplant-click-from-children="true" data-excaliplant-click-mode="button"/>
       </svg>`,
    ),
  );
  assert.deepEqual(preview.match(markers), [
    ...validMarkers,
    ' data-excaliplant-hook-parent="outer"',
  ]);
  const { sanitizeSvg } = await import("../src/markdown/index.mjs");
  assert.doesNotMatch(sanitizeSvg(svg), markers);
});

test("logical element attributes escape names and reject malformed metadata", async () => {
  const name = `x" onload="alert(1)`;
  const result = await render(
    `@startuml\ncomponent [<b>&'>] as plain\ncomponent [${name}]\nplain --> [${name}]\n@enduml`,
  );
  const element = (el) => el.customData.excaliplantElement;
  assert.ok(result.excalidraw.elements.some((el) => element(el).id === name));
  const markers = / data-excaliplant-(?:kind|key|from|to)="[^"]*"/g;
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.doesNotMatch(svg.replace(markers, "").replace(/>[^<]*</g, "><"), /onload/);
  assert.match(svg, / data-excaliplant-key="x&quot; onload=&quot;alert\(1\)"/);
  const { sanitizeSvg } = await import("../src/markdown/index.mjs");
  assert.doesNotMatch(sanitizeSvg(svg), /data-excaliplant-|onload="/);

  // Imported documents carry arbitrary metadata.
  const doc = result.toJSON();
  const valid = { kind: "edge", id: "a\n<b>", from: "a", to: "b" };
  const hostile = [
    ...[null, "node", [], { kind: '" onload="alert(1)', id: "a" }, { kind: "__proto__", id: "a" }],
    ...[{ kind: "node" }, { kind: "node", id: { toString: () => "a" } }, { kind: "node", id: 1 }],
    ...["\u0000", "\u001f", "\ud800", "\uffff"].map((id) => ({ kind: "group", id })),
    ...[
      { kind: "edge", id: "a" },
      { kind: "edge", id: "a", from: "a", to: "\u0001" },
    ],
  ];
  const [template] = doc.elements;
  doc.elements = [valid, ...hostile].map((excaliplantElement) => ({
    ...template,
    customData: { excaliplantElement },
  }));
  const imported = excalidrawToSvg(doc, { interactive: true, embedFont: false });
  const withoutColours = imported.replace(/ data-excaliplant-path-colors="[^"]*"/, "");
  assert.deepEqual(withoutColours.match(/ data-excaliplant-[^>]*/g), [
    ' data-excaliplant-kind="edge" data-excaliplant-key="a&#10;&lt;b&gt;" data-excaliplant-from="a" data-excaliplant-to="b"',
  ]);
});

test("repeating long names cannot multiply the output", async () => {
  const table = (name, rows) =>
    `@startuml\nclass "short" as ${name} {\n${"+row\n".repeat(rows)}}\n@enduml`;
  const quotes = '"'.repeat(9000);
  const note = `note on link\n${"**x**y\n".repeat(1380)}end note`;
  // The amount that escaping adds counts as well: `&` and `"` grow in the SVG.
  for (const [kind, source] of [
    ["class", table("n".repeat(15_000), 3000)],
    ["class", table("&".repeat(19_000), 2600)],
    ["class", table("&".repeat(15_000), 150)],
    ["component", `@startuml\ncomponent zz\n[${quotes}] --> [${quotes}]\n${note}\n@enduml`],
  ])
    await assert.rejects(render(source, { kind }), LimitError);

  // Every node in a group also names the group.
  const inside = Array.from({ length: 2500 }, (_, i) => `component c${i}`).join("\n");
  const crowded = `@startuml\npackage "g" as ${"g".repeat(15_000)} {\n${inside}\n}\n@enduml`;
  await assert.rejects(render(crowded, { kind: "component" }), LimitError);

  // One long name on a few parts is fine, and scene IDs stay short.
  const name = "&".repeat(15_000);
  const result = await render(table(name, 2), { kind: "class", strict: true });
  const [first] = result.excalidraw.elements;
  assert.equal(first.customData.excaliplantElement.id, name);
  assert.ok(result.excalidraw.elements.every((el) => el.id.length < 100));
});

test("the limit for repeated names leaves room for large diagrams", () => {
  const canvas = new Canvas({ seed: 1, theme: createTheme("plain") });
  const id = (n) => `com.example.${"department.".repeat(6)}n${String(n).padStart(4, "0")}`;
  assert.ok(id(1).length >= 83);
  /** @param {number} parts */
  const draw = (parts) => () => {
    for (let i = 0; i < parts; i++) canvas.rect(0, 0, 1, 1);
  };
  for (let n = 0; n < 1000; n++) canvas.withElement({ kind: "node", id: id(n) }, draw(10));
  for (let n = 0; n < 3000; n++) {
    const [from, to] = [id(n % 1000), id((n * 7) % 1000)];
    canvas.withElement({ kind: "edge", id: `${from}->${to}#1`, from, to }, draw(5));
  }
  assert.ok(canvas.metadataLength > 5_000_000);
  assert.ok(canvas.metadataLength < maxIdLength(canvas.elements.length) / 2);
});

test("SVG tooltips escape markup and replace invalid XML characters", async () => {
  const payload = "</title><script>alert(1)</script> & 📦\u0000\uD800";
  const result = await render(
    `@startuml\n@tooltip alias:Details ${JSON.stringify(payload)}\ncomponent Details\n@enduml`,
    { strict: true },
  );
  const title = "<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; 📦��</title>";
  const { sanitizeSvg } = await import("../src/markdown/index.mjs");
  const svg = await result.toSvg({ embedFont: false });
  const inline = await result.toSvg({ interactive: true, embedFont: false });
  for (const markup of [svg, sanitizeSvg(svg), inline, sanitizeHookPreview(inline)]) {
    assert.ok(markup.includes(title));
    assert.doesNotMatch(markup, /<script|\u0000|\uD800/u);
  }
});

test("graph data: hostile IDs, keys and names stay data", async () => {
  const hostile = [
    "__proto__",
    "constructor",
    "toString",
    "hasOwnProperty",
    '"><script>alert(1)</script>',
  ];
  const data = JSON.parse(
    JSON.stringify({
      version: 1,
      nodes: [
        ...hostile.map((id, i) => ({
          id,
          label: id,
          parent: i === 4 ? "__proto__" : undefined,
          hook: i < 4 ? id : undefined,
          classes: i < 4 ? [id] : undefined,
        })),
      ],
      edges: hostile.slice(1).map((id, i) => ({ from: hostile[i], to: id, hook: undefined })),
    }),
  );
  const result = await renderGraph(data, { theme: "plain" });
  assert.equal(result.model.nodes.size, hostile.length);
  assert.deepEqual({}.polluted, undefined);
  assert.equal(
    Object.getPrototypeOf(result.model.nodes.get("__proto__")).constructor.name,
    "GraphNode",
  );
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.doesNotMatch(svg, /<script|\sonload="/);
  // Keys that JSON.parse creates are reported and never applied.
  const polluted = JSON.parse(
    '{"version":1,"__proto__":{"nodes":[{"id":"x"}]},"constructor":{"prototype":{"polluted":1}},"nodes":[{"id":"a","__proto__":{"label":"p"},"colors":{"__proto__":{"fill":"red"}}}]}',
  );
  const clean = await renderGraph(polluted, { theme: "plain" });
  assert.equal(clean.model.nodes.size, 1);
  assert.equal(clean.model.nodes.get("a").label, "a");
  assert.deepEqual(clean.model.nodes.get("a").colors, {});
  assert.equal(clean.diagnostics.length, 4);
  assert.equal({}.polluted, undefined);
  assert.equal({}.fill, undefined);
  // Unknown values are never walked, so a cyclic one is harmless.
  const cyclic = { version: 1, nodes: [{ id: "a" }], extra: {} };
  cyclic.extra.self = cyclic;
  assert.equal((await renderGraph(cyclic)).diagnostics.length, 1);
});

test("graph data: colours that are not colours are refused before they reach SVG", async () => {
  for (const colour of [
    'red"onload="alert(1)',
    "url(javascript:alert(1))",
    "#12",
    "rgb(0,0,0)",
    "red;line:blue",
    `#${"a".repeat(10_000)}`,
    "red-ish",
    "red/blue",
    "none",
    "application",
    "abc",
    "#abcd",
    "linear-gradient(red, blue)",
    "red\u0000",
    "",
    3,
  ]) {
    for (const data of [
      { version: 1, nodes: [{ id: "a", colors: { fill: colour } }] },
      { version: 1, nodes: [{ id: "a", colors: { stroke: colour } }] },
      { version: 1, nodes: [{ id: "a", colors: { text: colour } }] },
      {
        version: 1,
        nodes: [{ id: "a" }, { id: "b" }],
        edges: [{ from: "a", to: "b", colors: { stroke: colour } }],
      },
    ]) {
      await assert.rejects(renderGraph(data), (error) => {
        assert.ok(error instanceof GraphDataError, String(error));
        assert.match(error.path, /^(nodes\[0\]|edges\[0\])\.colors\.(fill|stroke|text)$/);
        return true;
      });
    }
  }
  const result = await renderGraph({
    version: 1,
    nodes: [{ id: "a", colors: { fill: "Red", stroke: "#0F0", text: "#112233cc" } }],
  });
  // null is "not given", not a colour.
  await renderGraph({ version: 1, nodes: [{ id: "a", colors: { fill: null, stroke: null } }] });
  const svg = await result.toSvg({ embedFont: false });
  assert.match(svg, /#ff0000/);
  assert.doesNotMatch(svg, /onload|javascript/);
});

test("graph data: noncharacters cannot reach the PNG renderer", async () => {
  const result = await renderGraph(
    {
      version: 1,
      title: "\uFFFE",
      nodes: [{ id: "a", label: "\uFFFF\uFFFEx", tooltip: "\uFFFF" }],
    },
    { theme: "plain" },
  );
  assert.ok((await result.toPng()).length > 100);
  for (const link of ["https://example.org/\uFFFF", "mailto:a@example.org\uFFFE"])
    await assert.rejects(
      renderGraph({ version: 1, nodes: [{ id: "a", link }] }),
      (error) => error instanceof GraphDataError && error.path === "nodes[0].link",
    );
});

test("graph data: only http(s) and mailto links are accepted, and they are escaped", async () => {
  for (const link of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:x",
    "file:///etc/passwd",
    "//example.org",
    "https://example.org/a b",
    "https://example.org/\n",
    " https://example.org",
    "https:",
    "",
    7,
  ]) {
    await assert.rejects(
      renderGraph({ version: 1, nodes: [{ id: "a", link }] }),
      (error) => error instanceof GraphDataError && error.path === "nodes[0].link",
      String(link),
    );
  }
  const result = await renderGraph({
    version: 1,
    nodes: [{ id: "a", link: 'https://example.org/"><script>alert(1)</script>' }],
  });
  const svg = await result.toSvg({ interactive: true, embedFont: false });
  assert.doesNotMatch(svg, /<script/);
  assert.match(svg, /href="https:\/\/example\.org\/&quot;&gt;&lt;script&gt;/);
});

test("graph data: labels are never parsed as PlantUML, and texts and sizes are bounded", async () => {
  const result = await renderGraph({
    version: 1,
    title: "@enduml",
    nodes: [
      {
        id: "a",
        label: "@enduml\nnode Injected\nA --> Injected : x\n!include /etc/passwd\n!define X 1",
      },
    ],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.model.nodes.size, 1);
  assert.equal(result.model.edges.length, 0);
  // Sizes: a huge array is refused before it is read, texts and the total are capped.
  await assert.rejects(
    renderGraph({ version: 1, nodes: new Array(2 ** 32 - 1) }),
    (error) => error instanceof LimitError,
  );
  await assert.rejects(
    renderGraph({ version: 1, nodes: [{ id: "a" }], edges: new Array(2 ** 32 - 1) }),
    (error) => error instanceof LimitError,
  );
  await assert.rejects(
    renderGraph({ version: 1, nodes: [{ id: "a", tooltip: "x".repeat(10_001) }] }),
    (error) => error instanceof LimitError && /nodes\[0\]\.tooltip/.test(error.message),
  );
  const many = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, label: "x".repeat(9_999) }));
  await assert.rejects(
    renderGraph({ version: 1, nodes: many }, { limits: { maxInputBytes: 1_000_000 } }),
    (error) => error instanceof LimitError && /exceeds 1000000 characters/.test(error.message),
  );
  // Nesting is bounded, so a chain cannot overflow the stack in validation or layout.
  const chain = Array.from({ length: 4_000 }, (_, i) => ({
    id: `n${i}`,
    parent: i ? `n${i - 1}` : null,
  }));
  await assert.rejects(
    renderGraph({ version: 1, nodes: chain }),
    (error) => error instanceof LimitError && !(error instanceof RangeError),
  );
});

test("layout snapshots: anything invalid leads to a new layout with one short diagnostic", async () => {
  const source = `@startuml
component constructor
package P {
  component __proto__
  component b
}
constructor --> __proto__ : calls
b --> b
@enduml`;
  const options = { kind: "component" };
  const fresh = await render(source, options);
  const stored = JSON.stringify(fresh.layout);
  const kept = await render(source, { ...options, previousLayout: JSON.parse(stored) });
  assert.deepEqual(kept.diagnostics, []);
  assert.deepEqual(kept.excalidraw, fresh.excalidraw, "prototype names are ordinary IDs");

  /** @type {[string, (layout: any) => any][]} */
  const cases = [
    ["text", () => "layout"],
    ["a list", () => [fresh.layout]],
    ["true", () => true],
    ["nothing", () => ({})],
    ["inherited fields", (l) => Object.create(l)],
    ["a long version", (l) => ({ ...l, version: "9".repeat(1e6) })],
    ["no tables", (l) => ({ ...l, nodes: null })],
    ["a list of nodes", (l) => ({ ...l, nodes: Object.values(l.nodes) })],
    ["text as origin", (l) => ({ ...l, origin: { x: "0", y: 0 } })],
    ["infinite origin", (l) => ({ ...l, origin: { x: Infinity, y: 0 } })],
    ["NaN", (l) => ((l.nodes.b.x = NaN), l)],
    ["a huge number", (l) => ((l.nodes.b.y = 1e300), l)],
    ["a negative size", (l) => ((l.nodes.b.width = -1), l)],
    ["an object as number", (l) => ((l.nodes.b.x = { valueOf: () => 1 }), l)],
    ["a node without content", (l) => ((l.nodes.constructor = null), l)],
    ["a parent that is no ID", (l) => ((l.nodes.b.parent = {}), l)],
    ["a group in itself", (l) => ((l.groups.P.parent = "P"), l)],
    ["no route", (l) => ((l.edges["b->b#1"].points = []), l)],
    ["an endless route", (l) => ((l.edges["b->b#1"].points = Array(1e6).fill([0, 0])), l)],
    ["a route with holes", (l) => ((l.edges["b->b#1"].points = Array(5)), l)],
    ["points in space", (l) => ((l.edges["b->b#1"].points[0] = [0, 0, 0]), l)],
    ["a list as label", (l) => ((l.edges["constructor->__proto__#1"].label = [0, 0]), l)],
    ["a label nowhere", (l) => ((l.edges["constructor->__proto__#1"].label.x = null), l)],
    [
      "a label with less than no size",
      (l) => ((l.edges["constructor->__proto__#1"].label.height = -9), l),
    ],
    [
      "a marked route without points",
      (l) => ((l.edges["b->b#1"] = { from: "b", to: "b", direct: true }), l),
    ],
    ["an endless title", (l) => ((l.groups.P.titleWidth = Infinity), l)],
  ];
  for (const [name, change] of cases) {
    const previousLayout = change(JSON.parse(stored));
    const result = await render(source, { ...options, previousLayout });
    assert.equal(result.diagnostics.length, 1, name);
    assert.match(result.diagnostics[0].message, /^previousLayout was not used: /, name);
    assert.ok(result.diagnostics[0].message.length < 200, name);
    assert.deepEqual(result.excalidraw, fresh.excalidraw, name);
    assert.deepEqual(result.layout, fresh.layout, name);
  }

  // A mark counts only for the line that it describes.
  const positions = { b: { x: 400, y: 300 } };
  const plain = await render(source, { ...options, positions, previousLayout: JSON.parse(stored) });
  for (const mark of [true, "true", {}]) {
    const previousLayout = JSON.parse(stored);
    previousLayout.edges["constructor->__proto__#1"].direct = mark;
    const result = await render(source, { ...options, positions, previousLayout });
    assert.deepEqual(result.layout, plain.layout);
  }
  // A loop from the middle of its node to the middle would be invisible.
  const hiding = JSON.parse(stored);
  const { x, y, width, height } = hiding.nodes.b;
  const middle = [x + width / 2, y + height / 2];
  Object.assign(hiding.edges["b->b#1"], { points: [middle, middle], direct: true });
  const shown = { b: { x: x + hiding.origin.x, y: y + hiding.origin.y } };
  const { layout } = await render(source, { ...options, positions: shown, previousLayout: hiding });
  assert.ok(layout.edges["b->b#1"].points.length > 2);
  assert.equal(Object.prototype.x, undefined);
});

test("layout snapshots: loops with any route get one that can be drawn", async () => {
  const source = "@startuml\nclass A\nclass B\nA --> B\nA --> A : again\nA --> A\n@enduml";
  const { layout } = await render(source);
  const { width } = layout.nodes.A;
  const routes = [
    [],
    [[0, 0]],
    [
      [0, 0],
      [0, 0],
    ],
    [
      [0, 0],
      [1e6, -1e6],
    ],
    Array.from({ length: 200 }, (_, i) => [i % 2, i % 3]),
    layout.edges["A->A#1"].points.map(([x]) => [x, 0]),
    layout.edges["A->A#1"].points.map(([x, y], i) => (i % 3 ? [x - 1e6, y] : [x, y])),
    // Inside the node, and through it to the other side.
    layout.edges["A->A#1"].points.map(([x, y], i) => (i % 3 ? [x + width / 2, y] : [x, y])),
    layout.edges["A->A#1"].points.map(([x, y], i) => (i % 3 ? [x + width + 40, y] : [x, y])),
  ];
  for (const points of routes) {
    const previousLayout = structuredClone(layout);
    for (const id of ["A->A#1", "A->A#2"]) previousLayout.edges[id].points = points;
    const result = await render(source, { previousLayout });
    for (const id of ["A->A#1", "A->A#2"]) {
      const [xs, ys] = [0, 1].map((k) => result.layout.edges[id].points.map((p) => p[k]));
      for (const v of [xs, ys]) assert.ok(Math.max(...v) - Math.min(...v) >= 1, `${points}`);
      // Every part of the loop lies beside the node.
      const { x, y, width: w, height: h } = result.layout.nodes.A;
      for (let i = 1; i < xs.length; i++) {
        const [left, right] = [Math.min(xs[i - 1], xs[i]), Math.max(xs[i - 1], xs[i])];
        const [top, bottom] = [Math.min(ys[i - 1], ys[i]), Math.max(ys[i - 1], ys[i])];
        const isBeside = right <= x + 1 || left >= x + w - 1 || bottom <= y + 1 || top >= y + h - 1;
        assert.ok(isBeside, `${points}`);
      }
    }
    assert.doesNotMatch(await result.toSvg({ embedFont: false }), /NaN|Infinity/);
  }
});

test("layout snapshots: unknown entries cost nothing, and the snapshot is only read", async () => {
  const source = "@startuml\nclass A\nclass B\nA --> B : uses\n@enduml";
  const fresh = await render(source);
  const layout = structuredClone(fresh.layout);
  for (let i = 0; i < 1e5; i++) layout.nodes[`unknown${i}`] = { x: NaN, y: "<script>" };
  layout.edges["A->B#2"] = null;
  const freeze = (/** @type {any} */ value) => {
    if (value && typeof value === "object") Object.values(Object.freeze(value)).forEach(freeze);
    return value;
  };
  const result = await render(source, { previousLayout: freeze(layout) });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.excalidraw, fresh.excalidraw);
  assert.deepEqual(result.layout, fresh.layout, "unknown entries are not passed on");
});

test("layout snapshots: misleading geometry stays within the work limit", async () => {
  const count = 300;
  const nodes = Array.from({ length: count }, (_, i) => `component "Service ${i}" as s${i}`);
  const edges = Array.from({ length: count - 1 }, (_, i) => `s${i >> 1} --> s${i + 1}`);
  const source = ["@startuml", ...nodes, ...edges, "@enduml"].join("\n");
  const options = { kind: "component" };
  const { layout } = await render(source, options);
  /** @type {[string, (layout: any) => void][]} */
  const cases = [
    ["all in one place", (l) => Object.values(l.nodes).forEach((n) => (n.x = n.y = 0))],
    ["no sizes", (l) => Object.values(l.nodes).forEach((n) => (n.width = n.height = 0))],
    ["far apart", (l) => Object.values(l.nodes).forEach((n, i) => (n.x = (i % 2) * 1e6))],
    [
      "routes elsewhere",
      (l) =>
        Object.values(l.edges).forEach(
          (e) =>
            (e.points = [
              [0, 0],
              [1, 1],
            ]),
        ),
    ],
    [
      "long routes",
      (l) =>
        Object.values(l.edges).forEach((e) => {
          const wild = Array.from({ length: 498 }, (_, i) => [(i % 7) * 3000, (i % 11) * 900]);
          e.points = [e.points[0], ...wild, e.points.at(-1)];
        }),
    ],
  ];
  for (const [name, change] of cases) {
    const previousLayout = structuredClone(layout);
    change(previousLayout);
    const started = Date.now();
    const result = await render(source, { ...options, previousLayout });
    assert.ok(Date.now() - started < 20_000, name);
    const boxes = Object.values(result.layout.nodes);
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        assert.ok(w < 1 || h < 1, `${name}: nodes overlap`);
      }
    }
  }
});

test("rows: IDs that look like the parts of a block stay elements", async () => {
  const ids = [
    "row-block",
    "row-block:0",
    "row-block:0:stub:true row-block",
    "row-block:0:1",
    "row-block-1:0",
    "row-block-1:0:stub:true s1",
    "__proto__",
    "constructor",
    "toString",
    "s1",
    "s2",
    "s1@dock",
  ];
  for (const direction of ["TB", "LR"]) {
    const data = {
      version: 1,
      direction,
      nodes: [
        { id: "hub", label: "Hub" },
        { id: "group", label: "Group" },
        ...ids.map((id) => ({ id, parent: "group", label: "Service" })),
        ...ids.map((id) => ({ id: `${id} 2`, parent: "group", label: "Service" })),
      ],
      edges: ids.flatMap((id) => [
        { from: "hub", to: id },
        { from: id, to: `${id} 2` },
      ]),
    };
    const { layout } = await renderGraph(data);
    assert.equal(Object.keys(layout.nodes).length, 1 + 2 * ids.length);
    assert.equal(Object.keys(layout.edges).length, 2 * ids.length);
    assert.deepEqual(problemsOf(layout), []);
    const [a, b] = [0, 1].map((k) => new Set(ids.map((id) => layout.nodes[id][["x", "y"][k]])));
    assert.ok(a.size > 1 && b.size > 1, "the elements stand in rows");
  }
  assert.equal(/** @type {any} */ ({}).x, undefined);

  const line = "__proto__; constructor; toString; hasOwnProperty";
  const dot = `@startdot\ndigraph { hub -> __proto__ { rank=same; ${line} } }\n@enddot`;
  assert.equal(Object.keys((await render(dot)).layout.nodes).length, 5);
  assert.equal(/** @type {any} */ ({}).sameRank, undefined);
});

test("rows: large, deep and dense diagrams are laid out in bounded time", async () => {
  const list = (count, line) => Array.from({ length: count }, (_, i) => line(i)).flat();
  const group = (lines, i = 0) => [`package "Group" as g${i} {`, ...lines, "}"];
  const nested = (depth) =>
    depth
      ? group([...nested(depth - 1), ...list(10, (i) => `component n${depth}x${i}`)], depth)
      : [];
  const cases = {
    "no connections": group(list(3000, (i) => `component s${i}`)),
    "one hub": [
      ...group(list(2000, (i) => `component s${i}`)),
      ...list(2000, (i) => `h --> s${i}`),
    ],
    "many hubs": [
      ...group(list(150, (h) => list(10, (i) => `component h${h}x${i}`))),
      ...list(150, (h) => list(9, (i) => `h${h}x0 --> h${h}x${i + 1}`)),
    ],
    "a chain": [
      ...group(list(1000, (i) => `component s${i}`)),
      ...list(999, (i) => `s${i} --> s${i + 1}`),
    ],
    "nested groups": nested(40),
    "everything connected": [
      ...group(list(80, (i) => `component s${i}`)),
      ...list(1200, (i) => `s${(i * 7) % 80} --> s${(i * 13 + 1) % 80}`),
    ],
    "huge names": group(list(40, (i) => `component "${"W".repeat(i % 2 ? 1 : 3000)}" as s${i}`)),
  };
  for (const [name, lines] of Object.entries(cases)) {
    const source = ["@startuml", ...lines, "@enduml"].join("\n");
    const started = Date.now();
    const { layout } = await render(source, { kind: "component", layoutCache: false });
    assert.ok(Date.now() - started < 20_000, name);
    for (const n of Object.values(layout.nodes)) assert.ok(Number.isFinite(n.x + n.y), name);
  }
});

const HOSTILE_GROUPS = `@startuml
component constructor
package __proto__ {
  component toString
  package "<b>x</b>" as hasOwnProperty {
    component b
  }
  toString --> b
}
constructor --> toString : calls
constructor --> b : calls
@enduml`;

test("collapsed groups: the list is data, whatever it names", async () => {
  const options = { kind: "component", strict: true };
  const fresh = await render(HOSTILE_GROUPS, options);
  const closed = await render(HOSTILE_GROUPS, {
    ...options,
    previousLayout: fresh.layout,
    collapsed: ["__proto__"],
  });
  assert.deepEqual(closed.diagnostics, []);
  assert.deepEqual(Object.keys(closed.layout.nodes).sort(), ["__proto__", "constructor"]);
  assert.deepEqual(Object.keys(closed.layout.collapsed), ["__proto__"]);
  const previousLayout = JSON.parse(JSON.stringify(closed.layout));
  const inner = await render(HOSTILE_GROUPS, {
    ...options,
    previousLayout,
    collapsed: ["hasOwnProperty"],
  });
  assert.deepEqual(inner.diagnostics, []);
  assert.deepEqual(Object.keys(inner.layout.collapsed), ["hasOwnProperty"]);

  let calls = 0;
  const trap = { toString: () => (calls++, "__proto__") };
  /** @type {[string, any, RegExp][]} */
  const ignored = [
    ["text", "__proto__", /^collapsed was not used: it is not an array of IDs$/],
    ["an object", { length: 1, 0: "__proto__" }, /it is not an array of IDs$/],
    ["a set", new Set(["__proto__"]), /it is not an array of IDs$/],
    ["a number", [1], /every ID must be a string$/],
    ["an object as ID", [trap], /every ID must be a string$/],
    ["holes", Array(3), /every ID must be a string$/],
    ["a huge list", Array(1e7), /it has more than \d+ IDs$/],
    ["a node", ["constructor"], /names no group of this diagram: "constructor"$/],
    ["an inherited name", ["valueOf"], /names no group of this diagram: "valueOf"$/],
    ["a long ID", ["\u0000<".repeat(1e6)], /names no group of this diagram: /],
    ["many IDs", Array.from({ length: 1000 }, (_, i) => `x${i}`), / and 997 more$/],
  ];
  for (const [name, collapsed, message] of ignored) {
    const result = await render(HOSTILE_GROUPS, { ...options, collapsed });
    assert.equal(result.diagnostics.length, 1, name);
    assert.match(result.diagnostics[0].message, message, name);
    assert.ok(result.diagnostics[0].message.length < 500, name);
    assert.deepEqual(result.excalidraw, fresh.excalidraw, name);
  }
  assert.equal(calls, 0);
  assert.equal({}.collapsed, undefined);
});

test("collapsed groups: a snapshot with invalid content is not used", async () => {
  const options = { kind: "component" };
  const fresh = await render(HOSTILE_GROUPS, options);
  const { layout } = await render(HOSTILE_GROUPS, {
    ...options,
    previousLayout: fresh.layout,
    collapsed: ["__proto__"],
  });
  const stored = JSON.stringify(layout);
  const entryOf = (l) => Object.getOwnPropertyDescriptor(l.collapsed, "__proto__").value;
  const edge = Object.keys(entryOf(JSON.parse(stored)).edges)[0];
  const back = await render(HOSTILE_GROUPS, { ...options, previousLayout: JSON.parse(stored) });
  assert.deepEqual(back.diagnostics, []);
  assert.deepEqual(back.excalidraw, fresh.excalidraw, "prototype names are ordinary IDs");

  /** @type {[string, (entry: any, layout: any) => void][]} */
  const cases = [
    ["a list of groups", (_, l) => (l.collapsed = [])],
    ["text", (_, l) => (l.collapsed = "x")],
    ["no place", (e) => (e.at = null)],
    ["infinite place", (e) => (e.at.x = Infinity)],
    ["a huge number", (e) => (e.x = 1e300)],
    ["a negative size", (e) => (e.width = -1)],
    ["no nodes", (e) => (e.nodes = null)],
    ["a list of nodes", (e) => (e.nodes = [])],
    ["an object as number", (e) => (e.nodes.b.x = { valueOf: () => 1 })],
    ["a node without content", (e) => (e.nodes.toString = null)],
    ["a parent that is no ID", (e) => (e.nodes.b.parent = {})],
    ["a group in itself", (e) => (e.groups.hasOwnProperty.parent = "hasOwnProperty")],
    ["an endless title", (e) => (e.groups.hasOwnProperty.titleWidth = NaN)],
    ["no route", (e) => (e.edges[edge].points = [])],
    ["an endless route", (e) => (e.edges[edge].points = Array(1e6).fill([0, 0]))],
    ["points in space", (e) => (e.edges[edge].points[0] = [0, 0, 0])],
  ];
  for (const [name, change] of cases) {
    const previousLayout = JSON.parse(stored);
    change(entryOf(previousLayout), previousLayout);
    const result = await render(HOSTILE_GROUPS, { ...options, previousLayout });
    assert.equal(result.diagnostics.length, 1, name);
    assert.match(result.diagnostics[0].message, /^previousLayout was not used: /, name);
    assert.ok(result.diagnostics[0].message.length < 200, name);
    assert.deepEqual(result.excalidraw, fresh.excalidraw, name);
  }
  assert.equal(Object.prototype.x, undefined);
});

test("collapsed groups: unknown content of a snapshot costs nothing", async () => {
  const options = { kind: "component", collapsed: ["__proto__"] };
  const { layout: previousLayout } = await render(HOSTILE_GROUPS, { kind: "component" });
  const first = await render(HOSTILE_GROUPS, { ...options, previousLayout });
  const layout = JSON.parse(JSON.stringify(first.layout));
  const entry = Object.getOwnPropertyDescriptor(layout.collapsed, "__proto__").value;
  for (let i = 0; i < 1e5; i++) {
    layout.collapsed[`unknown${i}`] = { nodes: "<script>" };
    entry.nodes[`unknown${i}`] = { x: NaN };
    entry.edges[`unknown${i}`] = null;
  }
  const freeze = (/** @type {any} */ value) => {
    if (value && typeof value === "object") Object.values(Object.freeze(value)).forEach(freeze);
    return value;
  };
  const result = await render(HOSTILE_GROUPS, { ...options, previousLayout: freeze(layout) });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.excalidraw, first.excalidraw);
  assert.deepEqual(result.layout, first.layout, "unknown entries are not passed on");
});

test("positions: only usable numbers of known elements count, and nothing is changed", async () => {
  const source = `@startuml
component constructor
component __proto__
component toString
component b
constructor --> __proto__
__proto__ --> b
@enduml`;
  const options = { kind: "component" };
  const plain = await render(source, options);
  /** @type {[string, any, number][]} */
  const cases = [
    ["text", "positions", 1],
    ["a list", [{ x: 1, y: 1 }], 1],
    ["true", true, 1],
    ["nothing", {}, 0],
    ["inherited entries", Object.create({ b: { x: 1, y: 1 } }), 0],
    ["an inherited position", { b: Object.create({ x: 1, y: 1 }) }, 1],
    ["text as number", { b: { x: "1", y: 1 } }, 1],
    ["NaN", { b: { x: NaN, y: 1 } }, 1],
    ["infinity", { b: { x: 1, y: -Infinity } }, 1],
    ["a huge number", { b: { x: 1e300, y: 1 } }, 1],
    ["an object as number", { b: { x: { valueOf: () => 1 }, y: 1 } }, 1],
    ["a list as position", { b: [1, 1] }, 1],
    ["unknown names", { "<script>": { x: 1, y: 1 }, hasOwnProperty: { x: 1, y: 1 } }, 1],
    [
      "very many unknown names",
      Object.fromEntries(Array.from({ length: 1e5 }, (_, i) => [`${i}`.repeat(99), 1])),
      1,
    ],
  ];
  for (const [name, positions, reports] of cases) {
    const result = await render(source, { ...options, positions });
    assert.equal(result.diagnostics.length, reports, name);
    for (const { message } of result.diagnostics) {
      assert.match(message, /^positions/, name);
      assert.ok(message.length < 400, name);
    }
    assert.deepEqual(result.excalidraw, plain.excalidraw, name);
  }

  // Prototype names are ordinary IDs, and the option is only read.
  const positions = JSON.parse('{"__proto__":{"x":500,"y":5},"constructor":{"x":-9,"y":900}}');
  for (const value of Object.values(positions)) Object.freeze(value);
  const result = await render(source, { ...options, positions: Object.freeze(positions) });
  assert.deepEqual(result.diagnostics, []);
  const { nodes, origin } = result.layout;
  const placed = Object.getOwnPropertyDescriptor(nodes, "__proto__").value;
  assert.deepEqual([placed.x + origin.x, placed.y + origin.y], [500, 5]);
  assert.equal(Object.prototype.x, undefined);
});

test("positions: extreme values stay within the work limit and in range", async () => {
  const count = 300;
  const nodes = Array.from({ length: count }, (_, i) => `component "Service ${i}" as s${i}`);
  const edges = Array.from({ length: count - 1 }, (_, i) => `s${i >> 1} --> s${i + 1}`);
  const source = ["@startuml", ...nodes, ...edges, "@enduml"].join("\n");
  /** @type {[string, (i: number) => { x: number, y: number }][]} */
  const cases = [
    ["all in one place", () => ({ x: 0, y: 0 })],
    ["in the corners", (i) => ({ x: i % 2 ? 1e5 : -1e5, y: i % 3 ? 1e5 : -1e5 })],
    ["every second one", (i) => (i % 2 ? null : { x: i * 3, y: i * 2 })],
  ];
  for (const [name, at] of cases) {
    const positions = Object.fromEntries(nodes.map((_, i) => [`s${i}`, at(i)]));
    const started = Date.now();
    const first = await render(source, { kind: "component", positions });
    const again = await render(source, {
      kind: "component",
      positions,
      previousLayout: first.layout,
    });
    // The work limit ends this after some seconds. Slow machines in CI need several times that.
    assert.ok(Date.now() - started < 90_000, name);
    for (const { layout, diagnostics } of [first, again]) {
      // The heap of the first render may cost too much to keep. The positions count all the same.
      const about = diagnostics.filter(({ message }) => message.startsWith("positions"));
      // In a pile there is not always room to make way, which is said and no error.
      const lost = about.filter(({ message }) => !/^positions: .* covers "/.test(message));
      assert.deepEqual(lost, [], name);
      assert.ok(about.length <= 1, name);
      for (const [id, p] of Object.entries(positions)) {
        const n = layout.nodes[id];
        if (p) assert.ok(Math.abs(n.x + layout.origin.x - p.x) < 0.01, `${name} ${id}`);
      }
    }
  }
});

test("positions in an imported scene are data", async () => {
  const { excalidraw } = await render("@startuml\ncomponent a\n@enduml");
  const [template] = excalidraw.elements;
  const place = (excaliplantPosition) => ({
    ...template,
    customData: { excaliplantElement: { kind: "node", id: "a" }, excaliplantPosition },
  });
  const doc = {
    ...excalidraw,
    elements: [
      place({ x: 1, y: 2, parent: '"><script>', fixed: "yes" }),
      place({ x: '1" onload="alert(1)', y: 2 }),
      place({ x: 1, y: 2, parent: "\u0000" }),
      place({ x: Infinity, y: 2, fixed: true }),
      place([1, 2]),
      place(null),
      place({ x: 1, y: 2, hidden: { corner: { x: "0", y: 0 }, positions: { a: { x: 1, y: 2 } } } }),
      place({
        x: 1,
        y: 2,
        hidden: {
          corner: { x: 3, y: 4 },
          positions: JSON.parse(
            '{"__proto__":{"x":5,"y":6},"\\"><script>":{"x":7,"y":8},"\\u0000":{"x":1,"y":1},"bad":{"x":"1","y":1},"none":null}',
          ),
        },
      }),
      place({ x: 1, y: 2, hidden: { corner: { x: 3, y: 4 }, positions: "abc" } }),
    ],
  };
  const svg = excalidrawToSvg(doc, { interactive: true, embedFont: false });
  assert.deepEqual(svg.match(/data-excaliplant-key="a"[^>]*/g), [
    'data-excaliplant-key="a" data-excaliplant-position="1 2" data-excaliplant-parent="&quot;&gt;&lt;script&gt;"',
    'data-excaliplant-key="a"',
    'data-excaliplant-key="a" data-excaliplant-position="1 2"',
    'data-excaliplant-key="a"',
    'data-excaliplant-key="a"',
    'data-excaliplant-key="a"',
    'data-excaliplant-key="a" data-excaliplant-position="1 2"',
    'data-excaliplant-key="a" data-excaliplant-position="1 2" data-excaliplant-hidden-positions="[[3,4],[[&quot;__proto__&quot;,5,6],[&quot;\\&quot;&gt;&lt;script&gt;&quot;,7,8]]]"',
    'data-excaliplant-key="a" data-excaliplant-position="1 2"',
  ]);
});

test("what a collapsed group hides in an imported scene is data", async () => {
  const { readContent } = await import("../src/draw/content.mjs");
  const { findPath } = await import("../src/browser/path.mjs");
  const { excalidraw } = await render("@startuml\ncomponent a\n@enduml");
  const [template] = excalidraw.elements;
  const values = [
    null,
    "nodes",
    [["a"]],
    { nodes: "abc", edges: { length: 1 }, own: "yes" },
    {
      nodes: [null, 1, "a", [], [1], [{}], ["a", {}], ["a", null, null, null, "b"]],
      edges: [["a"], ["a", "b", 1], ["e", "a", "b"], ["e", "a", "b", "0"], ["e", "a", "b", 0.5]],
    },
    {
      nodes: [
        ["__proto__", `' onload="x()"><script>&quot;`, "error", "\u0000\uFFFE\uD800"],
        ["b", null, "url(//x)"],
      ],
      edges: [["constructor", "__proto__", "toString", 3]],
      own: true,
      __proto__: null,
    },
  ];
  const doc = {
    ...excalidraw,
    elements: values.map((excaliplantContent) => ({
      ...template,
      customData: { excaliplantElement: { kind: "group", id: "a" }, excaliplantContent },
    })),
  };
  const svg = excalidrawToSvg(doc, { interactive: true, embedFont: false });
  const found = [...svg.matchAll(/data-excaliplant-content='([^']*)'/g)].map(([, text]) => text);
  assert.equal(found.length, 1);
  assert.doesNotMatch(found[0], /[<>\u0000-\u001f\uD800-\uDFFF\uFFFE]/);
  const text = found[0]
    .replaceAll("&#39;", "'")
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
  assert.deepEqual(readContent(JSON.parse(text)), {
    own: true,
    nodes: [
      {
        id: "__proto__",
        name: `' onload="x()"><script>&quot;`,
        status: { state: "error", text: "\u0000\uFFFE\uD800" },
      },
      { id: "b", name: "b", status: null },
    ],
    edges: [{ id: "constructor", from: "__proto__", to: "toString", at: 3 }],
  });
  for (const value of values.slice(0, 4)) assert.equal(readContent(value), null);
  // Long texts are left out, and so is everything after a fixed number of entries.
  const long = readContent({ nodes: [["a", "x".repeat(201), "ok", "x".repeat(201)]] });
  assert.deepEqual(long?.nodes, [{ id: "a", name: "a", status: { state: "ok" } }]);
  const many = readContent({ nodes: Array.from({ length: 100_001 }, (_, i) => [`n${i}`]) });
  assert.equal(many?.nodes.length, 100_000);
  // A group that claims to hide what is drawn, itself, or the content of others changes no path.
  const element = (excaliplantElement, excaliplantContent) => ({
    ...template,
    customData: { excaliplantElement, excaliplantContent },
  });
  const nodes = [["g"], ["a"], ["__proto__"], ["x"], ["x"]];
  const scene = {
    ...excalidraw,
    elements: [
      element(
        { kind: "group", id: "g" },
        {
          nodes,
          edges: [
            ["no", "a", "b", 0],
            ["e", "x", "gone", 0],
          ],
        },
      ),
      element({ kind: "group", id: "h" }, { nodes: [["x"]], edges: [["h", "x", "x", 0]] }),
      element({ kind: "node", id: "a" }),
      element({ kind: "node", id: "b" }),
      element({ kind: "edge", id: "a-b", from: "a", to: "b" }, { edges: [["wrong", "x", "b", 0]] }),
      element(
        { kind: "edge", id: "b-g", from: "b", to: "g" },
        { edges: [["in", "b", "__proto__", 0]] },
      ),
    ],
  };
  assert.deepEqual(findPath(scene, "a", "__proto__"), {
    nodes: ["a", "b", "__proto__"],
    edges: ["a-b", "in"],
  });
  assert.equal(findPath(scene, "a", "x"), null);
});

test("content that is nested very deep in a scene overflows no stack", async () => {
  const { findPath } = await import("../src/browser/path.mjs");
  const { diffScenes } = await import("../src/browser/scene_diff.mjs");
  const data = {
    version: 1,
    nodes: [{ id: "g", group: true }, { id: "n", parent: "g" }, { id: "a" }],
    edges: [{ from: "a", to: "n" }],
  };
  const { excalidraw } = await renderGraph(data, { collapsed: ["g"], liveStatus: true });
  const deep = () => {
    /** @type {unknown[]} */
    let value = ["n"];
    for (let i = 0; i < 100_000; i++) value = [value];
    return value;
  };
  for (const make of [
    deep,
    () => ({ nodes: deep(), edges: deep() }),
    () => ({ nodes: [["n", deep()], [deep()]], edges: [["e", "a", "n", deep()]] }),
  ]) {
    const scene = () => ({
      ...excalidraw,
      elements: excalidraw.elements.map((el) =>
        el.customData?.excaliplantContent
          ? { ...el, customData: { ...el.customData, excaliplantContent: make() } }
          : el,
      ),
    });
    const svg = excalidrawToSvg(scene(), { interactive: true, embedFont: false });
    assert.doesNotMatch(svg, /data-excaliplant-content/);
    assert.equal(findPath(scene(), "a", "n"), null);
    assert.ok(diffScenes(scene(), scene()).changed.length > 0);
  }
});

test("mcp: tool arguments cannot name files or switch on includes", async () => {
  const { createServer } = await import("../src/mcp/index.mjs");
  const server = createServer({ executor: "inline" });
  try {
    const run = async (args) =>
      JSON.parse(
        (
          await server.handleText(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "render_plantuml", arguments: args },
            }),
          )
        ).text,
      ).result;
    for (const extra of [{ path: "/etc/passwd" }, { file: "/etc/passwd" }, { includeDir: "/" }]) {
      const res = await run({ source: "@startuml\nA -> B\n@enduml", ...extra });
      assert.equal(res.isError, true);
      assert.match(res.content[0].text, /unknown property/);
    }
    const res = await run({ source: "@startuml\n!include /etc/passwd\nA -> B\n@enduml" });
    assert.ok(res.structuredContent.diagnostics.some((d) => /Cannot resolve/.test(d.message)));
    assert.doesNotMatch(res.content[0].text, /root:/);
  } finally {
    await server.close();
  }
});

test("mcp: --include-dir cannot be escaped through traversal or symlinks", async () => {
  const { createIncludeResolver } = await import("../src/mcp/include.mjs");
  const { mkdtempSync, writeFileSync, symlinkSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const base = mkdtempSync(path.join(tmpdir(), "excaliplant-inc-"));
  const root = path.join(base, "root");
  mkdirSync(root);
  writeFileSync(path.join(root, "ok.puml"), "A -> B\n");
  writeFileSync(path.join(base, "secret.puml"), "SECRET\n");
  symlinkSync(path.join(base, "secret.puml"), path.join(root, "link.puml"));
  const resolve = createIncludeResolver(root, 1024);
  const file = { from: null, kind: /** @type {const} */ ("file") };
  assert.equal(resolve("ok.puml", file), "A -> B\n");
  assert.equal(resolve("../secret.puml", file), null);
  assert.equal(resolve("link.puml", file), null);
  assert.equal(resolve(path.join(base, "secret.puml"), file), null);
  assert.equal(resolve("ok.puml", { from: null, kind: "url" }), null);
  const tiny = createIncludeResolver(root, 2);
  assert.equal(tiny("ok.puml", file), null);
});

test("project includes stay inside the canonical project root", async () => {
  const { openProject } = await import("../bin/project.mjs");
  const { mkdtempSync, writeFileSync, symlinkSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const base = mkdtempSync(path.join(tmpdir(), "excaliplant-project-"));
  const root = path.join(base, "root");
  mkdirSync(root);
  const outside = path.join(base, "outside.iuml");
  writeFileSync(outside, "class Outside");
  symlinkSync(outside, path.join(root, "link.iuml"));
  const resolve = openProject(root).createResolver();
  const file = { from: "parts/api.puml", kind: /** @type {const} */ ("file") };
  assert.equal(resolve("../../outside.iuml", file), null);
  assert.equal(resolve("../link.iuml", file), null);
  assert.equal(resolve(outside, file), null);
  assert.equal(resolve("https://example.test/file.puml", file), null);
});

test("mcp: HTTP transport refuses DNS-rebinding and cross-origin requests", async () => {
  const { createServer, serveHttp } = await import("../src/mcp/index.mjs");
  const server = createServer({ executor: "inline" });
  const http = await serveHttp(server, { port: 0 });
  try {
    assert.equal(new URL(http.url).hostname, "127.0.0.1");
    const send = (headers) =>
      fetch(http.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }).then((r) => r.status);
    assert.equal(await send({ Origin: "https://attacker.example" }), 403);
    assert.equal(await send({ Origin: "http://localhost.attacker.example" }), 403);
    assert.equal(await send({ Origin: "http://127.0.0.1.attacker.example" }), 403);
    assert.equal(await send({}), 200);
  } finally {
    await http.close();
  }
});

test("mcp: oversized and malformed messages are rejected without buffering them", async () => {
  const { LineSplitter } = await import("../src/mcp/stdio.mjs");
  const { createServer } = await import("../src/mcp/index.mjs");
  let overflows = 0;
  const lines = [];
  const splitter = new LineSplitter(
    1024,
    (l) => lines.push(l),
    () => overflows++,
  );
  const chunk = Buffer.alloc(1 << 20, "a");
  for (let i = 0; i < 64; i++) {
    splitter.push(chunk);
    assert.ok(splitter.size <= 1024);
  }
  splitter.push(Buffer.from('\n{"ok":true}\n'));
  assert.equal(overflows, 1);
  assert.deepEqual(lines, ['{"ok":true}']);
  const server = createServer({ executor: "inline" });
  try {
    for (const hostile of [
      '{"__proto__":{"x":1}}',
      "[[[[[[[[[[",
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"__proto__","arguments":null}}',
    ]) {
      const { text } = await server.handleText(hostile);
      assert.ok(JSON.parse(text).error, hostile);
    }
    assert.equal({}.x, undefined);
  } finally {
    await server.close();
  }
});

test("mcp: PNG width is clamped and the server never writes to stdout on its own", async () => {
  const { createServer } = await import("../src/mcp/index.mjs");
  const server = createServer({ executor: "inline" });
  try {
    const res = JSON.parse(
      (
        await server.handleText(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "render_plantuml",
              arguments: { source: "@startuml\nA -> B\n@enduml", format: "png" },
            },
          }),
        )
      ).text,
    ).result;
    // Default scale stays within the cap even for wide diagrams.
    assert.ok(Buffer.from(res.content[0].data, "base64").readUInt32BE(16) <= 4096);
    const tooWide = JSON.parse(
      (
        await server.handleText(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "render_plantuml",
              arguments: { source: "@startuml\nA -> B\n@enduml", format: "png", width: 16000 },
            },
          }),
        )
      ).text,
    ).result;
    assert.equal(tooWide.isError, true);
  } finally {
    await server.close();
  }
});

test("text in the numbers of an imported scene cannot leave SVG attributes", () => {
  const hostile = '"/><img src=x onerror=alert(1)><path d="';
  const shape = {
    ...{ id: "a", type: "rectangle", x: 0, y: 0, width: 50, height: 50, opacity: 100, seed: 1 },
    ...{ strokeColor: "#000000", backgroundColor: "transparent", strokeWidth: 1 },
    ...{ strokeStyle: "solid", roughness: 1 },
  };
  const points = [
    [0, 0],
    [hostile, 5],
  ];
  const cases = [
    ...["x", "y", "width", "height", "opacity", "roughness", "seed"].map((key) => ({
      [key]: hostile,
    })),
    { strokeStyle: "dashed", strokeWidth: hostile },
    { type: "ellipse", x: hostile },
    { type: "diamond", x: hostile },
    { type: "line", points },
    { type: "arrow", points, endArrowhead: "arrow", roundness: { type: 2 } },
    { type: "text", text: "a", fontSize: hostile, lineHeight: hostile },
  ];
  for (const fields of cases) {
    for (const roughness of [0, 1]) {
      const doc = { elements: [{ ...shape, roughness, ...fields }] };
      const svg = excalidrawToSvg(doc, { interactive: true, embedFont: false });
      assert.doesNotMatch(svg, /<img/, JSON.stringify(fields));
    }
  }
});

test("unusable numbers in an imported scene keep rendering bounded and finite", () => {
  const shape = {
    ...{ id: "a", type: "rectangle", x: 0, y: 0, width: 50, height: 50, opacity: 100, seed: 1 },
    ...{ strokeColor: "#000000", backgroundColor: "#ff0000", fillStyle: "hachure", strokeWidth: 1 },
    ...{ strokeStyle: "solid", roughness: 1 },
  };
  for (const width of [1e6, 1e300]) {
    const box = { ...shape, width, height: width, strokeWidth: 0.1 };
    const points = [
      [0, 0],
      [width, 0],
      [width, width],
      [0, 0],
    ];
    for (const el of [box, { ...box, type: "line", width: 1, height: 1, points }]) {
      const svg = excalidrawToSvg({ elements: [el] }, { embedFont: false });
      assert.ok(svg.length < 20_000_000, `${el.type} ${width}: ${svg.length}`);
    }
  }
  const values = ["12", "x", null, undefined, {}, [], NaN, Infinity, -Infinity, 1e300, -1e300];
  for (const value of values) {
    for (const key of ["x", "y", "strokeWidth", "opacity", "roughness", "seed"]) {
      const svg = excalidrawToSvg({ elements: [{ ...shape, [key]: value }] }, { embedFont: false });
      assert.doesNotMatch(svg, /NaN|Infinity|undefined/, `${key}: ${String(value)}`);
      assert.ok(svg.length < 200_000, `${key}: ${String(value)}`);
    }
    const line = {
      ...shape,
      type: "arrow",
      endArrowhead: "arrow",
      points: [
        [0, 0],
        [value, 5],
      ],
    };
    for (const points of [line.points, value]) {
      const svg = excalidrawToSvg({ elements: [{ ...line, points }] }, { embedFont: false });
      assert.doesNotMatch(svg, /NaN|Infinity|undefined/, `points: ${String(value)}`);
    }
  }
});

test("fontUrl cannot leave the CSS string, the style element or the url token", () => {
  const hostile = [
    '/f.woff2");}</style><script>alert(1)</script>',
    "/f.woff2</style><script>",
    'x.woff2"onload="alert(1)',
    '/f";x:"y',
    "/f'x",
    "/f\\22x",
    "x.woff2')",
    "x.woff2) format('woff2');}a{background:url(//evil.test",
    "x\\22 .woff2",
    "x .woff2",
    "x\n.woff2",
    "x .woff2",
    "//evil.test/f.woff2",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "file:///etc/passwd",
    "ftp://a.test/f.woff2",
    "",
    "a".repeat(3000),
    null,
    42,
    { toString: () => "/f.woff2" },
  ];
  for (const value of hostile) {
    assert.throws(
      () => urlFaceCss(value),
      (e) => e.name === "ExcaliplantError" && e.code === "INVALID_FONT_URL",
      String(value).slice(0, 40),
    );
    assert.throws(() => excalidrawToSvg({ elements: [] }, { fontUrl: value }), /fontUrl/);
  }
});

test("status text, badges and scene marks cannot inject markup into the SVG", async () => {
  const payload = '"><script>alert(1)</script><g onload="alert(2)';
  const result = await render(
    `@startuml\n@status alias:a error ${JSON.stringify(payload)}\n@badge alias:a ${JSON.stringify(payload.slice(0, 24))}\nrectangle A as a\n@enduml`,
    { theme: "plain", liveStatus: true },
  );
  const doc = result.toJSON();
  // A hostile document: marks and slots written by hand.
  for (const el of doc.elements) {
    if (el.customData?.excaliplantStatusSlot)
      el.customData.excaliplantStatusSlot.colors = `red" onload="alert(3)`;
    if (el.customData?.excaliplantMark)
      el.customData.excaliplantMark.state = `ok" onload="alert(4)`;
  }
  const svg = excalidrawToSvg(doc, { interactive: true, embedFont: false });
  assert.doesNotMatch(svg, /<script|onload="/);
  assert.doesNotMatch(svg, /data-excaliplant-status-slot|data-excaliplant-status="/);
  const clean = await result.toSvg({ interactive: true, embedFont: false });
  assert.doesNotMatch(clean, /<script|onload="/);
  assert.match(clean, /aria-label="Status: error\. &quot;&gt;&lt;script&gt;/);
});

test("status directives and data use null-prototype safe targets", async () => {
  for (const target of ["__proto__", "constructor", "toString"]) {
    const result = await render(
      `@startuml\n@status alias:${target} ok\n@badge alias:${target} "1"\nrectangle A as a\n@enduml`,
      { theme: "plain" },
    );
    assert.equal(result.diagnostics.length, 2, target);
  }
  const result = await renderGraph(
    { version: 1, nodes: [{ id: "__proto__", status: { state: "ok" }, badges: ["1"] }] },
    { theme: "plain", strict: true },
  );
  assert.ok(result.excalidraw.elements.some((e) => e.customData?.excaliplantMark));
  assert.equal({}.state, undefined);
});

test("path colours in a document cannot break out of the SVG tag", async () => {
  const r = await renderGraph({
    version: 1,
    nodes: [{ id: "a" }, { id: "b" }],
    edges: [{ from: "a", to: "b" }],
  });
  assert.match(
    await r.toSvg({ interactive: true, embedFont: false }),
    /^<svg [^>]*data-excaliplant-path-colors="path=#/,
  );
  for (const hostile of [
    'path=#112233"onload="alert(1),#ffffff,#000000',
    "path=#112233,#ffffff,#000000;ok=red,#ffffff,#000000",
    "path=#112233,#ffffff,#000000;".repeat(5),
    "path=url(#x),#ffffff,#000000",
    "path=#112233,#ffffff,#000000\n",
    ["path=#112233,#ffffff,#000000"],
    { toString: () => "path=#112233,#ffffff,#000000" },
    42,
    null,
  ]) {
    const doc = structuredClone(r.excalidraw);
    doc.appState.excaliplantPathColors = hostile;
    const svg = excalidrawToSvg(doc, { interactive: true, embedFont: false });
    assert.doesNotMatch(svg, /data-excaliplant-path-colors|onload/, String(hostile));
  }
});

test("findPath and the path check cope with hostile IDs and scenes", async () => {
  const { findPath } = await import("../src/browser/path.mjs");
  const { checkPath, createPathIndex, resolvePath } = await import("../src/browser/path_graph.mjs");
  const ids = ["__proto__", "constructor", "toString", 'a"b', "<b>", "x y", "hasOwnProperty"];
  const r = await renderGraph({
    version: 1,
    nodes: ids.map((id) => ({ id })),
    edges: ids.slice(1).map((to, i) => ({ from: ids[i], to })),
  });
  const found = findPath(r, ids[0], ids.at(-1));
  assert.deepEqual(found.nodes, ids);
  assert.equal(found.edges.length, ids.length - 1);
  assert.equal(Object.getPrototypeOf(found.edges), Array.prototype);
  assert.equal({}.polluted, undefined);
  // A scene from outside is only read: odd values, a deep structure and getters.
  const odd = {
    type: "excalidraw",
    elements: [
      { customData: { excaliplantElement: { kind: "node", id: "a" } } },
      { customData: { excaliplantElement: { kind: "node", id: "b" } } },
      { customData: { excaliplantElement: { kind: "edge", id: "e", from: "a", to: "b" } } },
      { customData: { excaliplantElement: { kind: "edge", id: {}, from: "a", to: "b" } } },
      { customData: { excaliplantElement: "node" } },
      { customData: null },
      null,
    ],
  };
  assert.deepEqual(findPath(odd, "a", "b"), { nodes: ["a", "b"], edges: ["e"] });
  const index = createPathIndex(odd.elements.map((el) => el?.customData?.excaliplantElement));
  const plan = resolvePath(
    index,
    checkPath(
      JSON.parse(
        '{"nodes":["a","b","__proto__"],"edges":["__proto__"],"states":{"__proto__":"ok","e":"failed"}}',
      ),
    ),
  );
  assert.deepEqual(plan.edges.get("e"), { state: "failed", forward: true });
  assert.deepEqual(plan.missing, [
    { kind: "edge", id: "__proto__" },
    { kind: "node", id: "__proto__" },
  ]);
  // Input limits.
  assert.throws(() => checkPath({ nodes: new Array(10001).fill("a") }), TypeError);
  assert.throws(() => checkPath({ edges: new Array(10001).fill("a") }), TypeError);
  assert.throws(
    () =>
      checkPath({ states: Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [i, "ok"])) }),
    TypeError,
  );
});

test(
  "enableConnect takes hostile IDs and colours as data",
  {
    skip:
      process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || process.env.SITE_SMOKE_BROWSER
        ? false
        : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it",
  },
  async (t) => {
    const esbuild = await import("esbuild");
    const { fileURLToPath } = await import("node:url");
    const { chromium } = await import("playwright-core");
    const bundle = await esbuild.build({
      entryPoints: [fileURLToPath(new URL("../src/browser/connect.mjs", import.meta.url))],
      bundle: true,
      format: "iife",
      globalName: "kit",
      write: false,
      logLevel: "silent",
    });
    const args = ["--no-sandbox"];
    const browser = process.env.SITE_SMOKE_BROWSER
      ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
      : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    t.after(() => browser.close());

    const ids = [
      "__proto__",
      "constructor",
      'a"]',
      "<img src=x onerror=window.pwned=1>",
      "toString",
    ];
    const result = await renderGraph({ version: 1, nodes: ids.map((id) => ({ id })) });
    const svg = await result.toSvg({ interactive: true, embedFont: false });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setContent(`<body>${svg}</body>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const out = await page.evaluate((ids) => {
      const svg = document.querySelector("svg");
      svg.setAttribute("data-excaliplant-path-colors", 'path=url(//x),#ffffff,"onload=');
      const events = [];
      const asked = [];
      svg.addEventListener("excaliplant:connect", (e) => events.push(e.detail));
      window.kit.enableConnect(svg, {
        canConnect: (from, to) => (asked.push(to), true),
      });
      const node = (id) =>
        [...svg.querySelectorAll("[data-excaliplant-key]")].find(
          (el) => el.getAttribute("data-excaliplant-key") === id,
        );
      const click = (id) => node(id).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      for (let i = 1; i < ids.length; i++) {
        click(ids[0]);
        click(ids[i]);
      }
      click(ids[0]);
      return {
        events,
        asked: new Set(asked).size,
        pwned: window.pwned,
        images: document.querySelectorAll("img, image").length,
        stroke: svg
          .querySelector('[data-excaliplant-connect-mark="source"] rect:last-of-type')
          .getAttribute("stroke"),
        polluted: {}.kind ?? null,
      };
    }, ids);
    assert.deepEqual(
      out.events,
      ids.slice(1).map((to) => ({ from: ids[0], to })),
    );
    assert.equal(out.asked, ids.length - 1);
    assert.equal(out.pwned, undefined);
    assert.equal(out.images, 0);
    assert.equal(out.stroke, "darkorange");
    assert.equal(out.polluted, null);
    assert.deepEqual(errors, []);
  },
);

test(
  "enableGroups takes hostile IDs, titles and names as data",
  {
    skip:
      process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || process.env.SITE_SMOKE_BROWSER
        ? false
        : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it",
  },
  async (t) => {
    const esbuild = await import("esbuild");
    const { fileURLToPath } = await import("node:url");
    const { chromium } = await import("playwright-core");
    const bundle = await esbuild.build({
      entryPoints: [fileURLToPath(new URL("../src/browser/groups.mjs", import.meta.url))],
      bundle: true,
      format: "iife",
      globalName: "kit",
      write: false,
      logLevel: "silent",
    });
    const args = ["--no-sandbox"];
    const browser = process.env.SITE_SMOKE_BROWSER
      ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
      : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    t.after(() => browser.close());

    const image = "<img src=x onerror=window.pwned=1>";
    const groups = ["__proto__", "constructor", 'a"]', image, "toString"];
    const result = await renderGraph(
      {
        version: 1,
        nodes: groups.flatMap((id, i) => [
          { id, label: `"onfocus=window.pwned=1 ${image}`, group: true },
          { id: `n${i}`, parent: id },
        ]),
      },
      { collapsible: true, collapsed: ["__proto__", image] },
    );
    assert.deepEqual(result.diagnostics, []);
    const svg = await result.toSvg({ interactive: true, embedFont: false });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setContent(`<body>${svg}</body>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const out = await page.evaluate((image) => {
      const svg = document.querySelector("svg");
      const events = [];
      svg.addEventListener("excaliplant:toggle-group", (e) => events.push(e.detail));
      const stop = window.kit.enableGroups(svg);
      const controls = [...svg.querySelectorAll("[aria-expanded]")];
      const names = new Set(controls.map((el) => el.getAttribute("aria-label")));
      for (const el of controls) el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      stop();
      window.kit.enableGroups(svg, { label: () => `${image}" onfocus="window.pwned=1` });
      const own = svg.querySelector("[aria-expanded]");
      own.focus();
      return {
        events,
        names: [...names].sort(),
        own: own.getAttribute("aria-label"),
        pwned: window.pwned,
        images: document.querySelectorAll("img, image").length,
        polluted: {}.collapsed ?? null,
      };
    }, image);
    const byId = (a, b) => (a.id < b.id ? -1 : 1);
    assert.deepEqual(
      out.events.sort(byId),
      groups.map((id) => ({ id, collapsed: id !== "__proto__" && id !== image })).sort(byId),
    );
    const title = `"onfocus=window.pwned=1 ${image}`;
    assert.deepEqual(out.names, [title, `${title} (1)`]);
    assert.equal(out.own, `${image}" onfocus="window.pwned=1`);
    assert.equal(out.pwned, undefined);
    assert.equal(out.images, 0);
    assert.equal(out.polluted, null);
    assert.deepEqual(errors, []);
  },
);

test(
  "enableDrag takes hostile IDs, places and colours as data",
  {
    skip:
      process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || process.env.SITE_SMOKE_BROWSER
        ? false
        : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it",
  },
  async (t) => {
    const esbuild = await import("esbuild");
    const { fileURLToPath } = await import("node:url");
    const { chromium } = await import("playwright-core");
    const bundle = await esbuild.build({
      entryPoints: [fileURLToPath(new URL("../src/browser/drag.mjs", import.meta.url))],
      bundle: true,
      format: "iife",
      globalName: "kit",
      write: false,
      logLevel: "silent",
    });
    const args = ["--no-sandbox"];
    const browser = process.env.SITE_SMOKE_BROWSER
      ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
      : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    t.after(() => browser.close());

    const ids = [
      "__proto__",
      "constructor",
      'a"]',
      "<img src=x onerror=window.pwned=1>",
      "toString",
    ];
    const result = await renderGraph({ version: 1, nodes: ids.map((id) => ({ id })) });
    const svg = await result.toSvg({ interactive: true, embedFont: false });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setContent(`<body>${svg}</body>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const out = await page.evaluate((ids) => {
      const svg = document.querySelector("svg");
      svg.setAttribute("data-excaliplant-path-colors", 'path=url(//x),#ffffff,"onload=');
      const events = [];
      svg.addEventListener("excaliplant:move", (e) => {
        const { id, positions } = e.detail;
        const plain = Object.getPrototypeOf(positions) === Object.prototype;
        events.push([id, Object.keys(positions), plain]);
      });
      const node = (id) =>
        [...svg.querySelectorAll("[data-excaliplant-position]")].find(
          (el) => el.getAttribute("data-excaliplant-key") === id,
        );
      // Groups in a circle.
      node("constructor").setAttribute("data-excaliplant-parent", "toString");
      node("toString").setAttribute("data-excaliplant-parent", "constructor");
      const stop = window.kit.enableDrag(svg, { hold: 60000 });
      const press = (id, key) =>
        node(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      let stroke;
      for (const id of ids) {
        press(id, "ArrowDown");
        const mark = svg.querySelector("[data-excaliplant-drag-mark] rect:last-of-type");
        stroke = mark.getAttribute("stroke");
        press(id, "Enter");
      }
      stop();
      // Positions of hidden elements that are none, and names that are only names.
      const hidden = [];
      for (const value of [
        "",
        "{",
        "null",
        "[[0,0],5]",
        '[[0,"0"],[["x",1,1]]]',
        '[[0,0],[["x",1e300,1],["y","1",1],[1,1,1],null]]',
        '[[0,0],[["__proto__",1,2],["y",3,4]]]',
      ]) {
        node("__proto__").setAttribute("data-excaliplant-hidden-positions", value);
        const end = window.kit.enableDrag(svg);
        svg.addEventListener(
          "excaliplant:move",
          (e) => hidden.push(Object.keys(e.detail.positions)),
          { once: true },
        );
        press("__proto__", "ArrowDown");
        press("__proto__", "Enter");
        end();
      }
      // Places that are none.
      for (const value of ["", "1", "NaN 2", "Infinity 0", "1 2 3", "x y", "<b> 1"]) {
        for (const id of ids) node(id).setAttribute("data-excaliplant-position", value);
        window.kit.enableDrag(svg);
        for (const id of ids) press(id, "ArrowDown");
      }
      return {
        events: events.slice(0, ids.length),
        hidden,
        stroke,
        moved: svg.querySelectorAll("[data-excaliplant-drag-mark]").length,
        pwned: window.pwned,
        images: document.querySelectorAll("img, image").length,
        polluted: {}.x ?? null,
      };
    }, ids);
    assert.deepEqual(
      out.events.map(([id]) => id),
      ids,
    );
    for (const [id, keys, plain] of out.events) assert.ok(keys.includes(id) && plain, id);
    const none = ["__proto__"];
    assert.deepEqual(out.hidden, [none, none, none, none, none, none, [...none, "y"]]);
    assert.equal(out.stroke, "darkorange");
    assert.equal(out.moved, 0);
    assert.equal(out.pwned, undefined);
    assert.equal(out.images, 0);
    assert.equal(out.polluted, null);
    assert.deepEqual(errors, []);
  },
);

test("comparing the props of the React component ends without recursion", async () => {
  const { MAX_COMPARED_VALUES, sameInput } = await import("../src/browser/same_input.mjs");
  const deep = (end) => {
    let value = end;
    for (let i = 0; i < 100_000; i++) value = [value];
    return value;
  };
  assert.ok(sameInput(deep(1), deep(1)));
  assert.ok(!sameInput(deep(1), deep(2)));
  const loop = () => {
    const value = { next: null };
    value.next = value;
    return value;
  };
  assert.ok(!sameInput(loop(), loop()), "a cycle counts as changed");
  const long = () => Array(MAX_COMPARED_VALUES + 1).fill(0);
  assert.ok(!sameInput(long(), long()), "too large counts as changed");
  const same = long();
  assert.ok(sameInput(same, same));
  const own = () => JSON.parse('{"__proto__":{"a":1}}');
  assert.ok(sameInput(own(), own()));
  assert.ok(!sameInput(own(), JSON.parse('{"__proto__":{"a":2}}')));
  assert.equal({}.a, undefined);
});

test(
  "the React component takes hostile titles, IDs and statuses as data",
  {
    skip:
      process.env.EXCALIPLANT_HOOKS_BROWSER_TEST === "1" || process.env.SITE_SMOKE_BROWSER
        ? false
        : "set EXCALIPLANT_HOOKS_BROWSER_TEST=1 (or SITE_SMOKE_BROWSER) to run it",
  },
  async (t) => {
    const esbuild = await import("esbuild");
    const { fileURLToPath } = await import("node:url");
    const { chromium } = await import("playwright-core");
    const bundle = await esbuild.build({
      stdin: {
        contents: `export { createElement } from "react";
          export { createRoot } from "react-dom/client";
          export { Excaliplant } from "./src/browser/react.mjs";`,
        resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      },
      bundle: true,
      format: "iife",
      globalName: "kit",
      define: { "process.env.NODE_ENV": '"production"' },
      write: false,
      logLevel: "silent",
    });
    const args = ["--no-sandbox"];
    const browser = process.env.SITE_SMOKE_BROWSER
      ? await chromium.launch({ executablePath: process.env.SITE_SMOKE_BROWSER, args })
      : await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ args }));
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setContent("<body></body>");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const out = await page.evaluate(async () => {
      const { createElement, createRoot, Excaliplant } = window.kit;
      const hostile = '"><img src=x onerror=window.pwned=1>';
      const ids = ["__proto__", "constructor", hostile];
      const status = JSON.stringify({ state: "ok", text: hostile });
      const statuses = JSON.parse(`{${ids.map((id) => `${JSON.stringify(id)}:${status}`)}}`);
      const root = createRoot(document.body.appendChild(document.createElement("div")));
      const failed = [];
      await new Promise((done) =>
        root.render(
          createElement(Excaliplant, {
            graph: { version: 1, title: hostile, nodes: ids.map((id) => ({ id })) },
            statuses,
            mode: "drag",
            onRender: done,
            onError: (error) => failed.push(String(error)),
          }),
        ),
      );
      const svg = document.querySelector("svg");
      return {
        failed,
        name: svg.getAttribute("aria-label") === hostile,
        shown: svg.querySelectorAll("[data-excaliplant-live-status]").length,
        images: document.querySelectorAll("img, image").length,
        pwned: window.pwned ?? null,
        polluted: {}.state ?? null,
      };
    });
    assert.deepEqual(out, {
      failed: [],
      name: true,
      shown: 3,
      images: 0,
      pwned: null,
      polluted: null,
    });
    assert.deepEqual(errors, []);
  },
);
