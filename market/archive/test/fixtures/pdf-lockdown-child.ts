// Run by pdf.test.ts in its own process: the device page's own lockdown (packages/boot sandbox/page.ts), which
// must not happen inside the test runner, then pdf.js loaded as the page would load it. Prints one JSON line: what
// loading each build did.

import { hardenPage } from "@pol/boot/sandbox/page";

hardenPage();

const results: Record<string, string> = {};
try {
  await import("pdfjs-dist/legacy/build/pdf.mjs");
  results.legacy = "loaded";
} catch (err) {
  results.legacy = String(err);
}
// The modern build ships no types of its own; it is loaded only to see whether it loads.
const modern = "pdfjs-dist/build/pdf.mjs";
try {
  await import(modern);
  results.modern = "loaded";
} catch (err) {
  results.modern = String(err);
}
console.log(JSON.stringify(results));
