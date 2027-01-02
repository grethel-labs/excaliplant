import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bin = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "bin",
  "excaliplant.mjs",
);
const run = (/** @type {string[]} */ args, /** @type {string} */ input = "") =>
  spawnSync(process.execPath, [bin, ...args], { input, encoding: "utf8" });

test("renders stdin to Excalidraw JSON on stdout", () => {
  const r = run([], "A -> B : hi");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).type, "excalidraw");
});

test("writes SVG and PNG files by extension", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-"));
  const input = path.join(dir, "d.puml");
  writeFileSync(input, "@startuml\nclass A\n@enduml");
  assert.equal(run([input, "-o", path.join(dir, "d.svg")]).status, 0);
  assert.match(readFileSync(path.join(dir, "d.svg"), "utf8"), /^<svg/);
  assert.equal(
    run([input, "-o", path.join(dir, "d.png"), "--width", "300", "--theme", "dark", "--clean"])
      .status,
    0,
  );
  assert.equal(readFileSync(path.join(dir, "d.png")).readUInt32BE(16), 300);
});

test("--all writes numbered files", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-"));
  const input = path.join(dir, "multi.puml");
  writeFileSync(input, "@startuml\nA -> B\n@enduml\n@startuml\nC -> D\n@enduml");
  assert.equal(run([input, "--all", "-o", path.join(dir, "out-{n}.svg")]).status, 0);
  assert.match(readFileSync(path.join(dir, "out-2.svg"), "utf8"), /<svg/);
});

test("--aspect-ratio reflows graph layouts in single, all-block, and project rendering", (t) => {
  const source =
    "@startuml\ncomponent A\ncomponent B\ncomponent C\ncomponent D\ncomponent E\ncomponent F\n@enduml";
  /** @param {string} svg */
  const ratio = (svg) => {
    const match = /^<svg [^>]*\bviewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
    assert.ok(match, "SVG should have a viewBox");
    return Number(match[1]) / Number(match[2]);
  };
  const wide = run(["-f", "svg", "--aspect-ratio", "16:9"], source);
  const tall = run(["-f", "svg", "--aspect-ratio", "0.5625"], source);
  assert.equal(wide.status, 0, wide.stderr);
  assert.equal(tall.status, 0, tall.stderr);
  assert.ok(ratio(wide.stdout) > 1);
  assert.ok(ratio(tall.stdout) < 1);

  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-ratio-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "multi.puml");
  writeFileSync(input, `${source}\n${source}\n`);
  const all = run([input, "--all", "--aspect-ratio", "16:9", "-o", path.join(dir, "all-{n}.svg")]);
  assert.equal(all.status, 0, all.stderr);
  for (const n of [1, 2])
    assert.equal(ratio(readFileSync(path.join(dir, `all-${n}.svg`), "utf8")), ratio(wide.stdout));

  const project = run([
    "--project",
    dir,
    "--all",
    "--aspect-ratio",
    "9:16",
    "-o",
    path.join(dir, "project-{n}.svg"),
  ]);
  assert.equal(project.status, 0, project.stderr);
  for (const n of [1, 2])
    assert.equal(
      ratio(readFileSync(path.join(dir, `project-${n}.svg`), "utf8")),
      ratio(tall.stdout),
    );
});

test("--aspect-ratio rejects malformed or unrepresentable ratios", () => {
  for (const value of [
    "",
    "wide",
    "16:9:1",
    ":9",
    "16:0",
    "-1",
    "Infinity",
    "0x10",
    "1e309",
    "1e-400",
    "1e300:1e-300",
    "1e-300:1e300",
  ]) {
    const result = run(["--aspect-ratio", value]);
    assert.equal(result.status, 1, value);
    assert.match(
      result.stderr,
      /--aspect-ratio requires a positive finite width-to-height ratio/,
      value,
    );
  }
  const missing = run(["--aspect-ratio"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing value for --aspect-ratio/);
});

test("--no-rows leaves long lines alone in single, all-block, and project rendering", (t) => {
  const parts = Array.from({ length: 12 }, (_, i) => `component "Service ${i + 1}" as s${i + 1}`);
  const source = `@startuml\npackage "Group" as g {\n${parts.join("\n")}\n}\n@enduml`;
  /** @param {string} svg */
  const width = (svg) => Number(/^<svg [^>]*\bviewBox="0 0 ([\d.]+) /.exec(svg)?.[1]);
  const rows = run(["-f", "svg"], source);
  const line = run(["-f", "svg", "--no-rows"], source);
  assert.equal(rows.status, 0, rows.stderr);
  assert.equal(line.status, 0, line.stderr);
  assert.ok(width(rows.stdout) * 3 < width(line.stdout), "rows are much narrower");

  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-rows-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "multi.puml");
  writeFileSync(input, `${source}\n${source}\n`);
  for (const from of [[input], ["--project", dir]]) {
    const all = run([...from, "--all", "--no-rows", "-o", path.join(dir, "out-{n}.svg")]);
    assert.equal(all.status, 0, all.stderr);
    for (const n of [1, 2])
      assert.equal(width(readFileSync(path.join(dir, `out-${n}.svg`), "utf8")), width(line.stdout));
  }
});

test("--include-dir allows includes only below the directory", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-"));
  mkdirSync(path.join(dir, "lib"));
  writeFileSync(path.join(dir, "lib", "parts.puml"), "class Included");
  writeFileSync(path.join(dir, "secret.puml"), "class Secret");
  const src = "@startuml\n!include parts.puml\n!include ../secret.puml\n@enduml";
  const r = run(["--include-dir", path.join(dir, "lib")], src);
  assert.equal(r.status, 0, r.stderr);
  const texts = JSON.parse(r.stdout)
    .elements.map((/** @type {any} */ e) => e.text)
    .filter(Boolean);
  assert.ok(texts.includes("Included"));
  assert.ok(!texts.includes("Secret"));
  assert.match(r.stderr, /Cannot resolve/);
});

test("a directory discovers complete entries and resolves nested includes relative to each file", () => {
  const root = mkdtempSync(path.join(tmpdir(), "excaliplant-project-"));
  mkdirSync(path.join(root, "parts"));
  writeFileSync(path.join(root, "main.puml"), "@startuml\n!include parts/api.iuml\n@enduml");
  writeFileSync(path.join(root, "parts", "api.iuml"), "class Api\n!include storage.puml");
  writeFileSync(path.join(root, "parts", "storage.puml"), "@startuml\nclass Storage\n@enduml");
  writeFileSync(path.join(root, "storage.puml"), "class WrongStorage");
  const render = run([root]);
  assert.equal(render.status, 0, render.stderr);
  assert.match(render.stdout, /"text": "Api"/);
  assert.match(render.stdout, /"text": "Storage"/);
  assert.doesNotMatch(render.stdout, /WrongStorage/);

  writeFileSync(path.join(root, "another.puml"), "@startuml\nClient -> Server\n@enduml");
  const ambiguous = run(["--project", root]);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /Several PlantUML entries found: "another\.puml", "main\.puml"/);
  assert.equal(run(["--project", root, "main.puml"]).status, 0);
  const selection = run(["--project", root, "main.puml", "parts/storage.puml"]);
  assert.equal(selection.status, 0, selection.stderr);
  assert.match(selection.stdout, /"text": "Storage"/);
});

test("project errors name the importer and target while other entries still render", () => {
  const root = mkdtempSync(path.join(tmpdir(), "excaliplant-project-"));
  mkdirSync(path.join(root, "parts"));
  writeFileSync(path.join(root, "bad.puml"), "@startuml\n!include parts/api.iuml\n@enduml");
  writeFileSync(path.join(root, "good.puml"), "@startuml\nclass Independent\n@enduml");
  const api = path.join(root, "parts", "api.iuml");
  writeFileSync(api, "!include absent.iuml");
  const missing = run(["--project", root, "--all"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Cannot resolve !include "absent\.iuml" from "parts\/api\.iuml"/);
  assert.match(missing.stdout, /"text": "Independent"/);

  writeFileSync(api, "!include ../bad.puml");
  const cycle = run(["--project", root, "--all"]);
  assert.equal(cycle.status, 1);
  assert.match(cycle.stderr, /Include cycle from "parts\/api\.iuml" targeting "\.\.\/bad\.puml"/);
  assert.match(cycle.stdout, /"text": "Independent"/);
});

test("Markdown embeds relative PlantUML sources and rerenders changed dependencies", () => {
  const root = mkdtempSync(path.join(tmpdir(), "excaliplant-project-"));
  const docs = path.join(root, "docs");
  const parts = path.join(docs, "parts");
  mkdirSync(parts, { recursive: true });
  const file = path.join(docs, "README.md");
  const fragment = path.join(parts, "detail.iuml");
  writeFileSync(
    file,
    '# Flows\n\n~~~plantuml {src="main.puml"}\n~~~\n\n~~~plantuml\n!include parts/detail.iuml\n~~~\n',
  );
  writeFileSync(path.join(docs, "main.puml"), "@startuml\n!include parts/api.iuml\n@enduml");
  writeFileSync(path.join(parts, "api.iuml"), "class Api\n!include detail.iuml");
  writeFileSync(fragment, "class Original");
  const args = ["markdown", file, "--include-dir", root, "--mode", "file"];
  const first = run([...args, "--in-place"]);
  assert.equal(first.status, 0, first.stderr);
  const markdown = readFileSync(file, "utf8");
  assert.match(markdown, /src="main\.puml"/);
  const links = [...markdown.matchAll(/\]\((assets\/[a-f\d]+\.svg)\)/g)].map((match) => match[1]);
  assert.equal(links.length, 2);
  assert.match(readFileSync(path.join(docs, links[0]), "utf8"), /Original/);
  assert.match(readFileSync(path.join(docs, links[1]), "utf8"), /Original/);
  assert.equal(run([...args, "--check"]).status, 0);

  writeFileSync(fragment, "class Changed");
  assert.equal(run([...args, "--check"]).status, 1);
  assert.equal(run([...args, "--in-place"]).status, 0);
  const updated = readFileSync(file, "utf8");
  assert.ok(links.every((link) => !updated.includes(link)));
  assert.equal(run([...args, "--check"]).status, 0);
});

test("Markdown leaves a failed reference intact and renders independent fences", () => {
  const root = mkdtempSync(path.join(tmpdir(), "excaliplant-project-"));
  const file = path.join(root, "README.md");
  const failed = '~~~plantuml {src="missing.puml"}\n~~~';
  writeFileSync(file, `${failed}\n\n~~~plantuml\nAlice -> Bob\n~~~\n`);
  const render = run(["markdown", file, "--include-dir", root, "--in-place"]);
  assert.equal(render.status, 1);
  assert.match(render.stderr, /Cannot resolve PlantUML source "missing\.puml"/);
  const markdown = readFileSync(file, "utf8");
  assert.ok(markdown.startsWith(failed));
  assert.match(markdown, /<svg/);
  assert.match(markdown, /@font-face/);
});

test("reports errors with a non-zero exit code", () => {
  const r = run(["--strict"], "@startuml\nclass A\n???\n@enduml");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Unrecognised syntax/);
  assert.equal(run(["--bogus"]).status, 1);
  assert.match(run(["--list-types"]).stdout, /sequence/);
  assert.match(run(["--help"]).stdout, /Usage/);
});

test("--graph-data renders graph data from a file and from stdin", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-"));
  const data = JSON.stringify({
    version: 1,
    nodes: [{ id: "a", label: "**A**" }, { id: "b" }],
    edges: [{ from: "a", to: "b", endHead: "arrow" }],
  });
  const input = path.join(dir, "graph.json");
  writeFileSync(input, data);
  const file = run(["--graph-data", input, "-o", path.join(dir, "g.svg")]);
  assert.equal(file.status, 0, file.stderr);
  assert.match(readFileSync(path.join(dir, "g.svg"), "utf8"), /\*\*A\*\*/);
  const stdin = run(["--graph-data"], data);
  assert.equal(stdin.status, 0, stdin.stderr);
  const document = JSON.parse(stdin.stdout);
  assert.equal(document.type, "excalidraw");
  assert.ok(document.elements.some((el) => el.text === "**A**"));
  assert.equal(run(["--graph-data", "--clean", "-f", "svg", "-t", "dark"], data).status, 0);
});

test("--graph-data reports invalid JSON, invalid data and unknown fields", () => {
  const notJson = run(["--graph-data"], "{ nodes");
  assert.equal(notJson.status, 1);
  assert.match(notJson.stderr, /Graph data is not valid JSON/);
  const invalid = run(["--graph-data"], '{"version":1,"nodes":[{"id":"a","parent":"ghost"}]}');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /nodes\[0\]\.parent: unknown node "ghost"/);
  const unknown = '{"version":1,"nodes":[{"id":"a","owner":"x"}]}';
  const warned = run(["--graph-data"], unknown);
  assert.equal(warned.status, 0);
  assert.match(warned.stderr, /warning: nodes\[0\]\.owner: unknown field/);
  assert.equal(run(["--graph-data", "-q"], unknown).stderr, "");
  const strict = run(["--graph-data", "--strict"], unknown);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /nodes\[0\]\.owner: unknown field/);
  const big = run(["--graph-data", "--max-input-bytes", "20"], '{"version":1,"nodes":[]}');
  assert.equal(big.status, 1);
  assert.match(big.stderr, /exceeds 20 bytes/);
});

test("--graph-data accepts a byte order mark, from a file and from stdin", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excaliplant-"));
  try {
    const data = `\uFEFF${JSON.stringify({ version: 1, nodes: [{ id: "a" }] })}\r\n`;
    const input = path.join(dir, "bom.json");
    writeFileSync(input, data);
    const file = run(["--graph-data", input]);
    assert.equal(file.status, 0, file.stderr);
    assert.equal(JSON.parse(file.stdout).type, "excalidraw");
    const stdin = run(["--graph-data"], data);
    assert.equal(stdin.status, 0, stdin.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--graph-data cannot be combined with PlantUML-only options", () => {
  for (const extra of [
    ["--all"],
    ["--page", "1"],
    ["-D", "X=1"],
    ["--include-dir", "."],
    ["--project", "."],
  ]) {
    const r = run(["--graph-data", ...extra], '{"version":1,"nodes":[]}');
    assert.equal(r.status, 1, extra.join(" "));
    assert.match(r.stderr, /--graph-data cannot be combined/);
  }
  // Without the flag the same text is PlantUML, which does not understand it.
  assert.match(run([], '{"version":1,"nodes":[]}').stderr, /Ignored unrecognised line/);
  assert.match(run(["--help"]).stdout, /--graph-data\s+Read the input as graph data/);
});
