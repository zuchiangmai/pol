// Pages 1–16: cover, legend, goal, the map, identity, records, host.
import { arrow, box, brace, C, chip, cross, curve, cyl, dot, lines, rect, svg, t, tick, tw } from "./lib.mjs";

const mono = { mono: true };

// ---------------------------------------------------------------- cover
const cover = {
  type: "cover",
  html: `
  <div class="kick">Architecture and design · for partners</div>
  <h1>Zu and pol</h1>
  ${'<UL:Zu and pol:84>'}
  <div class="sub">The protocol, the software, and how they fit together</div>
  <div style="margin-top:44px">${svg(
    1000,
    190,
    rect(0, 50, 200, 90, { c: C.person }) +
      t(100, 92, "device", { c: C.person, size: 24 }) +
      t(100, 118, "the page of a person", { c: C.dim, size: 14 }) +
      rect(370, 8, 260, 174, { c: C.city, dash: "6 6", fo: 0.03 }) +
      t(500, 34, "city", { c: C.city, size: 16 }) +
      rect(400, 55, 200, 90, { c: C.host }) +
      t(500, 97, "host", { c: C.host, size: 24 }) +
      t(500, 123, "keeps records", { c: C.dim, size: 14 }) +
      rect(800, 50, 200, 90, { c: C.dir }) +
      t(900, 92, "directory", { c: C.dir, size: 24 }) +
      t(900, 118, "keeps DID logs", { c: C.dim, size: 14 }) +
      arrow(206, 95, 394, 95, { start: true }) +
      rect(287, 83, 24, 24, { c: C.record, fo: 0.35, r: 4 }) +
      arrow(606, 100, 794, 100),
    'width="1000" height="190"',
  )}</div>
  <div class="meta">November 2026 · Zu v0.3.8, draft · pol V0.3.0, in development</div>`,
};

// ---------------------------------------------------------------- legend
const colours = [
  [C.person, "a person, a DID, a key"],
  [C.record, "a record"],
  [C.host, "a host"],
  [C.city, "a city"],
  [C.dir, "the directory"],
  [C.svc, "a service, a call"],
  [C.plugin, "a plugin, an application"],
  [C.risk, "a trust boundary, a risk"],
];
const legendFig = svg(
  520,
  470,
  colours.map(([c, s], i) => dot(22, 26 + i * 42, 10, c) + t(50, 32 + i * 42, s, { c, size: 20, a: "start" })).join("") +
    arrow(12, 378, 110, 378, { c: C.ink }) +
    t(130, 384, "sends, or refers to", { c: C.ink, size: 17, a: "start" }) +
    arrow(12, 414, 110, 414, { c: C.ink, dash: "7 6" }) +
    t(130, 420, "optional, or not built yet", { c: C.ink, size: 17, a: "start" }) +
    rect(12, 438, 98, 26, { c: C.risk, dash: "6 5", fo: 0, r: 6 }) +
    t(130, 457, "a trust boundary", { c: C.ink, size: 17, a: "start" }),
);
const words = [
  ["person", "a human who uses pol."],
  ["device", "the page of a person, on a phone or a computer."],
  ["DID", "the permanent identifier of a person, a city or a host."],
  ["handle", "a name that people can read, such as alice.4seas.example."],
  ["signing key", "the Ed25519 key that signs records."],
  ["rotation key", "the key that changes a DID document."],
  ["record", "one signed item of data."],
  ["host", "the computer that keeps records and runs a city."],
  ["city", "a community with a DID of its own."],
  ["directory", "the public log of all did:zu DIDs."],
  ["service", "work that a host does for applications."],
  ["pass", "a record that lets a key call services."],
  ["plugin", "code that adds a function to pol."],
];
const legend = {
  type: "split",
  cols: "0.82fr 1.18fr",
  kick: "How to read this document",
  title: "Colours and words",
  fig: legendFig,
  text: `<dl class="defs">${words.map(([w, d]) => `<dt>${w}</dt><dd>${d}</dd>`).join("")}</dl>
  <p class="small">One word has one meaning in this document.</p>`,
};

// ---------------------------------------------------------------- 1 goal
const goalFig = svg(
  600,
  440,
  `<circle cx="200" cy="230" r="130" fill="${C.person}" fill-opacity="0.07" stroke="${C.person}" stroke-width="2.5"/>` +
    t(200, 82, "the authority", { c: C.hi, size: 19 }) +
    t(200, 160, "device", { c: C.person, size: 24 }) +
    [0, 1, 2].map((i) => rect(150 + i * 8, 190 + i * 22, 84, 34, { c: C.record, fo: 0.18, r: 6 })).join("") +
    t(196, 300, "the data, the keys", { c: C.dim, size: 15 }) +
    [70, 200, 330]
      .map(
        (y) =>
          rect(440, y - 32, 140, 64, { c: C.host }) +
          t(510, y + 7, "host", { c: C.host, size: 20 }) +
          arrow(336, 230 + (y - 200) * 0.55, 434, y, { c: C.dim, start: true }),
      )
      .join("") +
    t(510, 22, "sync points", { c: C.dim, size: 16 }),
);
const goal = {
  type: "split",
  chap: "1 Goal",
  kick: "1 · Goal",
  title: "The goal",
  fig: goalFig,
  text: `
  <p class="q">People and data last longer than any middleman.</p>
  <p class="q">The authority over data is on the device of the person. Community hosts act as sync points: self-hosted, peer to peer, end-to-end encrypted.</p>
  <p class="q">Freedom and equality are necessary conditions of the design.</p>
  <p class="small">The project lead set this direction. Chapter 11 shows the parts that v0.3 does not do yet.</p>`,
};

// ---------------------------------------------------------------- 2 map: three roles
const roles = {
  chap: "2 The map",
  kick: "2 · The map",
  title: "Three roles",
  fig: svg(
    1140,
    360,
    box(40, 120, 260, 220, {
      c: C.person,
      title: "device",
      sub: ["holds the signing key", "signs records", "keeps a local copy", "runs plugins"],
    }) +
      box(440, 120, 260, 220, {
        c: C.host,
        title: "host",
        sub: ["keeps records and files", "answers queries", "orders the city chain", "runs services"],
      }) +
      box(840, 120, 260, 220, {
        c: C.dir,
        title: "directory",
        sub: ["keeps the did:zu logs", "plc.zuzalu.ink", "cannot forge an operation"],
      }) +
      arrow(306, 230, 434, 230, { start: true }) +
      t(370, 218, "records", { c: C.record, size: 16 }) +
      t(370, 256, "files", { c: C.dim, size: 15 }) +
      arrow(706, 230, 834, 230) +
      t(770, 218, "resolve", { c: C.dim, size: 16 }) +
      t(770, 256, "DIDs", { c: C.dim, size: 15 }) +
      curve("M170,114 C 300,30 840,30 970,114", { c: C.person }) +
      t(570, 36, "create and update the DID", { c: C.person, size: 17 }),
  ),
  note: [
    "No role trusts another role for the content of a record.",
    "Each role checks each record itself.",
  ],
};

// ---------------------------------------------------------------- 2 map: five lanes
const lanes = [
  ["Data", "One machine is enough.", ["data model", "cryptography", "record", "path", ["blob: keeping"]]],
  ["Sync", "Two copies are necessary.", ["sync", "query", ["record: delivering"], "blob"]],
  ["Net", "Two parties must reach each other.", ["retrieval", ["sync: new records"], ["login: relay"]]],
  ["Auth", "Someone must decide.", ["did", "did:zu", "map", "login", "auth", "city", "cap", ["blob: limits"]]],
  ["App", "Applications must agree.", [["path: type syntax"], "svc"]],
];
const laneFig = svg(
  1150,
  430,
  lanes
    .map(([name, test, mods], i) => {
      const x = i * 230;
      const cx = x + 107;
      let s = rect(x, 0, 214, 430, { c: C.faint, fo: 0.05, r: 10, sw: 1.5 });
      s += t(cx, 40, name, { size: 28 });
      s += lines(cx, 70, test.length > 22 ? [test.slice(0, test.lastIndexOf(" ", 22)), test.slice(test.lastIndexOf(" ", 22) + 1)] : [test], {
        c: C.dim,
        size: 15,
        it: true,
        lh: 19,
      });
      mods.forEach((m, j) => {
        const sec = Array.isArray(m);
        s += chip(cx, 128 + j * 37, sec ? m[0] : m, { c: sec ? C.mute : C.ink, dash: sec ? "5 4" : undefined, size: 15 });
      });
      return s;
    })
    .join(""),
);
const fiveLanes = {
  chap: "2 The map",
  kick: "2 · The map",
  title: "Five lanes",
  fig: laneFig,
  note: [
    "Each lane holds one kind of problem.",
    "Remove one condition of the real world, and the problems of that lane do not occur.",
    "Dashed: a section of a module from another lane.",
  ],
};

// ---------------------------------------------------------------- 2 map: protocol, software, applications
const layers = {
  chap: "2 The map",
  kick: "2 · The map",
  title: "Protocol, software, applications",
  fig: svg(
    1140,
    400,
    box(150, 10, 760, 90, { c: C.plugin, title: "plugins and applications", sub: ["anyone can write one · a city or a person loads it"] }) +
      box(150, 155, 760, 90, {
        c: C.ink,
        title: "pol",
        sub: ["one implementation of Zu · TypeScript · github.com/zuchiangmai/pre-pol"],
      }) +
      box(150, 300, 760, 90, {
        c: C.white,
        title: "Zu",
        sub: ["the protocol · 16 specifications · test vectors · github.com/zuchiangmai/zu"],
      }) +
      box(960, 155, 170, 90, { c: C.mute, dash: "7 6", title: "other", sub: ["implementations"], ts: 19 }) +
      arrow(530, 104, 530, 151) +
      t(546, 134, "run on", { c: C.dim, size: 16, a: "start" }) +
      arrow(530, 249, 530, 296) +
      t(546, 279, "implements", { c: C.dim, size: 16, a: "start" }) +
      arrow(1045, 249, 920, 330, { c: C.mute, dash: "7 6" }) +
      t(1000, 312, "implement", { c: C.mute, size: 16, a: "start" }),
  ),
  note: ["Zu is the protocol. pol is one implementation of it.", "Other software can implement Zu from the specifications alone."],
};

// ---------------------------------------------------------------- 3 identity: DID and keys
const didDoc = [
  ["alsoKnownAs", C.person],
  ["  zu://alice.4seas.example", C.ink],
  ["verificationMethod", C.person],
  ["  #zu-3xk2q7pa  Ed25519", C.ink, "phone"],
  ["  #zu-m4v8d2rt  Ed25519", C.ink, "laptop"],
  ["  #zu-h7w5c3ne  Ed25519", C.ink, "city B site"],
];
const keys = {
  chap: "3 Identity",
  kick: "3 · Identity",
  title: "A DID and two kinds of keys",
  fig: svg(
    1140,
    410,
    chip(570, 26, "did:zu:ewvi7nxzyoun6zhxrhs64oiz", { c: C.person, mono: true, size: 17 }) +
      arrow(570, 46, 570, 86, { c: C.person }) +
      rect(340, 92, 460, 300, { c: C.person }) +
      t(570, 128, "DID document", { c: C.person, size: 21 }) +
      t(570, 152, "public", { c: C.dim, size: 14, it: true }) +
      didDoc
        .map(
          ([s, c, note], i) =>
            t(372, 196 + i * 30, s.replace(/^ {2}/, "    "), { c, size: 15.5, a: "start", mono: true }) +
            (note ? t(770, 196 + i * 30, note, { c: C.mute, size: 14, a: "end", it: true }) : ""),
        )
        .join("") +
      box(20, 120, 270, 250, {
        c: C.person,
        dash: "7 5",
        title: "rotation keys",
        sub: ["P-256 or secp256k1", "change the DID document", "not in the document", "kept in a password manager", "never given to another origin"],
      }) +
      box(850, 120, 270, 250, {
        c: C.person,
        title: "signing keys",
        sub: ["Ed25519", "sign records and statements", "one per device or web origin", "listed in the document", "handed over at login"],
      }) +
      arrow(294, 245, 336, 245, { c: C.person }) +
      arrow(804, 245, 846, 245, { c: C.person }),
  ),
  note: ["The DID does not change. The keys can change.", "A rotation key adds and removes signing keys."],
};

// ---------------------------------------------------------------- 3 identity: handles
const handles = {
  chap: "3 Identity",
  kick: "3 · Identity",
  title: "A handle must point both ways",
  fig: svg(
    1140,
    390,
    box(60, 145, 320, 100, { c: C.person, title: "alice.4seas.example", sub: ["handle"], ts: 22 }) +
      box(760, 145, 320, 100, { c: C.person, title: "did:zu:ewvi7…", sub: ["DID"], ts: 22 }) +
      curve("M760,165 C 640,62 500,62 384,165", { c: C.person }) +
      t(570, 30, "1  The DID document claims the handle", { size: 18 }) +
      t(570, 54, "alsoKnownAs: zu://alice.4seas.example", { c: C.dim, size: 14.5, mono: true }) +
      curve("M380,225 C 500,328 640,328 756,225", { c: C.person }) +
      t(570, 346, "2  The domain of the handle confirms the DID", { size: 18 }) +
      t(570, 370, "GET /.well-known/zu-did   or   DNS TXT _zu.alice.4seas.example", { c: C.dim, size: 14.5, mono: true }) +
      tick(520, 200, C.city, 1.3) +
      t(590, 206, "valid", { c: C.city, size: 20 }),
  ),
  note: [
    "A handle is valid only when both arrows exist.",
    "Software checks both directions itself. The directory does not check handles.",
  ],
};

// ---------------------------------------------------------------- 3 identity: directory
const op = (x, title, sub) => box(x, 20, 250, 96, { c: C.dir, title, sub, ts: 20, ss: 14 });
const directory = {
  chap: "3 Identity",
  kick: "3 · Identity",
  title: "The directory keeps a public log",
  fig: svg(
    1140,
    420,
    op(40, "genesis", ["signed by a rotation key"]) +
      op(445, "operation 2", ["signed by a rotation key", "prev: hash of genesis"]) +
      op(850, "operation 3", ["signed by a rotation key", "prev: hash of operation 2"]) +
      arrow(441, 68, 294, 68, { c: C.dir }) +
      arrow(846, 68, 699, 68, { c: C.dir }) +
      brace(40, 290, 130, "", C.person) +
      t(165, 176, "the DID: 24 base32 characters", { c: C.person, size: 15 }) +
      t(165, 196, "of the SHA-256 of the genesis", { c: C.person, size: 15 }) +
      t(250, 262, "The directory can", { size: 20, a: "start" }) +
      ["refuse an operation", "refuse to serve a log", "serve a wrong fork", "see who looks up which DID"]
        .map((s, i) => dot(262, 296 + i * 30, 5, C.dir) + t(280, 302 + i * 30, s, { c: C.ink, size: 17, a: "start" }))
        .join("") +
      t(660, 262, "The directory cannot", { size: 20, a: "start" }) +
      cross(672, 297, C.risk, 0.8) +
      t(690, 302, "forge an operation", { c: C.ink, size: 17, a: "start" }) +
      t(690, 330, "Each operation needs the signature", { c: C.dim, size: 15, a: "start" }) +
      t(690, 350, "of a rotation key that is in effect.", { c: C.dim, size: 15, a: "start" }) +
      t(660, 392, "For 72 hours, a stronger rotation key can undo", { c: C.dim, size: 15, a: "start" }) +
      t(660, 412, "an operation of a weaker one.", { c: C.dim, size: 15, a: "start" }),
  ),
  note: ["pol checks each log that it gets. It does not trust the directory for the content of a log."],
};

// ---------------------------------------------------------------- 4 records: header and body
const fields = [
  ["$type", '"record"', ""],
  ["v", "1", ""],
  ["by", "did:zu:ewvi…", "whose record"],
  ["to", "did:zu:q4cm…", "the city (optional)"],
  ["type", "ev/event", "the type"],
  ["key", "kx7q2m5v4tbn3hpw", "the key"],
  ["at", "1794528000000", "time, in ms"],
  ["prev", "[bafyrei…]", "earlier records"],
  ["body", "bafyrei…", "the CID of the body"],
  ["pub", "z6Mk…", "the signing key"],
  ["sig", "64 bytes", "the signature"],
];
const record = {
  chap: "4 Records",
  kick: "4 · Records",
  title: "A record: a signed header and a body",
  fig: svg(
    1140,
    430,
    rect(60, 4, 600, 420, { c: C.record }) +
      t(360, 40, "header, signed", { c: C.record, size: 21 }) +
      fields
        .map(
          ([f, v, m], i) =>
            t(92, 80 + i * 31, f, { c: C.record, size: 16, a: "start", mono: true }) +
            t(190, 80 + i * 31, v, { c: C.white, size: 16, a: "start", mono: true }) +
            t(400, 80 + i * 31, m, { c: C.dim, size: 15.5, a: "start" }),
        )
        .join("") +
      rect(84, 80 + 8 * 31 - 21, 560, 30, { c: C.hi, fo: 0.06, r: 6, sw: 1.2 }) +
      box(820, 250, 280, 150, {
        c: C.record,
        dash: "7 5",
        title: "body",
        sub: ["the content", "its shape comes from the type", "can refer to files"],
      }) +
      arrow(648, 324, 814, 324, { c: C.hi }) +
      t(731, 310, "CID", { c: C.hi, size: 16 }) +
      t(731, 350, "SHA-256", { c: C.dim, size: 14 }),
  ),
  note: ["Only the header is signed. It refers to the body by its CID.", "You can check a record when you do not have its body."],
};

// ---------------------------------------------------------------- 4 records: signing
const step = (x, title, sub, c = C.record) => box(x, 40, 160, 96, { c, title, sub, ts: 19, ss: 14 });
const checks = [
  "each field is present, with the right type",
  "by, type and key are valid",
  "prev is sorted, with no duplicates",
  "sig is valid under pub (strict Ed25519)",
  "pub is a signing key of by",
  "at is later than each record in prev",
];
const signing = {
  chap: "4 Records",
  kick: "4 · Records",
  title: "Sign once, check anywhere",
  fig: svg(
    1140,
    400,
    step(10, "header", ["no sig field"]) +
      step(240, "bytes", ["DRISL"]) +
      step(470, "sig", ["64 bytes"], C.person) +
      step(700, "header", ["with sig"]) +
      step(930, "record CID", ["names this record"]) +
      arrow(174, 88, 236, 88) +
      t(205, 76, "encode", { c: C.dim, size: 14 }) +
      arrow(404, 88, 466, 88, { c: C.person }) +
      t(435, 76, "Ed25519", { c: C.person, size: 14 }) +
      arrow(634, 88, 696, 88) +
      t(665, 76, "add", { c: C.dim, size: 14 }) +
      arrow(864, 88, 926, 88) +
      t(895, 76, "SHA-256", { c: C.dim, size: 14 }) +
      t(570, 210, "A record is valid when:", { size: 20 }) +
      checks
        .map((s, i) => {
          const x = i < 3 ? 140 : 610;
          const y = 258 + (i % 3) * 40;
          return tick(x, y - 5, C.city, 0.9) + t(x + 20, y, s, { c: C.ink, size: 17, a: "start" });
        })
        .join(""),
  ),
  note: ["Any party that holds a record can check it.", "Strict Ed25519 rules give the same answer in each implementation."],
};

// ---------------------------------------------------------------- 4 records: path
const U = 26;
const cw = U * 0.61;
const ux = (n) => 84 + n * cw;
const path = {
  chap: "4 Records",
  kick: "4 · Records",
  title: "The address of a record",
  fig: svg(
    1140,
    370,
    t(
      84,
      100,
      [
        ["zu://", C.white],
        ["did:zu:ewvi7nxzyoun6zhxrhs64oiz", C.person],
        ["/", C.white],
        ["ev/event", C.plugin],
        ["/", C.white],
        ["kx7q2m5v4tbn3hpw", C.record],
      ],
      { size: U, a: "start", mono: true },
    ) +
      brace(ux(5), ux(35), 118, "individual: the DID", C.person, 16) +
      brace(ux(36), ux(44), 118, "type", C.plugin, 16) +
      t((ux(36) + ux(44)) / 2, 182, "class / kind", { c: C.plugin, size: 14 }) +
      brace(ux(45), ux(61), 118, "key", C.record, 16) +
      t(570, 275, "zu://alice.4seas.example/ev/event/kx7q2m5v4tbn3hpw", { size: 21, mono: true, c: C.ink }) +
      t(570, 308, "The same record, when the handle is valid. Not durable: a handle can change.", {
        c: C.dim,
        size: 16,
        it: true,
      }),
  ),
  note: [
    "A path names a place. The CID names one exact record.",
    "A strong reference gives both. The city in <code>to</code> is not part of the path.",
  ],
};

// ---------------------------------------------------------------- 4 records: which is current
const rec = (x, y, label, state) => {
  const c = C.record;
  const s =
    state === "cur"
      ? rect(x - 34, y - 24, 68, 48, { c, fo: 0.4, sw: 3, r: 8 })
      : state === "alt"
        ? rect(x - 34, y - 24, 68, 48, { c, fo: 0.12, sw: 2.5, r: 8, dash: "5 4" })
        : rect(x - 34, y - 24, 68, 48, { c: "#7a6d22", fo: 0.1, sw: 2, r: 8 });
  return s + t(x, y + 7, label, { c: state === "old" ? "#9a8a2a" : C.white, size: 20 });
};
const fr = (x0, title) => t(x0 + 180, 28, title, { size: 19 });
const current = {
  chap: "4 Records",
  kick: "4 · Records",
  title: "Which record is current?",
  fig: svg(
    1140,
    410,
    fr(0, "1  one device") +
      fr(390, "2  two devices, offline") +
      fr(780, "3  the next write") +
      `<line x1="375" y1="10" x2="375" y2="360" stroke="#333" stroke-dasharray="4 6"/>` +
      `<line x1="765" y1="10" x2="765" y2="360" stroke="#333" stroke-dasharray="4 6"/>` +
      // frame 1
      rec(90, 200, "A", "old") +
      rec(270, 200, "B", "cur") +
      arrow(234, 200, 128, 200, { c: C.dim }) +
      t(180, 300, "B follows A.", { c: C.dim, size: 16 }) +
      t(180, 322, "B is current.", { c: C.dim, size: 16 }) +
      // frame 2
      rec(450, 200, "B", "old") +
      rec(650, 120, "C1", "alt") +
      rec(650, 280, "C2", "cur") +
      arrow(614, 132, 488, 188, { c: C.dim }) +
      arrow(614, 268, 488, 212, { c: C.dim }) +
      t(705, 126, "phone", { c: C.mute, size: 14, a: "start", it: true }) +
      t(705, 286, "laptop", { c: C.mute, size: 14, a: "start", it: true }) +
      t(570, 342, "Both are current. The path shows", { c: C.dim, size: 16 }) +
      t(570, 364, "the greater at, then the greater CID.", { c: C.dim, size: 16 }) +
      // frame 3
      rec(830, 120, "C1", "old") +
      rec(830, 280, "C2", "old") +
      rec(1060, 200, "D", "cur") +
      arrow(1024, 188, 868, 132, { c: C.dim }) +
      arrow(1024, 212, 868, 268, { c: C.dim }) +
      t(960, 342, "D lists both in prev.", { c: C.dim, size: 16 }) +
      t(960, 364, "D is current.", { c: C.dim, size: 16 }) +
      arrow(440, 400, 400, 400, { c: C.dim }) +
      t(450, 405, "lists in prev", { c: C.dim, size: 14, a: "start" }) +
      rect(600, 389, 30, 22, { c: C.record, fo: 0.4, sw: 3, r: 5 }) +
      t(640, 405, "current", { c: C.dim, size: 14, a: "start" }),
  ),
  note: [
    "<code>prev</code> orders records without a clock. Time decides only between concurrent records.",
    "A record with <code>body: null</code> removes the record at its path.",
  ],
};

// ---------------------------------------------------------------- 5 host: endpoints
const eps = [
  ["Sync", "GET", "zu-recs?by=&type=…", C.record, "records, as signed headers"],
  ["", "POST", "zu-recs", C.record, "records delivered to the host"],
  ["", "PUT", "zu-blob/<cid>", C.record, "a file that a record refers to"],
  ["", "POST", "zu-diff", C.white, "one message of a comparison"],
  ["Net", "GET", "rasl/<cid>", C.record, "content, by its CID"],
  ["", "GET", "zu-live", C.white, "events that tell of new records"],
  ["", "POST", "zu-relay/<room>", C.person, "leave a sealed key for another device"],
  ["", "GET", "zu-relay/<room>", C.person, "pick the sealed key up"],
  ["Auth", "GET", "zu-did", C.person, "the DID that the domain of a handle confirms"],
  ["", "GET", "zu-login", C.person, "the page that hands over a signing key"],
  ["App", "GET", "zu-svc", C.svc, "the services that the host has loaded"],
  ["", "POST", "zu-svc/<service>/<call>", C.svc, "a call to one of them"],
];
let ey = 64;
const epRows = eps
  .map(([lane, m, p, c, mean]) => {
    if (lane && lane !== "Sync") ey += 12;
    const y = ey;
    ey += 30;
    return (
      (lane ? t(40, y, lane, { c: C.mute, size: 15, a: "start", ls: "0.12em" }) : "") +
      t(130, y, m, { c: m === "GET" ? C.dim : C.white, size: 15, a: "start", mono: true }) +
      t(200, y, p, { c, size: 16.5, a: "start", mono: true }) +
      t(560, y, mean, { c: C.ink, size: 17, a: "start" })
    );
  })
  .join("");
const endpoints = {
  chap: "5 Host",
  kick: "5 · Host",
  title: "What a host answers",
  fig: svg(1000, 460, t(200, 26, "https://<host>/.well-known/", { c: C.mute, size: 16, a: "start", mono: true }) + epRows),
  note: [
    "Delivery and queries need no login, because each record proves itself.",
    "A host asks for a signed statement only where it must know who asks.",
  ],
};

// ---------------------------------------------------------------- 5 host: deliver
const statWords = [
  ["ok", "holds it, needs nothing more"],
  ["want", "holds the header, wants the body"],
  ["bad", "the record is not valid"],
  ["big", "larger than the host accepts"],
  ["full", "the allowance is used up"],
  ["deny", "the host does not accept it"],
  ["busy", "deliver it again later"],
  ["stale", "city record: sign again on the latest"],
];
const dX = 110;
const hX = 560;
const deliver = {
  chap: "5 Host",
  kick: "5 · Host",
  title: "Deliver a record, then its files",
  fig: svg(
    1140,
    420,
    box(dX - 80, 0, 160, 50, { c: C.person, title: "device", ts: 20 }) +
      box(hX - 80, 0, 160, 50, { c: C.host, title: "host", ts: 20 }) +
      `<line x1="${dX}" y1="52" x2="${dX}" y2="410" stroke="#333" stroke-dasharray="4 6"/>` +
      `<line x1="${hX}" y1="52" x2="${hX}" y2="410" stroke="#333" stroke-dasharray="4 6"/>` +
      arrow(dX, 100, hX - 4, 100, { c: C.white }) +
      t((dX + hX) / 2, 88, "POST zu-recs", { size: 17, mono: true }) +
      t((dX + hX) / 2, 122, "recs: [header]   blocks: { cid: body }", { c: C.dim, size: 14, mono: true }) +
      t(hX - 12, 166, "checks each header, and each body against its CID", { c: C.dim, size: 15, a: "end", it: true }) +
      arrow(hX, 210, dX + 4, 210, { c: C.host }) +
      t((dX + hX) / 2, 198, '200   stat: { cid: "ok" }', { c: C.host, size: 16, mono: true }) +
      arrow(dX, 290, hX - 4, 290, { c: C.white }) +
      t((dX + hX) / 2, 278, "PUT zu-blob/<cid>", { size: 17, mono: true }) +
      t((dX + hX) / 2, 312, "the bytes of the file", { c: C.dim, size: 14 }) +
      arrow(hX, 372, dX + 4, 372, { c: C.host }) +
      t((dX + hX) / 2, 360, "200", { c: C.host, size: 16, mono: true }) +
      t((dX + hX) / 2, 396, "403: no record refers to it · 413: too large", { c: C.dim, size: 14 }) +
      t(780, 40, "The words in stat", { size: 19, a: "start" }) +
      statWords
        .map(
          ([w, m], i) =>
            t(780, 84 + i * 41, w, { c: w === "ok" ? C.host : w === "stale" ? C.city : C.white, size: 16, a: "start", mono: true }) +
            t(850, 84 + i * 41, m, { c: C.ink, size: 16, a: "start" }),
        )
        .join(""),
  ),
  note: [
    "Anyone who holds a signed record can deliver it.",
    "A host keeps a file only while a current record refers to it.",
  ],
};

// ---------------------------------------------------------------- 5 host: queries and stores
const qs = [
  ["by + type + key", "one record"],
  ["by + type", "the records of one person, of one type"],
  ["to + type", "one city, from each person"],
  ["type", "one type, from each person"],
];
const stores = [710, 810, 910, 1010];
const queries = {
  chap: "5 Host",
  kick: "5 · Host",
  title: "Where a query gets its answer",
  fig: svg(
    1140,
    420,
    qs
      .map(([q, m], i) => {
        const y = 60 + i * 95;
        return chip(30, y, q, { c: C.white, mono: true, a: "start", size: 15 }) + t(36, y + 34, m, { c: C.dim, size: 15, a: "start" });
      })
      .join("") +
      rect(640, 20, 480, 390, { c: C.host, dash: "7 6", fo: 0.03 }) +
      t(880, 52, "the disk of a host (pol)", { c: C.host, size: 17 }) +
      t(880, 84, "actors/<2 hex>/<did>/store.sqlite", { c: C.dim, size: 14, mono: true }) +
      stores
        .map((x, i) => cyl(x - 32, 130, 64, 76, C.person) + t(x, 240, ["alice", "bob", "carol", "…"][i], { c: C.person, size: 15 }))
        .join("") +
      rect(664, 108, 444, 150, { c: C.risk, dash: "6 5", fo: 0, r: 10 }) +
      t(886, 282, "these read each store now", { c: C.risk, size: 15 }) +
      rect(700, 316, 360, 70, { c: C.record, fo: 0.05, dash: "5 4" }) +
      t(880, 346, "files", { c: C.record, size: 16 }) +
      t(880, 370, "blobs/<first byte>/<cid>", { c: C.dim, size: 14, mono: true }) +
      arrow(276, 60, 674, 158, { c: C.host }) +
      arrow(222, 155, 674, 180, { c: C.host }) +
      arrow(222, 250, 658, 214, { c: C.risk, dash: "6 5" }) +
      arrow(170, 345, 658, 236, { c: C.risk, dash: "6 5" }),
  ),
  note: [
    "A host answers from headers only. It does not need to know what a body means.",
    "Red: these queries read each store now. A shared index is not designed yet.",
  ],
};

export default [cover, legend, goal, roles, fiveLanes, layers, keys, handles, directory, record, signing, path, current, endpoints, deliver, queries];
