import "ses";
import { evaluateBundle, guarded } from "@pol/boot/sandbox";
import { MARKET_SHARED } from "@pol/contract/market";
import { derive, type Source } from "@pol/contract/source";
import { ViewService } from "@pol/views";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { CityService } from "../../src/city.ts";
import { ClockService } from "../../src/clock.ts";
import { KeyService } from "../../src/keys.ts";
import { ProjectionService } from "../../src/projections.ts";
import { RecordClient } from "../../src/records.ts";

lockdown();

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

interface IsolationReport {
  readonly frozenModule: boolean;
  readonly frozenFns: boolean;
  readonly mutatePropError: string;
  readonly addPropError: string;
  readonly mutateFnError: string;
  readonly leakedSymbols: number;
  readonly hardenedCustomValue: number;
}

const isolationBundle = `
  (require) => {
    const src = require("@pol/contract/source");
    const frozenModule = Object.isFrozen(src);
    const frozenFns =
      Object.isFrozen(src.batch) &&
      Object.isFrozen(src.cell) &&
      Object.isFrozen(src.derive) &&
      Object.isFrozen(src.isModel) &&
      Object.isFrozen(src.isSource);
    let mutatePropError = "none";
    try {
      src.derive = () => null;
    } catch (err) {
      mutatePropError = err instanceof Error ? err.name : String(err);
    }
    let addPropError = "none";
    try {
      src.extra = 1;
    } catch (err) {
      addPropError = err instanceof Error ? err.name : String(err);
    }
    let mutateFnError = "none";
    try {
      src.derive.extra = 1;
    } catch (err) {
      mutateFnError = err instanceof Error ? err.name : String(err);
    }
    let current = 1;
    const listeners = new Set();
    let leakedSymbols = -1;
    const custom = harden({
      getSnapshot: () => current,
      subscribe(fn) {
        leakedSymbols = Object.getOwnPropertySymbols(fn).length;
        harden(fn);
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    });
    const doubled = harden(src.derive([custom], (n) => n * 2));
    const stop = doubled.subscribe(() => {});
    current = 5;
    for (const fn of listeners) fn();
    const hardenedCustomValue = doubled.getSnapshot();
    stop();
    return {
      frozenModule,
      frozenFns,
      mutatePropError,
      addPropError,
      mutateFnError,
      leakedSymbols,
      hardenedCustomValue,
    };
  }
`;

const isolation = evaluateBundle("isolation", isolationBundle, { shared: MARKET_SHARED }) as IsolationReport;

const root = new Context();
await root.plugin(KeyService, { sensitive: [] });
await root.plugin(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "shared-source-test" });
await root.plugin(CityService, { city: CITY, label: "TestCity", freshMs: 5000 });
await root.plugin(ClockService);
await root.plugin(ProjectionService);
await root.plugin(ViewService);
root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });

const writer = root.intercept("keys", { types: ["notice/post"] });
await writer.store.write({ type: "notice/post", key: "init-1", to: CITY, body: { text: "seeded" } });

let finishWant!: () => void;
const wantGate = new Promise<void>((resolve) => {
  finishWant = resolve;
});
const origWant = root.store.want.bind(root.store);
root.store.want = () => wantGate;

const diamondBundle = `
  (require) => {
    const { derive } = require("@pol/contract/source");
    return {
      name: "diamond",
      inject: ["projections", "views"],
      apply(ctx) {
        const slice = ctx.projections.register({
          key: "diamond.notices",
          reads: [{ to: "${CITY}", type: "notice/post" }],
          settleMs: 0,
          version: 1,
          init: () => [],
          apply(state, rec) {
            if (!rec.body || typeof rec.body.text !== "string") return state;
            return [...state, rec.body.text].sort();
          },
          view: (state) => state,
        });
        const seen = [];
        let runs = 0;
        const left = derive([slice], (items) => items.join(","));
        const right = derive([slice.status], (st) => String(st.ready) + ":" + String(st.syncing === true));
        const board = derive([left, right], (l, r) => {
          runs += 1;
          const tag = l + "|" + r;
          seen.push(tag);
          return { tag, runs, seen: [...seen] };
        });
        ctx.views.show("diamond", {
          sources: { slice, board },
        });
      },
    };
  }
`;

const mod = evaluateBundle("diamond", diamondBundle, { shared: MARKET_SHARED });
await root.plugin(guarded(mod, "diamond"));

interface BoardSnap {
  readonly tag: string;
  readonly runs: number;
  readonly seen: readonly string[];
}

const model = root.get("model.diamond") as {
  readonly sources: {
    readonly slice: Source<readonly string[]>;
    readonly board: Source<BoardSnap>;
  };
};

const hostBranch = derive([model.sources.slice], (items) => items.length);
let crossRuns = 0;
const cross = derive([hostBranch, model.sources.board], (count, b) => {
  crossRuns += 1;
  return `${count}:${b.tag}`;
});

let notifications = 0;
const observed: string[] = [];
const stop = cross.subscribe(() => {
  notifications += 1;
  observed.push(cross.getSnapshot());
});

const waitUntil = async (pred: () => boolean): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("timed out waiting for projection turn");
};

await waitUntil(() => cross.getSnapshot() === "1:seeded|true:true");
const runsAfterSeed = model.sources.board.getSnapshot().runs;
const crossRunsAfterSeed = crossRuns;
const notificationsAfterSeed = notifications;

finishWant();
root.store.want = origWant;
await waitUntil(() => cross.getSnapshot() === "1:seeded|true:false");
const runsAfterSync = model.sources.board.getSnapshot().runs;
const crossRunsAfterSync = crossRuns;
const notificationsAfterSync = notifications;

await writer.store.write({ type: "notice/post", key: "init-2", to: CITY, body: { text: "alpha" } });
await waitUntil(() => cross.getSnapshot() === "2:alpha,seeded|true:false");
const finalBoard = model.sources.board.getSnapshot();
const crossRunsAfterWrite = crossRuns;
const notificationsAfterWrite = notifications;

stop();
await root.fiber.dispose();

console.log(
  JSON.stringify({
    isolation,
    runsAfterSeed,
    crossRunsAfterSeed,
    notificationsAfterSeed,
    runsAfterSync,
    crossRunsAfterSync,
    notificationsAfterSync,
    finalRuns: finalBoard.runs,
    finalSeen: finalBoard.seen,
    crossRunsAfterWrite,
    notificationsAfterWrite,
    observed,
  }),
);
