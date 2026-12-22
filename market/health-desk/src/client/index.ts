import { cell, type Source } from "@pol/app-kit";
import type { Context } from "cordis";
import type { HealthDeskModel, Signed } from "../model.ts";
import type { BoardNow, DeskFace, Gate, PassNow, QrFigure } from "./face.ts";
import { backendNet } from "./lib/backend.ts";
import { deviceCodePath } from "./lib/board.ts";
import { type BikeLine, createDesk, type Net, type Result, type Retry, type RoomStay } from "./lib/desk.ts";
import { buildSubmission } from "./lib/submit.ts";
import { uuidv7Maker } from "./lib/uuidv7.ts";
import { DeskPage } from "./page.tsx";

export const inject = ["slots", "model.health-desk"];

const POLL_MS = 5000;
const LOADING: Gate = { k: "loading" };
const NOACCESS: Gate = { k: "noaccess" };
const NO_BOARD: BoardNow = { board: null, at: 0, err: null };
const NO_PASS: PassNow = { text: null, figure: null };
const PASS_MS = 30_000;

interface Deps {
  readonly net: Net;
  readonly now: () => number;
  readonly pollMs?: number;
  readonly visible: () => boolean;
  readonly onVisible: (listener: () => void) => () => void;
  readonly lens: DeskFace["lens"];
  readonly print: () => void;
  readonly qr: (text: string) => Promise<string>;
  readonly publicUrl: (path: string) => string;
  readonly maxCt?: number;
}

interface Desk {
  readonly face: DeskFace;
  dispose(): void;
}

const QR_SVG =
  /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1" shape-rendering="crispEdges"><path fill="(#[0-9A-Fa-f]{6})" d="([MmHhVvZz0-9. ]+)"\/><path stroke="(#[0-9A-Fa-f]{6})" d="([MmHhVvZz0-9. ]*)"\/><\/svg>\s*$/;
function qrFigure(svg: string): QrFigure | undefined {
  const m = QR_SVG.exec(svg);
  if (!m) return undefined;
  return { size: Number(m[1]), ground: m[2] as string, light: m[3] as string, ink: m[4] as string, dark: m[5] as string };
}

function faceOf(model: HealthDeskModel, deps: Deps): Desk {
  const desk = createDesk((typ, body) => model.sign(typ, body), deps.net);
  const pollMs = deps.pollMs ?? POLL_MS;
  const uuid = uuidv7Maker({ now: deps.now });
  const gate = cell<Gate>(LOADING);
  const board = cell<BoardNow>(NO_BOARD);
  const rooms = cell<readonly RoomStay[] | null>(null);
  const bikes = cell<readonly BikeLine[] | null>(null);
  let watchers = 0;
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
        const [r, stays, bk] = await Promise.all([desk.board(), desk.stays(), desk.bikes()]);
        if (mine.round !== round) return;
        if (bk.ok) bikes.set(bk.body);
        else if (bk.code === "bad") bikes.set(null);
        if (stays.ok) rooms.set(stays.body);
        else if (stays.code === "bad") rooms.set(null);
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
    rooms.set(null);
    bikes.set(null);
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

  const retries = new Map<string, Signed>();
  const act = async <R>(key: string, run: (o: Retry) => Promise<Result<R>>): Promise<Result<R>> => {
    const signed = retries.get(key);
    let r = await run(signed ? { signed } : {});
    if (!r.ok && r.code === "clock" && signed) {
      retries.delete(key);
      r = await run({});
    }
    if (!r.ok && r.code === "network" && r.signed) retries.set(key, r.signed);
    else retries.delete(key);
    return r;
  };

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
      rooms,
      bikes,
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
    release: (room, from) => act(`release:${room}:${from}`, (o) => desk.release(room, from, o)),
    roomsNow: () => desk.stays(),
    roomMove: (a) =>
      act(`room_move:${a.room}:${a.from}:${a.to ?? ""}:${a.prev?.room ?? ""}:${a.prev?.from ?? ""}`, (o) =>
        desk.roomMove({ room: a.room, from: a.from, ...(a.to ? { to: a.to } : {}), ...(a.prev ? { prev: { ...a.prev } } : {}) }, o),
      ),
    bikeEnd: (device, from) => act(`bike_end:${device}:${from}`, (o) => desk.bikeEnd(device, from, o)),
    bikeClear: (device) => act(`bike_clear:${device}`, (o) => desk.bikeClear(device, o)),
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

const SITE = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
function canonical(): string {
  try {
    const v = JSON.parse(localStorage.getItem(SITE) ?? "null") as { at?: unknown; canonical?: unknown } | null;
    if (v && v.at === location.origin && typeof v.canonical === "string" && ORIGIN.test(v.canonical)) return v.canonical;
  } catch {}
  return location.origin;
}
const publicUrl = (path: string): string => new URL(path, `${canonical()}/`).href;

function lens(box: HTMLElement, onCode: (code: string) => void): () => void {
  let stop: (() => void) | undefined;
  let gone = false;
  void import("@pol/qr").then(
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
    qr: async (text) => (await import("@pol/qr")).qr(text),
    publicUrl,
  });
  ctx.effect(() => desk.dispose, "health-desk.desk");
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "health-desk", locale: "health-desk", inject: () => desk.face }, DeskPage),
  );
}
