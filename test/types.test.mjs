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

const imports = ENTRIES.map((name, i) => `import * as e${i} from "${name}";`).join("\n");

const BROWSER = `${imports}
export default [${ENTRIES.map((_, i) => `e${i}`).join(", ")}];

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

test("every entry with types is in the browser project", () => {
  assert.ok(ENTRIES.includes("@grethel-labs/excaliplant"));
  assert.ok(ENTRIES.includes("@grethel-labs/excaliplant/png"));
  assert.ok(ENTRIES.length >= 11);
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

test("in a Node project toPng() returns a Buffer", () => {
  compile("node", NODE, { module: "nodenext", lib: ["es2022"], types: ["node"] });
});
