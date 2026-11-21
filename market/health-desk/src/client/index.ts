// 健康服务台's interface plugin, as DeepSeek Harness writes one: it injects
// the slot registry and the model the door provides for the app, and
// registers the desk's page under its name in `main`. What touches the
// browser is here, in `apply`, not in a component (dsh's interface adapter;
// zumind 0160): the health backend (fetch), polling the board while the page
// is open and seen, sealing a result entered by hand to the person's key
// (WebCrypto), the camera, printing, a device's QR code at the city's address
// (which this device keeps in localStorage). The page is given them as
// sources and actions, and draws.
//
// - Whether this person is staff is asked of the backend each time the page
//   opens (when its gate hook is first listened to), as V0.2 asked on each
//   opening; while it is open and the person is staff, the board is fetched
//   every five seconds when the page is seen, and at once when it is seen
//   again. When the page closes, both are forgotten.
// - A request that failed for the network keeps its signature: the same
//   request asked again is sent as it was (the backend answers a signature it
//   saw in the last five minutes as it answered it then); one too old for the
//   backend's clock is signed again.

import { cell, type Source } from "@pol/app-kit";
import type { Context } from "cordis";
import type { HealthDeskModel, Signed } from "../model.ts";
import type { BoardNow, DeskFace, Gate, PassNow, QrFigure } from "./face.ts";
import { backendNet } from "./lib/backend.ts";
import { deviceCodePath } from "./lib/board.ts";
import { createDesk, type Net, type Result, type Retry } from "./lib/desk.ts";
import { buildSubmission } from "./lib/submit.ts";
import { uuidv7Maker } from "./lib/uuidv7.ts";
import { DeskPage } from "./page.tsx";

export const inject = ["slots", "model.health-desk"];

const POLL_MS = 5000;
const LOADING: Gate = { k: "loading" };
const NOACCESS: Gate = { k: "noaccess" };
const NO_BOARD: BoardNow = { board: null, at: 0, err: null };
const NO_PASS: PassNow = { text: null, figure: null };
/** A desk code holds 90 seconds at the backend: a fresh one every 30 */
const PASS_MS = 30_000;

/** What the face takes from the page: in `apply`, the browser's; in a test, made up. */
export interface Deps {
  readonly net: Net;
  readonly now: () => number;
  readonly pollMs?: number;
  /** Whether the page is seen now, and word when that changes. */
  readonly visible: () => boolean;
  readonly onVisible: (listener: () => void) => () => void;
  readonly lens: DeskFace["lens"];
  readonly print: () => void;
  /** V0.2's QR code of `text`, as SVG (lib/ui.js qr). */
  readonly qr: (text: string) => Promise<string>;
  /** The full address of a path of the city's site, as written for others to open. */
  readonly publicUrl: (path: string) => string;
  /** The largest sealed result, in bytes; the protocol's when not given. */
  readonly maxCt?: number;
}

/** What faceOf hands back besides the face: the way to ask again on a new identity, and to stop. */
export interface Desk {
  readonly face: DeskFace;
  dispose(): void;
}

/* V0.2's QR (lib/ui.js qr) is SVG text of a fixed form: its size, its ground and its modules are read out of it, and
   drawn by the page as React elements (no HTML string in the page). Anything else makes no figure. */
const QR_SVG =
  /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1" shape-rendering="crispEdges"><path fill="(#[0-9A-Fa-f]{6})" d="([MmHhVvZz0-9. ]+)"\/><path stroke="(#[0-9A-Fa-f]{6})" d="([MmHhVvZz0-9. ]*)"\/><\/svg>\s*$/;
export function qrFigure(svg: string): QrFigure | undefined {
  const m = QR_SVG.exec(svg);
  if (!m) return undefined;
  return { size: Number(m[1]), ground: m[2] as string, light: m[3] as string, ink: m[4] as string, dark: m[5] as string };
}

/** The desk's face over `model`: the backend asked as the staff member, while the page is open. */
export function faceOf(model: HealthDeskModel, deps: Deps): Desk {
  const desk = createDesk((typ, body) => model.sign(typ, body), deps.net);
  const pollMs = deps.pollMs ?? POLL_MS;
  const uuid = uuidv7Maker({ now: deps.now });
  const gate = cell<Gate>(LOADING);
  const board = cell<BoardNow>(NO_BOARD);
  let watchers = 0;
  // Each opening of the page, each check and each revocation is a new round: what an earlier one asked is dropped.
  let round = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unseen: (() => void) | undefined;
  let flight: { readonly round: number } | undefined;
  let again = false;

  const load = async (): Promise<void> => {
    if (flight?.round === round) {
      again = true;
      return;
    }
    const mine = { round };
    flight = mine;
    try {
      do {
        again = false;
        const r = await desk.board();
        if (mine.round !== round) return;
        if (r.ok) board.set({ board: r.body, at: deps.now(), err: null });
        else if (r.code === "auth") revoke();
        else board.set({ ...board.getSnapshot(), err: r.code });
      } while (again && mine.round === round);
    } finally {
      if (flight === mine) flight = undefined;
    }
  };
  const tick = (): void => {
    if (deps.visible()) void load();
  };
  const stopPolling = (): void => {
    clearInterval(timer);
    timer = undefined;
    unseen?.();
    unseen = undefined;
  };
  const poll = (): void => {
    stopPolling();
    tick();
    timer = setInterval(tick, pollMs);
    unseen = deps.onVisible(tick);
  };
  const check = async (): Promise<void> => {
    const mine = ++round;
    stopPolling();
    gate.set(LOADING);
    const s = await desk.staff();
    if (mine !== round) return;
    if (s.ok) {
      gate.set({ k: "ready", admins: s.body.admins.map((a) => a.id) });
      poll();
    } else gate.set(s.code === "auth" ? NOACCESS : { k: "error", code: s.code });
  };
  const revoke = (): void => {
    round++;
    stopPolling();
    gate.set(NOACCESS);
  };
  const close = (): void => {
    round++;
    stopPolling();
    gate.set(LOADING);
    board.set(NO_BOARD);
  };
  const gateSource: Source<Gate> = {
    getSnapshot: gate.getSnapshot,
    subscribe(listener) {
      const off = gate.subscribe(listener);
      if (watchers++ === 0) void check();
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        off();
        if (--watchers === 0) close();
      };
    },
  };

  /* 网络出错时签好的请求：同一个动作下次原样重发（V0.2） */
  const retries = new Map<string, Signed>();
  const act = async <R>(key: string, run: (o: Retry) => Promise<Result<R>>): Promise<Result<R>> => {
    const signed = retries.get(key);
    let r = await run(signed ? { signed } : {});
    /* 时间差太大的旧签名不能再用：丢掉重签 */
    if (!r.ok && r.code === "clock" && signed) {
      retries.delete(key);
      r = await run({});
    }
    if (!r.ok && r.code === "network" && r.signed) retries.set(key, r.signed);
    else retries.delete(key);
    return r;
  };

  /* The code a new staff member shows an admin: made while the no-access screen listens, again every 30 seconds */
  const pass = cell<PassNow>(NO_PASS);
  let passers = 0;
  let passTimer: ReturnType<typeof setInterval> | undefined;
  const makePass = async (): Promise<void> => {
    try {
      const { jws } = await model.sign("health-pass", { aud: deps.net.aud });
      if (passers > 0) pass.set({ text: jws, figure: qrFigure(await deps.qr(jws)) ?? null });
    } catch {
      pass.set(NO_PASS);
    }
  };
  const passSource: Source<PassNow> = {
    getSnapshot: pass.getSnapshot,
    subscribe(listener) {
      const off = pass.subscribe(listener);
      if (passers++ === 0) {
        void makePass();
        passTimer = setInterval(() => void makePass(), PASS_MS);
      }
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        off();
        if (--passers === 0) {
          clearInterval(passTimer);
          pass.set(NO_PASS);
        }
      };
    },
  };

  const face: DeskFace = {
    hooks: {
      gate: gateSource,
      board,
      notes: model.sources.notes,
      recent: model.sources.recent,
      account: model.sources.account,
      pass: passSource,
    },
    recheck: () => void check(),
    revoke,
    refresh: () => void load(),
    who: (qr) => desk.who(qr),
    start: (qr, target) =>
      act("device" in target ? `start:${qr}:${target.device}` : `room:${qr}:${target.room}:${target.until}`, (o) =>
        desk.start(qr, "device" in target ? { device: target.device } : { room: target.room, until: target.until }, o),
      ),
    stop: (session) => act(`stop:${session}`, (o) => desk.stop(session, o)),
    submit: (a) => act(`submit:${a.id}`, (o) => desk.submit({ qr: a.qr, device: a.device, id: a.id, ct: a.ct }, o)),
    claim: (pending, qr) => act(`claim:${pending}:${qr}`, (o) => desk.claim(pending, qr, o)),
    staff: () => desk.staff(),
    staffAdd: (code, name) => act(`staff+${code}`, (o) => desk.staffAddPass(code, name, o)),
    staffRemove: (id) => act(`staff-${id}`, (o) => desk.staffRemove(id, o)),
    seal: (o) =>
      buildSubmission((h) => desk.attest(h), {
        qr: o.qr,
        device: o.device,
        obs: o.obs,
        at: deps.now(),
        id: uuid(),
        ...(deps.maxCt === undefined ? {} : { max: deps.maxCt }),
      }),
    setNote: model.setNote,
    addRecent: model.addRecent,
    dropRecent: model.dropRecent,
    lens: deps.lens,
    print: deps.print,
    async deviceCode(device) {
      try {
        return qrFigure(await deps.qr(deps.publicUrl(deviceCodePath(device))));
      } catch {
        return undefined;
      }
    },
    now: deps.now,
  };
  return {
    face,
    dispose: () => {
      round++;
      stopPolling();
      clearInterval(passTimer);
    },
  };
}

// ---------- the city's address: what is written in codes for others to open (V0.2's address.js) ----------

const SITE = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
/** The address the city's site goes by, as its door last told this device; none: this page's own. */
function canonical(): string {
  try {
    const v = JSON.parse(localStorage.getItem(SITE) ?? "null") as { at?: unknown; canonical?: unknown } | null;
    if (v && v.at === location.origin && typeof v.canonical === "string" && ORIGIN.test(v.canonical)) return v.canonical;
  } catch {
    // Not readable: this page's own address.
  }
  return location.origin;
}
const publicUrl = (path: string): string => new URL(path, `${canonical()}/`).href;

/** V0.2's viewfinder (the shell's camera, kept in @pol/ui for now), opened in `box` once it has loaded. */
function lens(box: HTMLElement, onCode: (code: string) => void): () => void {
  let stop: (() => void) | undefined;
  let gone = false;
  void import("@pol/ui/qr").then(
    (ui) => {
      if (!gone) stop = ui.lens(box, onCode);
    },
    () => undefined,
  );
  return () => {
    gone = true;
    stop?.();
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.health-desk"];
  const desk = faceOf(model, {
    net: backendNet(),
    now: Date.now,
    visible: () => document.visibilityState === "visible",
    onVisible(listener) {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    lens,
    print: () => window.print(),
    qr: async (text) => (await import("@pol/ui/qr")).qr(text),
    publicUrl,
  });
  ctx.effect(() => desk.dispose, "health-desk.desk");
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "health-desk", locale: "health-desk", inject: () => desk.face }, DeskPage),
  );
}
