#!/usr/bin/env node
// Smoke test for a packed tarball installed into a clean project.
// Run from the project that installed the package.

import { render, renderPlantUml } from "@grethel-labs/excaliplant";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const result = await render("@startuml\nAlice -> Bob : hello\n@enduml");
if (result.kind !== "sequence") throw new Error(`unexpected kind ${result.kind}`);
const svg = await result.toSvg();
if (!svg.startsWith("<svg")) throw new Error("SVG output missing");
const png = await result.toPng({ width: 200 });
if (png.readUInt32BE(0) !== 0x89504e47) throw new Error("PNG output missing");
const pkgDir = createRequire(import.meta.url)
  .resolve("@grethel-labs/excaliplant/package.json")
  .replace(/package\.json$/, "");
for (const f of ["font_browser", "font_data.generated", "font_face", "png_browser"]) {
  if (!existsSync(`${pkgDir}src/render/${f}.mjs`)) throw new Error(`browser file ${f} missing`);
}
// A host that sets the browser condition in Node keeps working PNG output.
const viaBrowser = execFileSync(
  process.execPath,
  [
    "--conditions=browser",
    "--input-type=module",
    "-e",
    'import{render}from"@grethel-labs/excaliplant";const r=await render("A -> B");process.stdout.write(String((await r.toPng({width:100})).length))',
  ],
  { encoding: "utf8" },
);
if (!(Number(viaBrowser) > 100)) throw new Error("PNG broken under --conditions=browser");
const { diffScenes, mountDiagram } = await import("@grethel-labs/excaliplant/live");
if (diffScenes(result, result).changed.length || typeof mountDiagram !== "function")
  throw new Error("live entry broken");
const { findPath, highlightPath } = await import("@grethel-labs/excaliplant/path");
if (typeof highlightPath !== "function" || findPath(result, "x", "y") !== null)
  throw new Error("path entry broken");
const { enableConnect } = await import("@grethel-labs/excaliplant/connect");
if (typeof enableConnect !== "function") throw new Error("connect entry broken");
const { enableGroups } = await import("@grethel-labs/excaliplant/groups");
if (typeof enableGroups !== "function") throw new Error("groups entry broken");
const { enableDrag } = await import("@grethel-labs/excaliplant/drag");
if (typeof enableDrag !== "function") throw new Error("drag entry broken");
// React is an optional peer dependency. Without it everything above works, and
// only the React entry needs it.
const resolves = (name) => {
  try {
    createRequire(import.meta.url).resolve(name);
    return true;
  } catch {
    return false;
  }
};
if (resolves("react") && resolves("react-dom")) {
  const { createElement } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { Excaliplant } = await import("@grethel-labs/excaliplant/react");
  const html = renderToString(createElement(Excaliplant, { source: "A -> B", id: "map" }));
  if (html !== '<div id="map"></div>') throw new Error(`react entry broken: ${html}`);
  console.log("smoke: with React");
} else {
  const missing = await import("@grethel-labs/excaliplant/react").then(
    () => null,
    (error) => error,
  );
  if (missing?.code !== "ERR_MODULE_NOT_FOUND" || !missing.message.includes("'react'"))
    throw new Error(`react entry without React: ${missing}`);
  console.log("smoke: without React");
}
const doc = await renderPlantUml("@startmindmap\n* root\n** child\n@endmindmap");
if (doc.type !== "excalidraw") throw new Error("renderPlantUml compatibility API broken");

const require = createRequire(import.meta.url);
const bin = require
  .resolve("@grethel-labs/excaliplant/package.json")
  .replace(/package\.json$/, "bin/excaliplant.mjs");
const out = execFileSync(process.execPath, [bin, "-f", "svg"], { input: "A -> B" }).toString();
if (!out.startsWith("<svg")) throw new Error("CLI output missing");
console.log("smoke OK");
