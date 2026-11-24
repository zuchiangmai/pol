// Builds index.html from the page lists, prints it to a PDF with headless
// Chrome, and (with --png <dir>) renders each page to a PNG for review.
//
//   node build.mjs [--png <dir>]

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { markerDefs, status, uline } from "./lib.mjs";
import pagesA from "./pages-a.mjs";
import pagesB from "./pages-b.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "zu-and-pol-architecture.pdf");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const pages = [...pagesA, ...pagesB];
const N = pages.length;

const note = (p) => (p.note ? `<p class="note">${p.note.join(" ")}</p>` : "");
const warn = (p) => (p.warn ? `<div class="warn"><b>WARNING</b>${p.warn}</div>` : "");

function render(p, i) {
  const no = `<div class="pageno">${String(i).padStart(2, "0")} / ${N}</div>`;
  const run = "";
  const st = p.status ? status(p.status) : "";
  if (p.type === "cover") return `<section class="page cover"><div class="scn">${p.html}</div>${no}</section>`;
  if (p.type === "split")
    return `<section class="page">${run}${st}<div class="split" style="${p.cols ? `--cols:${p.cols}` : ""}">
  <div class="head"><div class="kick">${p.kick}</div><h2>${p.title}</h2>${uline(p.title, 38, true)}</div>
  <div class="fig">${p.fig}</div>
  <div class="txt">${p.text}</div>
</div>${no}</section>`;
  return `<section class="page">${run}${st}<div class="scn">
  <div class="kick">${p.kick}</div><h2>${p.title}</h2>${uline(p.title)}
  ${warn(p)}
  <div class="fig">${p.fig}</div>
  ${note(p)}
</div>${no}</section>`;
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Zu and pol: architecture and design</title>
<link rel="stylesheet" href="theme.css"></head><body>${markerDefs()}
${pages.map((p, i) => render(p, i + 1)).join("\n")}
</body></html>`;

const index = join(here, "index.html");
writeFileSync(index, html);

// A profile of its own, so that nothing of the person's Chrome is used or changed.
const profile = mkdtempSync(join(tmpdir(), "zu-pdf-"));
try {
  execFileSync(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      `--user-data-dir=${profile}`,
      "--no-pdf-header-footer",
      "--virtual-time-budget=8000",
      `--print-to-pdf=${OUT}`,
      `file://${index}`,
    ],
    { stdio: "pipe" },
  );
} finally {
  rmSync(profile, { recursive: true, force: true });
}
console.log(`${N} pages → ${OUT}`);

const pi = process.argv.indexOf("--png");
if (pi > 0) {
  const dir = process.argv[pi + 1];
  execFileSync("pdftoppm", ["-png", "-scale-to", "1280", OUT, join(dir, "p")]);
  console.log(`PNGs → ${dir}`);
}
