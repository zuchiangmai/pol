// Pages 17–32: sync, login, city, services and passes, pol, status.
import { arrow, box, C, chip, cross, curve, dot, lines, rect, svg, t, tick } from "./lib.mjs";

// ---------------------------------------------------------------- 6 sync: fingerprints
const N = 16;
const cx = (i) => 120 + i * 60 + 30;
const devLacks = 9; // r10
const hostLacks = 13; // r14
const cell = (i, y, has) =>
  has
    ? rect(cx(i) - 20, y - 14, 40, 28, { c: C.record, fo: 0.3, r: 5, sw: 1.6 })
    : rect(cx(i) - 20, y - 14, 40, 28, { c: C.risk, fo: 0, r: 5, sw: 1.6, dash: "4 3" });
const range = (a, b, y, label, same) =>
  rect(cx(a) - 26, y - 18, cx(b) - cx(a) + 52, 36, { c: same ? C.faint : C.white, fo: same ? 0.04 : 0.06, r: 8, sw: same ? 1.4 : 1.8 }) +
  t((cx(a) + cx(b)) / 2, y + 6, label, { c: same ? C.mute : C.white, size: 15, mono: true });
const fingerprints = {
  chap: "6 Sync",
  kick: "6 · Sync",
  title: "Find the difference with fingerprints",
  fig: svg(
    1140,
    440,
    t(100, 36, "device", { c: C.person, size: 17, a: "end" }) +
      t(100, 76, "host", { c: C.host, size: 17, a: "end" }) +
      Array.from({ length: N }, (_, i) => cell(i, 30, i !== devLacks) + cell(i, 70, i !== hostLacks)).join("") +
      t(cx(devLacks), 112, "r10", { c: C.risk, size: 14 }) +
      t(cx(hostLacks), 112, "r14", { c: C.risk, size: 14 }) +
      t(1095, 54, "time →", { c: C.mute, size: 14, a: "start" }) +
      t(40, 170, "1", { c: C.hi, size: 22 }) +
      range(0, 15, 164, "fp 7f3a  ≠  91c0", false) +
      t(40, 250, "2", { c: C.hi, size: 22 }) +
      range(0, 3, 244, "fp 51c2  =", true) +
      range(4, 7, 244, "fp 0be8  =", true) +
      range(8, 11, 244, "fp 8d07  ≠", false) +
      range(12, 15, 244, "fp 2b6e  ≠", false) +
      t(40, 330, "3", { c: C.hi, size: 22 }) +
      [8, 9, 10, 11, 12, 13, 14, 15]
        .map((i) => chip(cx(i), 324, `r${i + 1}`, { c: i === devLacks || i === hostLacks ? C.risk : C.mute, size: 14 }))
        .join("") +
      t(cx(9.5), 372, "the device lacks r10", { c: C.risk, size: 16 }) +
      t(cx(13.5), 372, "the host lacks r14", { c: C.risk, size: 16 }) +
      t(cx(1.5), 324, "skip", { c: C.mute, size: 15, it: true }) +
      t(cx(5.5), 324, "skip", { c: C.mute, size: 15, it: true }) +
      t(cx(7.5), 420, "Small ranges list their IDs. Records are sorted by at, then by ID.", { c: C.dim, size: 15, it: true }),
  ),
  note: [
    "Equal fingerprints mean equal records in a range. Only the ranges that differ split again.",
    "Old ranges match at once, so the work goes to the new records.",
  ],
};

// ---------------------------------------------------------------- 6 sync: the loop
const loop = {
  chap: "6 Sync",
  kick: "6 · Sync",
  title: "Hear, compare, get, give",
  fig: svg(
    1140,
    400,
    box(60, 20, 380, 110, { c: C.ink, title: "1  hear", sub: ["GET zu-live: an event, not a record", "It can be lost. It is a hint only."] }) +
      box(700, 20, 380, 110, { c: C.ink, title: "2  compare", sub: ["POST zu-diff, Negentropy v1", "Each side learns what it lacks."] }) +
      box(700, 270, 380, 110, { c: C.record, title: "3  get", sub: ["GET zu-recs, or rasl/<cid>", "Check each header and each body."] }) +
      box(60, 270, 380, 110, { c: C.record, title: "4  give", sub: ["POST zu-recs, then PUT zu-blob", "the records that the host lacks"] }) +
      arrow(446, 75, 694, 75, { c: C.ink }) +
      arrow(890, 136, 890, 264, { c: C.ink }) +
      arrow(694, 325, 446, 325, { c: C.ink }) +
      arrow(250, 264, 250, 136, { c: C.mute, dash: "7 6" }) +
      t(262, 205, "next event", { c: C.mute, size: 15, a: "start", it: true }) +
      chip(570, 200, "the set: a filter of by, to, type", { c: C.white, size: 16 }),
  ),
  note: ["An event is a hint only. The comparison gives the result.", "Compare again after each new connection."],
};

// ---------------------------------------------------------------- 7 login: same device
const win = (x, w, url, title, c) =>
  rect(x, 60, w, 340, { c, fo: 0.04, r: 10 }) +
  `<line x1="${x}" y1="96" x2="${x + w}" y2="96" stroke="${c}" stroke-width="1.5"/>` +
  [0, 1, 2].map((i) => `<circle cx="${x + 20 + i * 16}" cy="78" r="5" fill="#333"/>`).join("") +
  t(x + 80, 84, url, { c: C.dim, size: 14, a: "start", mono: true }) +
  t(x + w / 2, 128, title, { c, size: 18 });
const msg = (y, x1, x2, n, label, c = C.ink) =>
  arrow(x1, y, x2, y, { c }) + t((x1 + x2) / 2, y - 10, `${n}  ${label}`, { c, size: 15.5 });
const sameDevice = {
  chap: "7 Login",
  kick: "7 · Login",
  title: "Log in on the same device",
  fig: svg(
    1140,
    410,
    t(570, 24, "0  GET https://alice.4seas.example/.well-known/zu-login  →  the URL of the login page", {
      c: C.dim,
      size: 14.5,
      mono: true,
    }) +
      win(20, 380, "https://zuchiangmai.com", "city A · receives the key", C.person) +
      win(740, 380, "https://4seas.example/login", "login page · holds the key", C.person) +
      msg(170, 404, 734, "1", "open in a new window") +
      msg(220, 734, 406, "2", "zu-login-ready") +
      msg(270, 404, 734, "3", "request: login, did") +
      msg(360, 734, 406, "5", "key message: did, key", C.person) +
      t(210, 180, "Log in as alice.4seas.example", { c: C.ink, size: 16 }) +
      rect(70, 196, 280, 40, { c: C.person, fo: 0.15, r: 8 }) +
      t(210, 222, "log in", { c: C.white, size: 16 }) +
      tick(66, 335, C.city, 0.9) +
      t(84, 330, "6  check: the key is a signing", { c: C.ink, size: 15, a: "start" }) +
      t(84, 352, "    key in the DID document", { c: C.ink, size: 15, a: "start" }) +
      rect(770, 170, 320, 120, { c: C.white, fo: 0.05, r: 8 }) +
      t(930, 200, "4  Give your key to", { c: C.white, size: 16 }) +
      t(930, 224, "zuchiangmai.com (city A)?", { c: C.white, size: 16 }) +
      rect(800, 242, 120, 34, { c: C.city, fo: 0.15, r: 6 }) +
      t(860, 265, "give", { c: C.city, size: 15 }) +
      rect(940, 242, 120, 34, { c: C.mute, fo: 0.05, r: 6 }) +
      t(1000, 265, "do not give", { c: C.dim, size: 15 }),
  ),
  note: [
    "The browser tells the login page which origin receives the key.",
    "The person decides. A page cannot take a key by itself.",
  ],
};

// ---------------------------------------------------------------- 7 login: between devices
const qr = (x, y, s) => {
  let o = rect(x, y, s, s, { c: C.white, fo: 0, r: 4, sw: 2 });
  const n = 7;
  const u = (s - 12) / n;
  const bits = "1110111100100110110110001011101111010011001011101";
  for (let i = 0; i < n * n; i++)
    if (bits[i] === "1") o += `<rect x="${x + 6 + (i % n) * u}" y="${y + 6 + Math.floor(i / n) * u}" width="${u - 1}" height="${u - 1}" fill="#ddd"/>`;
  return o;
};
const otherDevice = {
  chap: "7 Login",
  kick: "7 · Login",
  title: "Log in on another device",
  warn: "Scan a code only from inside your own login page, and only when you started the login. A code from another person sends your key to that person.",
  fig: svg(
    1140,
    380,
    rect(20, 90, 300, 250, { c: C.person, fo: 0.05 }) +
      t(170, 122, "laptop · receives the key", { c: C.person, size: 17 }) +
      qr(115, 140, 110) +
      t(170, 280, "one-time P-256 key pair", { c: C.dim, size: 15 }) +
      t(170, 304, "and a room number", { c: C.dim, size: 15 }) +
      rect(860, 60, 240, 300, { c: C.person, fo: 0.05, r: 24 }) +
      t(980, 96, "phone · holds the key", { c: C.person, size: 17 }) +
      lines(980, 140, ["scan, inside the login page", "the person agrees", "ECDH, P-256", "HKDF-SHA-256", "AES-256-GCM", "seal the key message"], {
        c: C.ink,
        size: 15,
        lh: 32,
      }) +
      rect(430, 150, 290, 110, { c: C.risk, dash: "7 6", fo: 0, r: 14 }) +
      box(450, 166, 250, 78, { c: C.host, title: "relay", sub: ["the host of the laptop page"], ts: 20, ss: 14 }) +
      t(575, 284, "sees ciphertext only", { c: C.risk, size: 16 }) +
      t(575, 308, "one message per room · 5 minutes", { c: C.dim, size: 14 }) +
      curve("M200,86 C 360,-4 760,-4 900,56", { c: C.white, dash: "7 6" }) +
      t(550, 70, "…/.well-known/zu-relay/<room>#<public key>", { c: C.white, size: 14.5, mono: true }) +
      t(550, 94, "The fragment does not go to the host.", { c: C.dim, size: 14, it: true }) +
      arrow(856, 205, 726, 205, { c: C.person }) +
      t(790, 194, "POST", { c: C.person, size: 14, mono: true }) +
      arrow(426, 205, 326, 205, { c: C.person }) +
      t(376, 194, "GET", { c: C.person, size: 14, mono: true }) +
      tick(60, 362, C.city, 0.8) +
      t(76, 367, "opens it with its private key", { c: C.ink, size: 15, a: "start" }),
  ),
  note: ["The public key is in the URL fragment. The relay never sees it, so it cannot seal a false message."],
};

// ---------------------------------------------------------------- 8 city: roles
const person = (x, y, c, filled = true) => dot(x, y, 13, c, filled);
const roles = {
  chap: "8 City",
  kick: "8 · City",
  title: "Who can appoint whom",
  fig: svg(
    1140,
    440,
    box(400, 0, 340, 84, { c: C.city, title: "the city: its own DID", sub: ["The operator signs with the city keys."], ss: 15 }) +
      t(760, 30, "acts at once: can admit, appoint", { c: C.dim, size: 15, a: "start", it: true }) +
      t(760, 52, "and dismiss anyone", { c: C.dim, size: 15, a: "start", it: true }) +
      rect(430, 150, 280, 100, { c: C.city, fo: 0.06 }) +
      [520, 570, 620].map((x) => person(x, 182, C.city)).join("") +
      t(570, 226, "coordinators", { c: C.city, size: 18 }) +
      curve("M710,175 C 790,150 790,230 714,214", { c: C.city }) +
      t(790, 196, "vote on each other:", { c: C.city, size: 15, a: "start" }) +
      t(790, 216, "more than half", { c: C.city, size: 15, a: "start" }) +
      arrow(570, 88, 570, 146, { c: C.city }) +
      box(80, 290, 250, 70, { c: C.city, title: "curators", sub: ["for example, review events"], ts: 19, ss: 14 }) +
      box(810, 290, 250, 70, { c: C.city, title: "inviters", sub: ["open invitations"], ts: 19, ss: 14 }) +
      arrow(440, 240, 290, 286, { c: C.city }) +
      t(318, 252, "appoint, dismiss", { c: C.dim, size: 14 }) +
      arrow(700, 240, 850, 286, { c: C.city }) +
      t(822, 252, "appoint, dismiss", { c: C.dim, size: 14 }) +
      rect(20, 396, 1100, 40, { c: C.person, fo: 0.06, r: 10 }) +
      t(570, 422, "residents: a join, plus an admission by a coordinator or an invitation", { c: C.person, size: 16 }) +
      arrow(570, 254, 570, 392, { c: C.city }) +
      t(582, 330, "admit", { c: C.dim, size: 14, a: "start" }) +
      arrow(935, 364, 935, 392, { c: C.city, dash: "5 4" }) +
      t(947, 384, "invite", { c: C.dim, size: 14, a: "start" }),
  ),
  note: [
    "Only a resident holds a role. Anyone can give up a role.",
    "The operator is not a role. It acts with the keys of the city.",
  ],
};

// ---------------------------------------------------------------- 8 city: the chain
const g = (x, y, label, o = {}) =>
  rect(x, y, 120, 60, { c: o.c ?? C.record, fo: o.fo ?? 0.14, r: 8, dash: o.dash }) + t(x + 60, y + 37, label, { c: o.tc ?? C.white, size: 18 });
const chain = {
  chap: "8 City",
  kick: "8 · City",
  title: "The host orders city records in one chain",
  fig: svg(
    1140,
    410,
    g(30, 190, "r1") +
      g(190, 190, "r2") +
      g(350, 190, "r3") +
      g(510, 190, "r4") +
      g(700, 190, "X", { fo: 0.35 }) +
      g(920, 190, "Y again", { fo: 0.35 }) +
      arrow(186, 220, 154, 220) +
      arrow(346, 220, 314, 220) +
      arrow(506, 220, 474, 220) +
      arrow(696, 220, 634, 220) +
      arrow(916, 220, 824, 220) +
      t(760, 290, "prev: r4", { c: C.dim, size: 15, mono: true }) +
      t(760, 314, "first: accepted", { c: C.city, size: 15 }) +
      t(980, 290, "prev: X", { c: C.dim, size: 15, mono: true }) +
      t(980, 314, "signed again: accepted", { c: C.city, size: 15 }) +
      g(700, 40, "Y", { c: C.risk, fo: 0.05, dash: "6 5", tc: C.risk }) +
      curve("M700,72 C 640,90 600,140 585,186", { c: C.risk, dash: "6 5" }) +
      t(620, 112, "prev: r4", { c: C.risk, size: 15, a: "end", mono: true }) +
      t(836, 64, "second: stale", { c: C.risk, size: 16, a: "start" }) +
      t(836, 88, "get the latest, sign again", { c: C.dim, size: 15, a: "start" }) +
      curve("M836,100 C 900,130 960,150 975,184", { c: C.dim, dash: "6 5" }) +
      t(
        570,
        370,
        [
          ["The host accepts a city record only when "],
          ["prev", C.record, "font-family:var(--mono)"],
          [" lists the latest one,"],
        ],
        { c: C.ink, size: 17 },
      ) +
      t(570, 396, [["and "], ["at", C.record, "font-family:var(--mono)"], [" is within 60 seconds of the clock of the host."]], {
        c: C.ink,
        size: 17,
      }),
  ),
  note: ["The host never accepts two records after the same record. So the chain does not fork."],
};

// ---------------------------------------------------------------- 8 city: votes and state
const votes = {
  chap: "8 City",
  kick: "8 · City",
  title: "Votes, and one state for everyone",
  fig: svg(
    1140,
    420,
    t(220, 24, "votes that a proposal needs", { size: 19 }) +
      [1, 2, 3, 4, 5]
        .map((n, i) => {
          const y = 76 + i * 58;
          const k = Math.floor(n / 2) + 1;
          return (
            t(60, y + 6, `n = ${n}`, { c: C.dim, size: 16, a: "start", mono: true }) +
            Array.from({ length: n }, (_, j) => dot(170 + j * 42, y, 13, C.city, j < k)).join("") +
            t(400, y + 6, `${k} of ${n}`, { c: C.city, size: 17, a: "start" })
          );
        })
        .join("") +
      t(220, 392, "A proposal closes 14 days after it opens.", { c: C.dim, size: 15, it: true }) +
      `<line x1="520" y1="20" x2="520" y2="400" stroke="#333" stroke-dasharray="4 6"/>` +
      t(830, 24, "replay the chain", { size: 19 }) +
      [0, 1, 2, 3, 4, 5].map((i) => rect(600 + i * 46, 60, 34, 30, { c: C.record, fo: 0.25, r: 5, sw: 1.5 })).join("") +
      [1, 2, 3, 4, 5].map((i) => arrow(598 + i * 46, 75, 590 + i * 46, 75, { c: C.mute, sw: 1.4 })).join("") +
      arrow(730, 98, 730, 136, { c: C.ink }) +
      box(600, 140, 260, 64, { c: C.ink, title: "rules 1 to 6, in order", ts: 17 }) +
      arrow(730, 208, 730, 246, { c: C.ink }) +
      box(600, 250, 260, 120, {
        c: C.city,
        title: "the state",
        sub: ["residents", "coordinators", "curators, inviters"],
        ts: 18,
        ss: 15,
      }) +
      [0, 1, 2]
        .map((i) => {
          const y = 150 + i * 90;
          return (
            rect(950, y, 120, 60, { c: C.person, fo: 0.05, r: 8 }) +
            t(1010, y + 26, `device ${i + 1}`, { c: C.person, size: 15 }) +
            tick(990, y + 42, C.city, 0.7) +
            t(1008, y + 47, "same", { c: C.city, size: 14, a: "start" }) +
            arrow(866, 310, 944, y + 30, { c: C.mute, sw: 1.4 })
          );
        })
        .join(""),
  ),
  note: [
    "Each device that holds the same chain gets the same state.",
    "Odd cases are not errors when everyone gets the same answer.",
  ],
};

// ---------------------------------------------------------------- 9 services: a call
const words = ["bad 400", "deny 403", "none 404", "big 413", "full 429", "busy 503"];
const call = {
  chap: "9 Services and passes",
  kick: "9 · Services and passes",
  title: "Call a service",
  fig: svg(
    1140,
    420,
    box(20, 40, 240, 100, { c: C.plugin, title: "plugin", sub: ["needs: stt"], ss: 16 }) +
      box(540, 40, 180, 280, { c: C.host, title: "host", sub: ["checks who asks", "and the allowance"] }) +
      box(880, 40, 240, 100, { c: C.svc, title: "the host itself", sub: ["does the work"], ts: 19 }) +
      box(880, 200, 240, 100, { c: C.svc, dash: "7 5", title: "an outside provider", sub: ["the host forwards"], ts: 19 }) +
      arrow(264, 70, 536, 70, { c: C.white }) +
      t(400, 60, "GET zu-svc?to=<city>", { size: 14, mono: true }) +
      arrow(536, 112, 264, 112, { c: C.svc }) +
      t(400, 134, "svcs: { stt: { spec: CID } }", { c: C.svc, size: 14, mono: true }) +
      box(20, 180, 300, 96, {
        c: C.svc,
        title: "the description of stt",
        sub: ["calls: start, get", "args, ret, errs"],
        ts: 17,
        ss: 15,
      }) +
      arrow(140, 144, 140, 176, { c: C.svc, dash: "5 4" }) +
      arrow(324, 230, 536, 230, { c: C.white }) +
      t(430, 220, "POST", { size: 14, mono: true }) +
      t(430, 252, "zu-svc/stt/start", { size: 14, mono: true }) +
      arrow(724, 120, 876, 90, { c: C.svc }) +
      arrow(724, 220, 876, 250, { c: C.svc, dash: "7 5" }) +
      arrow(536, 300, 264, 300, { c: C.white }) +
      t(400, 324, "the output, or an error word", { c: C.dim, size: 15 }) +
      words.map((w, i) => chip(150 + i * 168, 392, w, { c: C.svc, mono: true, size: 14 })).join(""),
  ),
  note: ["An application names the service, not the host. Each city chooses who does the work."],
};

// ---------------------------------------------------------------- 9 services: a pass
const passChecks = [
  "it holds the pass, and the pass is valid",
  "the pass is current: not replaced, not removed",
  "who is the key that signed the request",
  "to is this city",
  "can lists this call",
  "end is later than now, or there is no end",
  "Alice can make this call herself",
];
const pass = {
  chap: "9 Services and passes",
  kick: "9 · Services and passes",
  title: "A pass lets a key call for you",
  fig: svg(
    1140,
    430,
    box(20, 10, 220, 70, { c: C.person, title: "Alice", sub: ["the giver"], ts: 19 }) +
      arrow(130, 84, 130, 126, { c: C.person }) +
      t(142, 110, "signs", { c: C.dim, size: 14, a: "start" }) +
      rect(20, 130, 420, 210, { c: C.record }) +
      t(230, 162, "pass: a record of type cap/grant", { c: C.record, size: 17 }) +
      [
        ["by", "did:zu:ewvi…", "Alice"],
        ["to", "did:zu:q4cm…", "the city"],
        ["who", "did:key:z6Mk…", "the assistant"],
        ["can", "[stt/start, stt/get]", ""],
        ["end", "1797120000000", "optional"],
      ]
        .map(
          ([f, v, m], i) =>
            t(46, 200 + i * 28, f, { c: C.record, size: 15, a: "start", mono: true }) +
            t(100, 200 + i * 28, v, { size: 15, a: "start", mono: true }) +
            t(420, 200 + i * 28, m, { c: C.mute, size: 14, a: "end", it: true }),
        )
        .join("") +
      box(500, 10, 220, 70, { c: C.plugin, title: "assistant", sub: ["its own key: did:key"], ts: 19 }) +
      box(500, 270, 220, 70, { c: C.host, title: "host", ts: 20 }) +
      arrow(610, 84, 610, 266, { c: C.plugin }) +
      t(622, 150, "call stt/start", { c: C.plugin, size: 15, a: "start" }) +
      t(622, 174, "statement: cap =", { c: C.dim, size: 14, a: "start" }) +
      t(622, 194, "the CID of the pass", { c: C.dim, size: 14, a: "start" }) +
      arrow(444, 305, 496, 305, { c: C.record, dash: "5 4" }) +
      t(780, 24, "The host checks:", { size: 18, a: "start" }) +
      passChecks.map((s, i) => tick(792, 60 + i * 38, C.city, 0.8) + t(810, 65 + i * 38, s, { c: C.ink, size: 15.5, a: "start" })).join("") +
      t(780, 345, "The call counts against Alice.", { c: C.dim, size: 16, a: "start", it: true }),
  ),
  note: ["Alice removes the pass to revoke it. The host keeps no list of who acts for whom."],
};

// ---------------------------------------------------------------- 10 pol: packages
const pkg = (x, y, w, c, title, sub, dash) => box(x, y, w, 110, { c, title, sub, ts: 19, ss: 14, mono: false, dash });
const packages = {
  chap: "10 pol",
  kick: "10 · pol",
  status: "built",
  title: "Five packages, one core",
  fig: svg(
    1140,
    420,
    pkg(10, 20, 260, C.host, "@pol/host", ["Node 22", "one SQLite file per person", "each /.well-known path"]) +
      pkg(295, 20, 260, C.person, "@pol/device", ["the kernel in the browser", "a Cordis tree", "a bridge to host services"]) +
      pkg(580, 20, 260, C.person, "@pol/web", ["the pages of a person:", "make an identity,", "sign, log in"]) +
      pkg(865, 20, 260, C.dir, "@pol/devdir", ["a directory in memory", "for tests"]) +
      pkg(380, 290, 380, C.white, "@pol/zu  ·  the protocol core", ["DRISL, CID, Ed25519, records, DIDs,", "login, Negentropy · Node and browser"]) +
      pkg(10, 290, 260, C.plugin, "vendor/cordis", ["loads and unloads plugins", "pinned: v4.0.0-rc.13"]) +
      pkg(865, 290, 260, C.mute, "vectors/", ["test data for", "any implementation"], "7 5") +
      arrow(140, 134, 470, 286) +
      arrow(425, 134, 530, 286) +
      arrow(710, 134, 640, 286) +
      arrow(995, 134, 700, 286) +
      arrow(120, 134, 120, 286, { c: C.plugin }) +
      arrow(390, 134, 240, 286, { c: C.plugin }) +
      arrow(764, 345, 861, 345, { c: C.mute, dash: "7 5" }) +
      t(812, 334, "tests", { c: C.mute, size: 14 }),
  ),
  note: [
    "One core runs on both sides. Two copies of the core could give two answers.",
    "All 483 tests pass. Each package uses strict TypeScript.",
  ],
};

// ---------------------------------------------------------------- 10 pol: two trees
const node = (x, y, w, c, s, o = {}) => rect(x, y, w, 40, { c, fo: 0.1, r: 8, dash: o.dash }) + t(x + w / 2, y + 26, s, { c, size: 15, mono: o.mono });
const trees = {
  chap: "10 pol",
  kick: "10 · pol",
  status: "built",
  title: "Two plugin trees, one bridge",
  fig: svg(
    1140,
    420,
    rect(10, 10, 500, 300, { c: C.host, fo: 0.03, dash: "7 6" }) +
      t(260, 42, "host: a Cordis tree", { c: C.host, size: 18 }) +
      node(170, 70, 180, C.host, "root") +
      node(130, 140, 260, C.svc, "plugin: stt provider") +
      node(80, 210, 360, C.svc, "ctx.svc.provide(city, provider)", { mono: true }) +
      arrow(260, 114, 260, 136, { c: C.host }) +
      arrow(260, 184, 260, 206, { c: C.svc }) +
      node(160, 262, 200, C.svc, "zu-svc lists stt", { mono: true }) +
      arrow(260, 254, 260, 258, { c: C.svc, head: false }) +
      rect(630, 10, 500, 300, { c: C.person, fo: 0.03, dash: "7 6" }) +
      t(880, 42, "device: a Cordis tree", { c: C.person, size: 18 }) +
      node(790, 70, 180, C.person, "root") +
      node(760, 140, 240, C.person, "HostLink", { mono: true }) +
      node(760, 210, 240, C.svc, "service svc.stt", { mono: true }) +
      node(720, 262, 320, C.plugin, "plugin: notes, inject [svc.stt]") +
      arrow(880, 114, 880, 136, { c: C.person }) +
      arrow(880, 184, 880, 206, { c: C.svc }) +
      arrow(880, 254, 880, 258, { c: C.svc, head: false }) +
      curve("M364,282 C 520,282 560,160 756,160", { c: C.white }) +
      t(570, 270, "reads the list,", { c: C.ink, size: 15 }) +
      t(570, 290, "adds and drops", { c: C.ink, size: 15 }) +
      t(570, 360, "Unload the provider  →  stt leaves the list  →  svc.stt goes away  →  the notes plugin stops", {
        c: C.dim,
        size: 16,
      }),
  ),
  note: ["A plugin starts when each service that it injects is present. It stops when one of them goes away."],
};

// ---------------------------------------------------------------- 10 pol: two rings
const rings = {
  chap: "10 pol",
  kick: "10 · pol",
  status: "decided",
  title: "Two rings of trust",
  fig: svg(
    1140,
    430,
    rect(20, 10, 560, 360, { c: C.person, fo: 0.03 }) +
      t(300, 42, "the main page (device)", { c: C.person, size: 18 }) +
      box(50, 70, 240, 120, { c: C.plugin, title: "inner ring", sub: ["ships with pol", "pinned by CID", "gets the real context"], ts: 18, ss: 14 }) +
      box(310, 70, 240, 120, { c: C.ink, title: "the runner", sub: ["gets each call", "checks the pass", "of the plugin"], ts: 18, ss: 14 }) +
      box(50, 215, 240, 130, { c: C.ink, title: "the shell", sub: ["draws the slots", "with its own parts"], ts: 18, ss: 14 }) +
      rect(310, 215, 240, 130, { c: C.ink, fo: 0.04, dash: "5 4" }) +
      t(430, 241, "a slot", { c: C.ink, size: 16 }) +
      rect(330, 257, 200, 70, { c: C.plugin, fo: 0.12, r: 8 }) +
      t(430, 289, "a card, drawn", { c: C.plugin, size: 15 }) +
      t(430, 311, "by the shell", { c: C.plugin, size: 15 }) +
      arrow(294, 280, 326, 280, { c: C.ink }) +
      rect(680, 40, 440, 330, { c: C.risk, dash: "8 6", fo: 0.02, r: 14 }) +
      t(900, 72, "iframe · opaque origin · allow-scripts", { c: C.risk, size: 16 }) +
      box(720, 96, 360, 250, {
        c: C.plugin,
        dash: "6 5",
        title: "outer ring",
        sub: ["a plugin from the workshop", "gets a facade context:", "only the services in its inject"],
        ts: 19,
        ss: 15,
      }) +
      arrow(716, 130, 554, 130, { c: C.white }) +
      t(635, 118, "postMessage:", { c: C.white, size: 14 }) +
      t(635, 152, "a call", { c: C.white, size: 14 }) +
      arrow(716, 292, 554, 292, { c: C.plugin, dash: "6 5" }) +
      t(635, 280, "data only", { c: C.plugin, size: 14 }) +
      t(570, 410, "The host code of a third party runs as an outside provider. The host forwards calls to it.", {
        c: C.dim,
        size: 16,
        it: true,
      }),
  ),
  note: ["A plugin from the workshop never runs in the main page. In a slot, it gives data, and the shell draws it."],
};

// ---------------------------------------------------------------- 10 pol: secrets and AI
const secrets = {
  chap: "10 pol",
  kick: "10 · pol",
  status: "decided",
  title: "Plugins use keys. They never see them.",
  fig: svg(
    1140,
    420,
    rect(10, 10, 560, 400, { c: C.person, fo: 0.03 }) +
      t(290, 42, "device", { c: C.person, size: 18 }) +
      box(40, 64, 500, 90, { c: C.person, title: "variables, encrypted, on this device only", sub: ["API_KEY = ••••••••", "MODEL_URL = http://localhost:11434"], ts: 16, ss: 15, mono: true }) +
      box(40, 190, 230, 90, { c: C.plugin, title: "plugin", sub: ["asks with the name:", "$API_KEY"], ts: 17, ss: 15 }) +
      box(310, 190, 230, 90, { c: C.ink, title: "kernel, at the exit", sub: ["puts in the value"], ts: 17, ss: 15 }) +
      arrow(274, 235, 306, 235, { c: C.white }) +
      arrow(425, 284, 300, 350, { c: C.city }) +
      arrow(425, 284, 520, 350, { c: C.risk }) +
      tick(160, 372, C.city, 0.8) +
      t(180, 377, "the allowed address", { c: C.ink, size: 15, a: "start" }) +
      cross(420, 372, C.risk, 0.7) +
      t(436, 377, "any other address", { c: C.ink, size: 15, a: "start" }) +
      t(860, 42, "AI is a service", { c: C.svc, size: 18 }) +
      chip(860, 86, "plugin: needs a language model", { c: C.plugin, size: 15 }) +
      arrow(860, 104, 860, 136, { c: C.svc }) +
      t(860, 160, "The person chooses who does the work:", { c: C.ink, size: 16 }) +
      [
        ["the host of the city (default)", C.host],
        ["a local AI program", C.svc],
        ["a model in the browser", C.svc],
        ["their own cloud key", C.svc],
      ]
        .map(([s, c], i) => chip(860, 204 + i * 48, s, { c, size: 15 }))
        .join(""),
  ),
  note: ["Secrets stay on the device. They do not go into records, and they do not go through the host."],
};

// ---------------------------------------------------------------- 10 pol: workshop
const card = (x, y, name, by, id, c = C.plugin) =>
  rect(x, y, 200, 76, { c, fo: 0.08, r: 8 }) +
  t(x + 100, y + 26, name, { c, size: 17 }) +
  t(x + 100, y + 46, by, { c: C.dim, size: 14 }) +
  t(x + 100, y + 66, id, { c: C.mute, size: 13, mono: true });
const workshop = {
  chap: "10 pol",
  kick: "10 · pol",
  status: "decided",
  title: "The workshop",
  fig: svg(
    1140,
    420,
    rect(10, 10, 520, 290, { c: C.city, fo: 0.03 }) +
      t(270, 42, "the workshop of city A", { c: C.city, size: 18 }) +
      card(40, 64, "notes", "by alice", "id 7c2e…") +
      card(290, 64, "notes", "by bob", "id a91f…") +
      lines(40, 186, ["Each resident can publish. There is no review.", "Coordinators can unlist a plugin,", "and set the default installs."], {
        c: C.ink,
        size: 16,
        a: "start",
        lh: 26,
      }) +
      rect(610, 10, 520, 290, { c: C.city, fo: 0.02, dash: "7 6" }) +
      t(870, 42, "the workshop of city B", { c: C.city, size: 18 }) +
      card(640, 64, "radio", "by a resident of B", "id 3d0b…") +
      card(890, 64, "maps", "by a resident of B", "id e58c…") +
      arrow(534, 120, 606, 120, { c: C.person }) +
      t(570, 108, "switch", { c: C.person, size: 14 }) +
      t(870, 196, "A person in city A can install", { c: C.ink, size: 16 }) +
      t(870, 222, "from the workshop of city B.", { c: C.ink, size: 16 }) +
      t(570, 360, "plugin ID = hash( publisher DID + short name )", { size: 24, mono: true }) +
      t(570, 396, "Two publishers can use the same short name. Their IDs are different.", { c: C.dim, size: 16, it: true }),
  ),
  note: ["Only residents publish in the workshop of their city. Upgrades of a plugin come from its publisher."],
};

// ---------------------------------------------------------------- 11 status
const rows = [
  ["Data", [["data model", 1], ["cryptography", 1], ["record", 1], ["path", 1]]],
  ["Sync", [["sync", 1], ["query", 1], ["blob", 1]]],
  ["Net", [["retrieval", 1], ["new records (zu-live)", 1], ["relay", 1]]],
  ["Auth", [["did, did:zu", 1], ["map", 1], ["login", 1], ["auth", 1], ["city", 0], ["cap", 0]]],
  ["App", [["svc", 1], ["plugin rings, workshop, secrets", 0]]],
];
const statusFig = (() => {
  let s = "";
  const col = (x, y0, groups) => {
    let y = y0;
    s += t(x + 330, y - 34, "Zu", { c: C.dim, size: 15 }) + t(x + 400, y - 34, "pol", { c: C.dim, size: 15 });
    for (const [lane, mods] of groups) {
      s += t(x, y, lane, { c: C.mute, size: 15, a: "start", ls: "0.12em" });
      for (const [m, built] of mods) {
        const spec = !m.startsWith("plugin");
        s += t(x + 70, y, m, { c: C.ink, size: 17, a: "start" });
        s += spec ? dot(x + 330, y - 5, 7, C.dim, false) : t(x + 330, y, "—", { c: C.mute, size: 15 });
        s += dot(x + 400, y - 5, 7, C.host, !!built);
        y += 30;
      }
      y += 12;
    }
  };
  col(40, 60, rows.slice(0, 3));
  col(620, 60, rows.slice(3));
  s += dot(660, 362, 7, C.dim, false) + t(676, 367, "a draft specification", { c: C.dim, size: 15, a: "start" });
  s += dot(660, 392, 7, C.host, true) + t(676, 397, "built in pol", { c: C.dim, size: 15, a: "start" });
  s += dot(860, 392, 7, C.host, false) + t(876, 397, "not built yet", { c: C.dim, size: 15, a: "start" });
  return svg(1140, 410, s);
})();
const status = {
  chap: "11 Status",
  kick: "11 · Status",
  title: "Where we are",
  fig: statusFig,
  note: [
    "Each specification is a draft, with its open questions at its end.",
    "Zu is at v0.3.8. The city and cap drafts are not released yet.",
  ],
};

// ---------------------------------------------------------------- 11 open and where to read
const open = [
  ["data that is not public", "Today a host keeps bodies in clear."],
  ["data between cities", "This design has started."],
  ["peer to peer between cities", "Room is kept for iroh relays."],
  ["city keys held by several signers", ""],
  ["a fingerprint that a writer cannot defeat", ""],
  ["how the body of a type is defined", ""],
  ["export and move the data of a person", ""],
  ["a shared index on a host", ""],
];
let oy = 74;
const openFig = svg(
  560,
  470,
  t(0, 28, "Not designed yet", { size: 22, a: "start" }) +
    open
      .map(([s, sub]) => {
        const y = oy;
        oy += sub ? 64 : 42;
        return (
          dot(12, y - 7, 7, C.risk, false) +
          t(34, y, s, { c: C.ink, size: 20, a: "start" }) +
          (sub ? t(34, y + 25, sub, { c: C.mute, size: 16, a: "start", it: true }) : "")
        );
      })
      .join(""),
);
const read = {
  type: "split",
  chap: "11 Status",
  kick: "11 · Status",
  title: "Open questions, and where to read",
  cols: "1.05fr 1fr",
  fig: openFig,
  text: `
  <p style="font-size:22px; color:#fff">Where to read</p>
  <ul style="--dot:var(--white)">
    <li><code>github.com/zuchiangmai/zu</code>: the specifications, <code>specs/</code>, and the changes, <code>CHANGELOG.md</code>.</li>
    <li><code>github.com/zuchiangmai/pre-pol</code>: the software, <code>packages/</code>, and the test data, <code>vectors/</code>.</li>
    <li><code>plc.zuzalu.ink</code>: the did:zu directory.</li>
  </ul>
  <p style="font-size:22px; color:#fff; margin-top:14px">Built on</p>
  <p class="small">Zu uses DASL (DRISL, CID, RASL), the did:plc method v0.3.0, Ed25519 (RFC 8032), Negentropy v1 and WebCrypto. pol uses Cordis to load plugins.</p>`,
};

export default [fingerprints, loop, sameDevice, otherDevice, roles, chain, votes, call, pass, packages, trees, rings, secrets, workshop, status, read];
