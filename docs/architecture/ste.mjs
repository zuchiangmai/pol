// Checks the text of index.html against a subset of the ASD-STE100 rules,
// and reports how many sentences pass.
//
//   node ste.mjs            summary and each flagged sentence
//
// What it checks (rule numbers of ASD-STE100 Issue 8):
//   length    descriptive sentence at most 25 words, procedural at most 20 (5.1, 4.1)
//   -ing      no -ing forms, except the nouns in ING_OK (3.x)
//   passive   no passive voice (3.x, descriptive text: as little as possible)
//   word      words that STE does not approve, with the approved word (1.x)
//   phrasal   phrasal verbs (3.x)
//   term      one word, one meaning: "server" is "host" or "directory" here (1.x)
// It cannot check meanings of approved words; read the text for that.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "index.html"), "utf8");

const ING_OK = new Set([
  "string",
  "strings",
  "thing",
  "things",
  "nothing",
  "something",
  "anything",
  "everything",
  "during",
  "ring",
  "rings",
  "meaning", // a noun here: "one word has one meaning"
]);
const NOT_STE = {
  obtain: "get",
  fetch: "get",
  fetches: "gets",
  utilize: "use",
  perform: "do",
  ensure: "make sure",
  via: "through",
  however: "but",
  therefore: "thus",
  additional: "more",
  numerous: "many",
  prior: "before",
  approximately: "about",
  require: "need",
  requires: "needs",
  required: "necessary",
  provide: "give",
  provides: "gives",
  commence: "start",
  terminate: "stop",
  sufficient: "enough",
  verify: "make sure",
  receive: "get",
  receives: "gets",
  received: "got",
  whether: "if",
  regarding: "about",
  utilise: "use",
};
const PHRASAL = /\b(go(es)? away|give(s)? up|pick(s|ed)? (the \w+ )?(\w+ )?up|used up|look(s|ed)? up|set(s)? up|find(s)? out)\b/i;
const PASSIVE = /\b(is|are|was|were|be|been)\s+(not\s+)?(\w+ed|built|kept|held|sent|made|done|given|known|shown|lost|found|told|run|left|written|signed|sorted)\b/i;
// Adjectives that end like participles but are not passive here.
const PASSIVE_OK = /\b(is|are)\s+(not\s+)?(valid|used up|pinned|encrypted|present|current|replaced|removed|removed\b)/i;
const PROCEDURAL = /^(Scan|Compare|Remove|Check|Sign|Give|Get|Open|Use|Do|Keep|Make|Put|Send|Unload)\b/;

const decode = (s) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const sections = html.split(/<section /).slice(1);
const units = [];
sections.forEach((sec, i) => {
  const page = i + 1;
  for (const m of sec.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)) units.push({ page, kind: "label", s: decode(m[1]) });
  const prose = sec.replace(/<svg[\s\S]*?<\/svg>/g, "");
  for (const m of prose.matchAll(/<(p|li|dd|h1|h2|div class="(?:warn|sub|kick|meta)")[^>]*>([\s\S]*?)<\/(p|li|dd|h1|h2|div)>/g))
    units.push({ page, kind: "prose", s: decode(m[2]).replace(/^WARNING/, "") });
});

const sentences = [];
for (const u of units) {
  for (const s of u.s.split(/(?<=[.?!])\s+(?=[A-Z0-9"“a-z@])/)) {
    const t = s.trim();
    if (!t) continue;
    const words = t.match(/[A-Za-z][A-Za-z'’-]*/g) ?? [];
    const isSentence = /[.?!]$/.test(t) && words.length >= 4;
    sentences.push({ page: u.page, s: t, words, isSentence });
  }
}

// Technical names of this project (STE 1.5: technical names are allowed).
// Each is a name from the Zu specifications, not a free use of the word.
const TECH = /\b(signing keys?|blob: keeping|record: delivering|give up a role)\b/gi;
const CODE = /\w\.\w+\(|^[\w./<>{}:-]+$/; // a call such as ctx.svc.provide(…), or a lone path

const flags = [];
for (const x of sentences) {
  const f = [];
  if (CODE.test(x.s)) continue;
  const max = PROCEDURAL.test(x.s) ? 20 : 25;
  if (x.isSentence && x.words.length > max) f.push(`length ${x.words.length} > ${max}`);
  const plain = x.s.replace(TECH, "");
  if (PHRASAL.test(plain)) f.push(`phrasal "${plain.match(PHRASAL)[0]}"`);
  for (const w of plain.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []) {
    const lw = w.toLowerCase();
    if (lw.endsWith("ing") && !ING_OK.has(lw) && lw.length > 4) f.push(`-ing "${w}"`);
    if (NOT_STE[lw]) f.push(`word "${w}" → ${NOT_STE[lw]}`);
    if (lw === "server" || lw === "servers") f.push(`term "${w}" → host or directory`);
  }
  if (PASSIVE.test(x.s) && !PASSIVE_OK.test(x.s)) f.push(`passive "${x.s.match(PASSIVE)[0]}"`);
  if (f.length) flags.push({ ...x, f });
}

const total = sentences.length;
const full = sentences.filter((x) => x.isSentence).length;
const bad = flags.length;
const badFull = flags.filter((x) => x.isSentence).length;
const pct = (a, b) => ((100 * a) / b).toFixed(1);
console.log(`text units: ${total}, of which sentences: ${full}`);
console.log(`pass, all units:   ${total - bad}/${total} = ${pct(total - bad, total)}%`);
console.log(`pass, sentences:   ${full - badFull}/${full} = ${pct(full - badFull, full)}%`);
const lens = sentences.filter((x) => x.isSentence).map((x) => x.words.length);
console.log(`sentence length: mean ${(lens.reduce((a, b) => a + b, 0) / lens.length).toFixed(1)} words, max ${Math.max(...lens)}`);
for (const x of flags) console.log(`p${String(x.page).padStart(2, "0")}  ${x.f.join("; ")}  |  ${x.s}`);
