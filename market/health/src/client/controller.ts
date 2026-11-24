// 健康's controller: turns HealthRuntime into reactive Sources (sinks) and narrow HealthActions.
// Owns all database reads, snapshot folding (single-flight), pollers, timers, visibility/pageshow
// listeners, and worker progress subscriptions. React components never touch HealthRuntime.

import type { Cell } from "@pol/app-kit";
import type { AppleState } from "./apple-state.ts";
import type { DbStatus } from "./db/client.ts";
import { createHandoff, type Handoff, type TakeState } from "./db/handoff.ts";
import { makeBackup, restoreBackup } from "./export-flow.ts";
import type { BoardSnap, HealthActions, ProfileSnap, ReviewSnap, SecaWaitOutcome, SourcesSnap, SyncSnap } from "./face.ts";
import type { ResultCandidates } from "./lib/health/db/ingest.ts";
import type { OcrCandidates } from "./lib/health/db/ocr.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { WhoopStatus } from "./lib/health/whoop/sync.ts";
import type { Listed } from "./link-log.ts";
import { dbView } from "./model.ts";
import { importReport } from "./ocr-flow.ts";
import { createPoller, type Poller } from "./poll.ts";
import type { HealthRuntime } from "./runtime.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import { POLL_MS, WAIT_MS } from "./seca-self-flow.ts";
import { requestSelfCode, secaDeviceOf } from "./self-flow.ts";

const HEIGHT = "loinc:8302-2";
const WEIGHT = "loinc:29463-7";

export interface ControllerSinks {
  readonly db: Cell<DbStatus>;
  readonly inbox: Cell<InboxState>;
  readonly scan: Cell<ScanAsk | null>;
  readonly take: Cell<TakeState>;
  readonly apple: Cell<AppleState>;
  readonly lan: Cell<LanLive>;
  readonly board: Cell<BoardSnap>;
  readonly sources: Cell<SourcesSnap>;
  readonly profile: Cell<ProfileSnap | null>;
  readonly whoop: Cell<WhoopStatus | null>;
  readonly sync: Cell<SyncSnap | null>;
  readonly links: Cell<Listed | null>;
  readonly review: Cell<ReviewSnap>;
  readonly drops: Cell<number>;
  readonly clock: Cell<number>;
}

export const EMPTY_BOARD: BoardSnap = { rows: null, counts: null, scans: null, readFailed: false, fresh: 0, dropped: 0 };
export const EMPTY_SOURCES: SourcesSnap = { list: null, failed: false };
export const EMPTY_REVIEW: ReviewSnap = { items: null, known: new Map(), failed: false };

const isResult = (c: unknown): c is ResultCandidates => (c as { kind?: unknown } | null)?.kind === "result";
const isOcr = (c: unknown): c is OcrCandidates => (c as { kind?: unknown } | null)?.kind === "ocr";

export interface Controller {
  readonly actions: HealthActions;
  stop(): void;
}

export function createController(
  rt: HealthRuntime,
  sinks: ControllerSinks,
  opts: { readonly handoff?: Handoff; readonly runLan?: boolean } = {},
): Controller {
  let stopped = false;
  let mounted = 0;
  let route = "";
  let poller: Poller | null = null;
  let wantBoost = false;
  let busyTimer: ReturnType<typeof setInterval> | null = null;
  let offPinch: (() => void) | null = null;
  let offLanSynced: (() => void) | null = null;
  let offPageShow: (() => void) | null = null;
  let secaChecked = false;
  let whoopChecked = false;

  const offs: (() => void)[] = [];
  const mirror = <T>(read: () => T, subscribe: (fn: () => void) => () => void, into: Cell<T>): void => {
    into.set(read());
    offs.push(subscribe(() => into.set(read())));
  };

  mirror(rt.db.status, rt.db.subscribe, sinks.db);
  mirror(rt.inbox.state, rt.inbox.subscribe, sinks.inbox);
  const handoff = opts.handoff ?? createHandoff({ db: rt.db, channel: rt.channel() });
  mirror(handoff.state, handoff.subscribe, sinks.take);
  mirror(rt.lan.live, rt.lan.subscribe, sinks.lan);
  if (opts.runLan !== false) offs.push(rt.runLan());

  /* Single-flight readers for DB-backed sources */
  let boardBusy = false;
  let boardAgain = false;
  const readBoard = async (): Promise<void> => {
    if (stopped || dbView(rt.db.status()) !== "ready") return;
    if (boardBusy) {
      boardAgain = true;
      return;
    }
    boardBusy = true;
    try {
      do {
        boardAgain = false;
        const cur = sinks.board.getSnapshot();
        if (cur.readFailed) sinks.board.set({ ...cur, readFailed: false });
        try {
          const [rows, counts, scans] = await Promise.all([rt.db.rpc.latest(), rt.db.rpc.counts(), rt.db.rpc.bodyScans()]);
          if (stopped) return;
          const prev = sinks.board.getSnapshot();
          sinks.board.set({ ...prev, rows, counts, scans, readFailed: false });
        } catch {
          if (!stopped && dbView(rt.db.status()) === "ready") {
            const prev = sinks.board.getSnapshot();
            sinks.board.set({ ...prev, readFailed: true });
          }
        }
      } while (boardAgain && !stopped && dbView(rt.db.status()) === "ready");
    } finally {
      boardBusy = false;
    }
  };

  let sourcesBusy = false;
  let sourcesAgain = false;
  const readSources = async (): Promise<void> => {
    if (stopped || dbView(rt.db.status()) !== "ready") return;
    if (sourcesBusy) {
      sourcesAgain = true;
      return;
    }
    sourcesBusy = true;
    try {
      do {
        sourcesAgain = false;
        try {
          const list = await rt.db.rpc.sources();
          if (!stopped) sinks.sources.set({ list, failed: false });
        } catch {
          if (!stopped && dbView(rt.db.status()) === "ready") sinks.sources.set({ list: sinks.sources.getSnapshot().list, failed: true });
        }
      } while (sourcesAgain && !stopped && dbView(rt.db.status()) === "ready");
    } finally {
      sourcesBusy = false;
    }
  };

  const readProfile = async (): Promise<void> => {
    if (stopped) return;
    const profile = await rt.profile.get().catch(() => ({}));
    let height: number | null = null;
    let weight: number | null = null;
    try {
      const st = dbView(rt.db.status()) === "ready" ? { state: "ready" as const } : await rt.db.open();
      if (st.state === "ready") {
        const rows = await rt.db.rpc.latest();
        const num = (code: string) => {
          const v = rows.find((r) => r.code === code)?.value;
          return typeof v === "number" ? v : null;
        };
        const h = num(HEIGHT);
        height = h === null ? null : Math.round(h * 1000) / 10;
        const w = num(WEIGHT);
        weight = w === null ? null : Math.round(w * 10) / 10;
      }
    } catch {
      /* DB closed or unreadable: still show gender/birth from profile */
    }
    if (!stopped) sinks.profile.set({ profile, height, weight });
  };

  const readWhoop = async (): Promise<void> => {
    if (stopped) return;
    try {
      const s = await rt.whoop.status();
      if (!stopped) sinks.whoop.set(s);
    } catch {
      /* keep previous */
    }
  };

  const readSync = async (): Promise<void> => {
    if (stopped) return;
    const s = await rt.sync.state().catch(() => null);
    if (!stopped) sinks.sync.set(s ? { enabled: s.enabled, paused: s.paused } : null);
  };

  const readLinks = async (): Promise<void> => {
    if (stopped) return;
    const l = await rt.linkRecords.list().catch((): Listed => ({ ok: false }));
    if (!stopped) sinks.links.set(l);
  };

  const readDrops = async (): Promise<void> => {
    if (stopped) return;
    const pk = await rt.keys.registeredPk().catch(() => null);
    if (pk && !stopped) {
      const n = await rt.keys.drops(pk).catch(() => 0);
      if (!stopped) sinks.drops.set(n);
    }
  };

  const readReview = async (): Promise<void> => {
    if (stopped || dbView(rt.db.status()) !== "ready") return;
    try {
      const list = (await rt.db.rpc.reviews()).filter((i) => isResult(i.candidates) || isOcr(i.candidates));
      const codes = [
        ...new Set(
          list.flatMap((i) => {
            if (isResult(i.candidates)) return i.candidates.lines.map((l) => l.code);
            if (isOcr(i.candidates)) {
              return i.candidates.items.flatMap((it) => [...(it.code ? [it.code] : []), ...(it.suggest ?? []).map((s) => s.code)]);
            }
            return [];
          }),
        ),
      ];
      const hits = codes.length ? await rt.db.rpc.metricsByCode({ codes }) : [];
      if (!stopped) sinks.review.set({ items: list, known: new Map(hits.map((h) => [h.code, h])), failed: false });
    } catch {
      if (!stopped) sinks.review.set({ items: null, known: new Map(), failed: true });
    }
  };

  const refreshAll = (notifyLan = true): void => {
    void readBoard();
    void readSources();
    void readProfile();
    void readWhoop();
    void readReview();
    if (notifyLan) rt.lan.changed();
  };

  const stopPoller = (): void => {
    poller?.stop();
    poller = null;
  };

  const syncBusyTimer = (): void => {
    const isBusy = mounted > 0 && dbView(rt.db.status()) === "busy";
    if (isBusy && !busyTimer) {
      busyTimer = setInterval(() => {
        if (rt.visible()) void rt.db.open();
      }, 3000);
    } else if (!isBusy && busyTimer) {
      clearInterval(busyTimer);
      busyTimer = null;
    }
  };

  const syncReadyLoops = (): void => {
    const ready = mounted > 0 && dbView(rt.db.status()) === "ready";
    if (ready) {
      void readBoard();
      void readSources();
      void readProfile();
      void readReview();
      if (rt.receiving && !poller) {
        poller = createPoller({
          run: async () => {
            const r = await rt.inbox.pollOnce();
            if (stopped) return;
            if (r.saved || r.dropped) {
              const prev = sinks.board.getSnapshot();
              sinks.board.set({ ...prev, fresh: prev.fresh + r.saved, dropped: prev.dropped + r.dropped });
              refreshAll();
            }
          },
          visible: rt.visible,
          onVisible: rt.onVisible,
        });
        poller.start();
        if (wantBoost) {
          wantBoost = false;
          poller.boost();
        }
      }
      if (!secaChecked && secaDeviceOf(route) === null) {
        secaChecked = true;
        void (async () => {
          if (!(await rt.seca.pending())) return;
          const r = await rt.seca.poll();
          if (!stopped && r.state === "ready") {
            const prev = sinks.board.getSnapshot();
            sinks.board.set({ ...prev, fresh: prev.fresh + 1 });
            refreshAll();
          }
        })().catch(() => {});
      }
      if (!whoopChecked && route !== "whoop") {
        whoopChecked = true;
        void rt.whoop
          .sync()
          .then((r) => {
            if (!stopped && r.ok && "written" in r && r.written) refreshAll();
          })
          .catch(() => {});
      }
    } else {
      stopPoller();
      secaChecked = false;
      whoopChecked = false;
    }
  };

  offs.push(
    rt.db.subscribe(() => {
      syncBusyTimer();
      syncReadyLoops();
    }),
  );

  let whoopLeaving = false;

  const actions: HealthActions = {
    canRegister: rt.canRegister,
    receiving: rt.receiving,
    devicePrefix: rt.devicePrefix,
    whoopRedirect: rt.whoopRedirect,
    ocrBase: rt.ocrBase,
    now: () => rt.now(),
    go: (path) => rt.shell.go(path),
    toast: (text, bad) => rt.shell.toast(text, bad),
    copy: (text) => rt.copy(text),
    qr: (text) => rt.qr(text),
    saveFile: (name, blob) => rt.save(name, blob),
    shareFile: (file) => rt.shareFile(file),
    openScan: (title, hint, onCode) => rt.scan(title, hint, onCode),
    closeScan: () => rt.closeScan(),
    mount() {
      mounted++;
      if (mounted === 1) {
        offPinch = rt.blockPinch();
        offLanSynced = rt.onLanSynced(() => refreshAll(false));
        offPageShow = rt.onPageShow(() => {
          whoopLeaving = false;
          void readWhoop();
        });
        void rt.db.open();
        void readProfile();
        void readWhoop();
        void readSync();
        void readLinks();
        void readDrops();
        syncBusyTimer();
        syncReadyLoops();
      }
      return () => {
        mounted = Math.max(0, mounted - 1);
        if (mounted === 0) {
          offPinch?.();
          offPinch = null;
          offLanSynced?.();
          offLanSynced = null;
          offPageShow?.();
          offPageShow = null;
          stopPoller();
          syncBusyTimer();
          rt.db.close();
        }
      };
    },
    setRoute(sub) {
      route = sub;
      if (mounted > 0 && dbView(rt.db.status()) === "ready") syncReadyLoops();
    },
    retryDb: async () => {
      await rt.db.open();
    },
    take: () => void handoff.take(),
    refresh: () => refreshAll(),
    dismissFresh: () => {
      const prev = sinks.board.getSnapshot();
      if (prev.fresh !== 0) sinks.board.set({ ...prev, fresh: 0 });
    },
    boost: () => {
      wantBoost = true;
      poller?.boost();
    },
    metricsByCode: (codes) => rt.db.rpc.metricsByCode({ codes }),
    searchMetrics: (q, manual) => rt.db.rpc.searchMetrics({ q, manual }),
    enterManual: async (entries) => {
      const r = await rt.db.rpc.enterManual({ entries });
      if (!Object.keys(r.rejected).length) refreshAll();
      return r;
    },
    editManual: async (key, entry) => {
      await rt.db.rpc.editManual({ key, entry });
      refreshAll();
    },
    removeManual: async (key) => {
      await rt.db.rpc.removeManual({ key });
      refreshAll();
    },
    confirmReview: async (args) => {
      await rt.db.rpc.confirmReview(args);
      refreshAll();
    },
    discardReview: async (importId) => {
      await rt.db.rpc.discardReview({ importId });
      refreshAll();
    },
    reloadReview: () => readReview(),
    batches: (connector) => rt.db.rpc.batches({ connector }),
    batch: (importId, limit) => rt.db.rpc.batch({ importId, limit }),
    eraseBatch: async (importId) => {
      await rt.db.rpc.eraseBatch({ importId });
      refreshAll();
    },
    eraseSource: async (connector) => {
      await rt.db.rpc.eraseSource({ connector });
      if (connector === "whoop") {
        await rt.whoop.disconnect().catch(() => {});
        void readWhoop();
      }
      refreshAll();
    },
    exportRows: (from) => rt.db.rpc.exportRows({ from }),
    makeBackup: (password) => makeBackup(rt.db, password, rt.now()),
    restoreBackup: async (file, password) => {
      const r = await restoreBackup(rt.db, file, password);
      if (r.ok) refreshAll();
      return r;
    },
    getProfile: () => rt.profile.get(),
    setProfile: async (patch) => {
      await rt.profile.set(patch);
      await readProfile();
    },
    reloadProfile: () => readProfile(),
    identityCode: () => rt.keys.identityCode(),
    requestSelfCode: (device) => requestSelfCode(rt.keys, device),
    secaIdp: () => rt.seca.idp(),
    secaPending: () => rt.seca.pending(),
    secaRegister: (profile) => rt.seca.register(profile),
    secaShouldWarn: () => rt.seca.shouldWarn(),
    secaStart: (device) => rt.seca.start(device),
    secaWait: async (signal): Promise<SecaWaitOutcome> => {
      const since = rt.now();
      while (!signal.aborted && !stopped) {
        if (rt.now() - since >= WAIT_MS) {
          await rt.seca.cancel().catch(() => {});
          return "timeout";
        }
        const r = await rt.seca.poll().catch(() => ({ state: "error" as const }));
        if (signal.aborted || stopped) return "cancelled";
        if (r.state === "ready") {
          const prev = sinks.board.getSnapshot();
          sinks.board.set({ ...prev, fresh: prev.fresh + 1 });
          refreshAll();
          return "ready";
        }
        if (r.state === "waiting") {
          await new Promise<void>((resolve) => {
            const id = setTimeout(resolve, POLL_MS);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(id);
                resolve();
              },
              { once: true },
            );
          });
          continue;
        }
        if (r.state === "cancelled") return "cancelled";
        if (r.state === "none") return "failed";
        return r.state;
      }
      return "cancelled";
    },
    secaCancel: () => rt.seca.cancel(),
    secaPdfFor: (device, at) => rt.seca.pdfFor(device, at),
    whoopConnect: async (clientId, clientSecret) => {
      if (whoopLeaving) return;
      whoopLeaving = true;
      try {
        rt.leave(await rt.whoop.begin(clientId, clientSecret));
      } catch (e) {
        whoopLeaving = false;
        throw e;
      }
    },
    whoopComplete: async (q) => {
      const r = await rt.whoop.complete(q);
      void readWhoop();
      return r;
    },
    whoopSync: async (o) => {
      const r = await rt.whoop.sync(o);
      void readWhoop();
      if (r.ok && "written" in r && r.written) refreshAll();
      return r;
    },
    whoopDisconnect: async () => {
      await rt.whoop.disconnect();
      await readWhoop();
    },
    whoopTakeQuery: () => rt.takeQuery(),
    reloadWhoop: () => readWhoop(),
    importApple: async (file) => {
      if (sinks.apple.getSnapshot().s === "running") return;
      sinks.apple.set({ s: "running", pct: 0 });
      const off = rt.db.onProgress((p) => {
        if (p.op === "apple" && p.total > 0) {
          sinks.apple.set({ s: "running", pct: Math.min(99, Math.floor((p.done / p.total) * 100)) });
        }
      });
      try {
        const st = await rt.db.open();
        if (st.state !== "ready") throw Object.assign(new Error("db"), { code: "db" });
        const r = await rt.db.longOp(() => rt.db.rpc.importApple({ file }));
        sinks.apple.set({ s: "done", r });
        refreshAll();
      } catch (e: unknown) {
        const code = String((e as { code?: unknown } | null)?.code ?? "");
        sinks.apple.set({ s: "fail", code });
      } finally {
        off();
      }
    },
    clearApple: () => {
      if (sinks.apple.getSnapshot().s !== "running") sinks.apple.set({ s: "idle" });
    },
    ocrCached: () => rt.ocrCached(),
    ocrImport: async (file, onStage, signal) => {
      const onAbort = () => rt.ocr.close();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const r = await importReport(
          { db: rt.db, ocr: rt.ocr, base: rt.ocrBase, now: rt.now, cancelled: () => signal.aborted },
          file,
          onStage,
        );
        if (r.ok && !signal.aborted) refreshAll();
        return r;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
    linkHasAccount: async () => (await rt.account.get(false)) !== null,
    linkAccountId: async () => (await rt.account.get(false))?.id ?? null,
    linkJoin: () => rt.link.join(),
    linkWait: (j, stoppedFn) => rt.link.wait(j, stoppedFn),
    linkAdopt: async (got, replaces) => {
      if (replaces) await rt.inbox.pollOnce().catch(() => undefined);
      await rt.link.adopt(got);
      await rt.forgetAccount();
      await readLinks();
    },
    linkRead: (code) => rt.link.read(code),
    linkGive: async (link) => {
      const r = await rt.link.give(link);
      if (r.ok) void readLinks();
      return r;
    },
    reloadLinks: () => readLinks(),
    syncUpdate: async (fn) => {
      await rt.sync.update(fn);
      await readSync();
      rt.lan.refresh();
    },
    lanAnswer: async (device, allow) => {
      await rt.lan.answer(device, allow);
    },
  };

  return {
    actions,
    stop() {
      stopped = true;
      for (const off of offs.splice(0)) off();
      offPinch?.();
      offPinch = null;
      offLanSynced?.();
      offLanSynced = null;
      offPageShow?.();
      offPageShow = null;
      stopPoller();
      if (busyTimer) {
        clearInterval(busyTimer);
        busyTimer = null;
      }
      handoff.stop();
      rt.db.close();
      sinks.scan.set(null);
      sinks.apple.set({ s: "idle" });
    },
  };
}
