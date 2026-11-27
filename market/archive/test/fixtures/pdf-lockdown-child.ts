import { hardenPage } from "@pol/boot/sandbox/page";

hardenPage();

const results: Record<string, string> = {};
try {
  await import("pdfjs-dist/legacy/build/pdf.mjs");
  results.legacy = "loaded";
} catch (err) {
  results.legacy = String(err);
}
const modern = "pdfjs-dist/build/pdf.mjs";
try {
  await import(modern);
  results.modern = "loaded";
} catch (err) {
  results.modern = String(err);
}
console.log(JSON.stringify(results));
