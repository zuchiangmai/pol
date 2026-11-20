// The one set of made-up data 水钟's screens are drawn with, before the view
// was rewritten (V0.2's view, packages/ui/src/views/clock) and after
// (src/client): each screen's HTML is kept in this folder, and the rewritten
// view must draw the same. A page opening is given as the browser's raw
// measures; the tests sum each one up as the clock does. Times are UTC; the
// tests run with TZ=UTC and the source words (zh-Hans).

export const AT = Date.UTC(2026, 10, 18, 4);

/** A page opening as the browser measured it: `desk` ms to the desktop, `net` bytes over the network for each request. */
export function rawOpening(at: number, desk: number, net: number) {
  return {
    at,
    path: "/",
    nav: {
      type: "navigate",
      proto: "h2",
      worker: false,
      connectStart: 5,
      connectEnd: 40,
      requestStart: 41,
      responseStart: 90,
      responseEnd: 120,
    },
    paints: [["first-paint", 150]],
    marks: { landing: 130, desk, landed: desk + 90 },
    res: [
      { path: "/assets/main-abcdefgh.js", type: "script", start: 125, headers: 160, end: 300, transfer: net, body: 40_000 },
      { path: "/assets/index-abcdefgh.css", type: "link", start: 126, headers: 150, end: 200, transfer: net, body: 8_000 },
      {
        path: "/.well-known/zu-diff?since=0",
        type: "fetch",
        start: desk + 8,
        headers: desk + 28,
        end: desk + 48,
        transfer: 2048,
        body: 2000,
      },
    ],
    tasks: [[200, 80]],
    env: {
      lang: "zh-CN",
      cores: 8,
      memory: 8,
      screen: [390, 844, 3],
      net: { type: "4g", rtt: 50, down: 10, save: false },
      ua: "Test Browser 1.0",
      visits: 3,
      build: "0.1.0-test",
      usage: 1_048_576,
      quota: 104_857_600,
    },
  };
}

/** A network test as the clock keeps one. */
export function probe(at: number, rtt: number, rate: number) {
  return {
    v: 1,
    kind: "probe",
    at,
    rtt,
    html: { ms: 30, bytes: 2048 },
    wave: { ms: 200, bytes: 409_600, n: 3, groups: { script: 400_000, style: 9_600 } },
    board: { ms: 50, bytes: 1024 },
    rate,
    env: { net: { type: "4g", rtt: 50, down: 10, save: false }, visits: 3, build: "0.1.0-test", usage: null, quota: null },
  };
}

/** Three openings (a cold one over the network, two warm from this device) and two network tests. */
export const OPENINGS = [rawOpening(AT - 7_200_000, 1840, 40_960), rawOpening(AT - 3_600_000, 640, 0), rawOpening(AT, 812, 0)];
export const PROBES = [probe(AT - 1_800_000, 42, 2000), probe(AT + 60_000, 38, 512)];
