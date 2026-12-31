// The published types, checked the way a TypeScript user gets them: built from
// the sources into a package of their own, then compiled with `skipLibCheck: false`
// in a browser project without Node's types and in a Node project with them.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const tsc = path.join(root, "node_modules/typescript/bin/tsc");
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
/** Every entry that publishes types, so that a new one is checked without a change here. */
const ENTRIES = Object.entries(manifest.exports)
  .filter(([, target]) => target.types)
  .map(([name]) => manifest.name + name.slice(1));
/** Entries for Node only, whose types name Node's own. The README says so. */
const NEEDS_NODE = [`${manifest.name}/mcp`];
/** Exports that are data, not code. */
const isData = (name) => name.endsWith(".json");

/** Inside the repository, so that `@types/react` and `@types/node` resolve from it. */
let dir;

before(() => {
  mkdirSync(path.join(root, "test/output"), { recursive: true });
  dir = mkdtempSync(path.join(root, "test/output/types-"));
  const pkg = path.join(dir, "node_modules", manifest.name);
  mkdirSync(pkg, { recursive: true });
  cpSync(path.join(root, "package.json"), path.join(pkg, "package.json"));
  execFileSync(
    process.execPath,
    [tsc, "-p", "tsconfig.types.json", "--outDir", path.join(pkg, "types")],
    { cwd: root, stdio: "pipe" },
  );
  writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
});

after(() => rmSync(dir, { recursive: true, force: true }));

/** Compile one file of a user project and fail with what the compiler says. */
function compile(name, source, options) {
  const config = `tsconfig.${name}.json`;
  writeFileSync(path.join(dir, `${name}.ts`), source);
  writeFileSync(
    path.join(dir, config),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        target: "es2022",
        ...options,
      },
      files: [`${name}.ts`],
    }),
  );
  try {
    execFileSync(process.execPath, [tsc, "-p", config], { cwd: dir, stdio: "pipe" });
  } catch (error) {
    assert.fail(String(error.stdout));
  }
}

/** One file that imports every name of every entry in `entries`. */
const importAll = (entries) =>
  `${entries.map((name, i) => `import * as e${i} from "${name}";`).join("\n")}
export default [${entries.map((_, i) => `e${i}`).join(", ")}];
`;

const BROWSER = `${importAll(ENTRIES.filter((name) => !NEEDS_NODE.includes(name)))}
// The project really is without Node's types.
// @ts-expect-error
export type NoNode = typeof Buffer;
`;

const NODE = `import { writeFile } from "node:fs/promises";
import { render, renderPlantUml, type RenderResult } from "@grethel-labs/excaliplant";
import { svgToPng } from "@grethel-labs/excaliplant/png";

// The same type as before, not merely one that fits.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export const same: [
  Equal<Awaited<ReturnType<RenderResult["toPng"]>>, Buffer>,
  Equal<Awaited<ReturnType<ReturnType<typeof renderPlantUml>["toPng"]>>, Buffer>,
] = [true, true];

export async function save(): Promise<string> {
  const result = await render("A -> B");
  let png: Buffer = await result.toPng();
  await writeFile("diagram.png", png);
  let inferred = await renderPlantUml("A -> B").toPng();
  inferred = Buffer.concat([png, inferred]);
  png = svgToPng(await result.toSvg());
  return png.toString("base64") + inferred.readUInt32BE(0);
}
`;

// How a user of the markdown-it and remark plugins and of the MCP server calls
// them. markdown-it and unified are not installed here, so their `use()` is
// declared as they publish it: the plugins must fit without either package.
const SERVER_ENTRIES = ["preprocess", "registry", "markdown", "markdown-it", "remark", "mcp"].map(
  (name) => `${manifest.name}/${name}`,
);

// A Node project without the DOM.
const PLUGINS = `${importAll(SERVER_ENTRIES)}
import excaliplantPlugin, { type MarkdownItOptions } from "@grethel-labs/excaliplant/markdown-it";
import remarkExcaliplant from "@grethel-labs/excaliplant/remark";
import { createCache, renderMarkdown } from "@grethel-labs/excaliplant/markdown";
import { createServer, serveStdio, type ServerOptions } from "@grethel-labs/excaliplant/mcp";

// markdown-it
interface MarkdownIt {
  renderer: { rules: { [type: string]: ((...args: any[]) => string) | undefined } };
  parse(src: string, env: any): { type: string }[];
  use<T = any>(plugin: (md: MarkdownIt, options?: T) => void, options?: T): this;
}
// unified
interface Processor {
  use<P extends unknown[]>(
    plugin: (...parameters: P) => ((tree: Root, file: VFile) => Promise<Root | undefined | void>) | undefined,
    ...parameters: P
  ): this;
}
interface Root { type: "root"; children: unknown[] }
interface VFile { message(reason: string, place?: { line: number }, origin?: string): object }

export function use(md: MarkdownIt, processor: Processor) {
  const cache = createCache();
  const options: MarkdownItOptions = { theme: "dark", cache, onRendered: (hash) => hash };
  md.use(excaliplantPlugin, options).use(excaliplantPlugin);
  processor.use(remarkExcaliplant, { mode: "file", writeFile: (name, data) => void [name, data] });
  processor.use(remarkExcaliplant);
  // @ts-expect-error an option of the wrong type
  md.use(excaliplantPlugin, { shareFont: "yes" });
  // @ts-expect-error an unknown mode
  processor.use(remarkExcaliplant, { mode: "nope" });
  return [excaliplantPlugin.prerender(md, "x"), renderMarkdown("x", { cache })] as const;
}

export function serve(options: ServerOptions) {
  return serveStdio(createServer(options), process);
}
`;

test("every code entry publishes types", () => {
  assert.ok(ENTRIES.length >= 17);
  for (const [name, target] of Object.entries(manifest.exports)) {
    if (isData(name)) continue;
    assert.ok(target.types, `exports["${name}"] has no "types" condition`);
    assert.equal(Object.keys(target)[0], "types", `exports["${name}"]: "types" must come first`);
    assert.equal(
      target.types,
      target.default.replace("./src/", "./types/").replace(/\.mjs$/, ".d.mts"),
    );
  }
});

test("every declared type file is in the published package", () => {
  // `npm pack` runs `prepack`, which builds `types/`. Through the npm that runs
  // the tests where there is one: Windows cannot execute `npm.cmd` directly.
  const [command, args] = process.env.npm_execpath
    ? [process.execPath, [process.env.npm_execpath]]
    : ["npm", []];
  const out = execFileSync(command, [...args, "pack", "--dry-run", "--json", "--silent"], {
    cwd: root,
    encoding: "utf8",
    shell: command === "npm" && process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  // `prepack` may print before the report.
  const [report] = JSON.parse(out.slice(out.search(/^\[/m)));
  const files = new Set(report.files.map((file) => file.path));
  const declared = [manifest.types, ...Object.values(manifest.exports).map((t) => t.types)];
  for (const file of declared.filter(Boolean)) {
    assert.ok(files.has(file.slice(2)), `${file} is not in the package`);
  }
});

const browser = { lib: ["es2022", "dom"], types: [] };

test("a browser project needs no Node types", () => {
  compile("browser", BROWSER, { ...browser, module: "nodenext" });
});

test("a bundled browser project needs no Node types", () => {
  compile("bundled", BROWSER, {
    ...browser,
    module: "preserve",
    moduleResolution: "bundler",
    customConditions: ["browser"],
  });
});

test("the plugins and the MCP server fit their hosts", () => {
  compile("plugins", PLUGINS, { module: "nodenext", lib: ["es2022"], types: ["node"] });
});

test("in a Node project toPng() returns a Buffer", () => {
  compile("node", NODE, { module: "nodenext", lib: ["es2022"], types: ["node"] });
});
