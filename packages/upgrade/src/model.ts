import { refusal } from "@pol/app-kit";
import { type Settled, settle } from "./continuity.ts";
import { NAME } from "./convert-site.ts";
import { BY_OFFICE } from "./convert-sola.ts";
import type { Carried } from "./device.ts";
import { type OldIdentity, zuPubOf } from "./identity.ts";
import {
  EMPTY,
  type IdentityDetail,
  type ModelDeps,
  messageOf,
  NAME_HELD,
  NAME_TAKEN,
  NAME_UNUSABLE,
  NO_IDENTITY_YET,
  NO_RECORDS,
  NO_STANDING,
  NOT_A_NAME,
  ORDER,
  OTHER_PERSON,
  POLL_MAX_MS,
  POLL_MS,
  POLL_TIMES,
  type Preview,
  RECARRY_MS,
  type RecordsDetail,
  type Snapshot,
  STAND_IN,
  type Standing,
  type StandingDetail,
  type Step,
  type StepId,
  type StepState,
  type Table,
  type UpgradeModel,
  waits,
  wordOf,
} from "./model-types.ts";
import type { LinkRefusal } from "./records.ts";

export * from "./model-types.ts";

export function upgradeModel(deps: ModelDeps): UpgradeModel {
  let table: Table | undefined;
  let snapshot: Snapshot = EMPTY;
  const listeners = new Set<() => void>();
  let given: OldIdentity | undefined;
  let busy = false;
  let running: Promise<void> | undefined;
  let again = false;
  let carryDue = false;
  let failure: unknown;
  let poll: (() => void) | undefined;
  let pollMs = POLL_MS;
  let polled = 0;
  let stopped = false;
  let saving: Promise<void> = Promise.resolve();

  const debug = (err: unknown): void => deps.debug?.(err);

  const publish = (): void => {
    const t = table;
    const next: Snapshot = t
      ? {
          old: { id: t.old.id, ...(t.old.name === undefined ? {} : { name: t.old.name }) },
          outcome: t.outcome,
          busy,
          steps: ORDER.flatMap((id): Step[] => {
            if (id === "identity") return [{ id, ...(t.steps.identity ?? { state: "waiting", detail: {}, at: 0 }) }];
            if (id === "name") return [{ id, ...(t.steps.name ?? { state: "waiting", detail: {}, at: 0 }) }];
            if (id === "standing") return [{ id, ...(t.steps.standing ?? { state: "waiting", detail: NO_STANDING, at: 0 }) }];
            if (id === "records") return [{ id, ...(t.steps.records ?? { state: "waiting", detail: NO_RECORDS, at: 0 }) }];
            return t.steps.intake ? [{ id, ...t.steps.intake }] : [];
          }),
        }
      : EMPTY;
    if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const save = (): void => {
    const copy = table === undefined ? undefined : (JSON.parse(JSON.stringify(table)) as Table);
    saving = saving.then(() => deps.table.save(copy)).catch(debug);
  };

  const set = <Id extends StepId>(t: Table, id: Id, state: StepState, detail: Extract<Step, { readonly id: Id }>["detail"]): void => {
    const steps = t.steps as Record<string, { state: StepState; detail: unknown; at: number } | undefined>;
    const had = steps[id];
    const next = JSON.parse(JSON.stringify({ state, detail })) as { state: StepState; detail: unknown };
    if (had && JSON.stringify({ state: had.state, detail: had.detail }) === JSON.stringify(next)) return;
    steps[id] = { ...next, at: deps.now() };
    save();
    publish();
  };

  const fresh = (old: { readonly id: string; readonly name?: string }): Table => ({
    v: 1,
    city: deps.city,
    old: { id: old.id, ...(typeof old.name === "string" && old.name.trim() !== "" ? { name: old.name.trim() } : {}) },
    steps: {},
  });

  const loaded: Promise<void> = deps.table
    .load()
    .then((kept) => {
      if (!kept || table) return;
      const steps = kept.steps as Record<string, { readonly state: StepState } | undefined>;
      for (const [id, step] of Object.entries(steps)) if (step?.state === "running") steps[id] = { ...step, state: "waiting" };
      table = kept;
      publish();
    })
    .catch(debug);

  const keysFor = async (t: Table): Promise<OldIdentity | undefined> => {
    if (given?.id === t.old.id) return given;
    return (await deps.olds().catch(() => [])).find((o) => o.id === t.old.id);
  };

  const about = async (t: Table): Promise<Preview | undefined> => {
    if (deps.online()) {
      const got = await deps.upgrade.preview(t.old.id).catch(() => undefined);
      if (got) {
        t.preview = got;
        if (t.old.name === undefined && got.name !== undefined) t.old.name = got.name;
      }
    }
    return t.preview;
  };

  const owns = async (me: { readonly pub: string }, oldId: string, old: OldIdentity | undefined): Promise<boolean> =>
    (await deps.upgrade.ownLink(oldId)) !== "none" || (old !== undefined && (await zuPubOf(old)) === me.pub);

  const identity = async (t: Table): Promise<boolean> => {
    const me = deps.me();
    if (!me) {
      delete t.did;
      delete t.made;
      const old = await keysFor(t);
      if (!old) {
        set(t, "identity", "waiting", { why: "old-key" });
        return false;
      }
      const { registering: _, ...was } = t.steps.identity?.detail ?? {};
      set(t, "identity", "running", was);
      let settled: Settled;
      try {
        settled = await settle(old, {
          find: (oldId, pub) => deps.upgrade.find(oldId, pub),
          submit: async (did, op) => {
            set(t, "identity", "running", { registering: true });
            try {
              await deps.submit(did, op);
            } finally {
              set(t, "identity", "running", {});
            }
          },
          isCurrentKey: (did, pub) => deps.isCurrentKey(did, pub),
          keep: (held) => deps.keep(held),
        });
      } catch (err) {
        failure = err;
        set(t, "identity", "failed", { why: "error", error: messageOf(err) });
        return false;
      }
      if (settled.state === "wait") {
        t.outcome = "wait";
        set(t, "identity", settled.why === "offline" ? "offline" : "waiting", { why: settled.why });
        return false;
      }
      if (settled.state === "taken" || settled.state === "moved") {
        t.outcome = "taken";
        set(t, "identity", "failed", { did: settled.did, why: settled.state === "moved" ? "moved" : "other-key" });
        return false;
      }
      t.did = settled.did;
      t.made = settled.made;
      t.outcome = settled.made ? "new" : "same";
      given = old;
    } else if (t.did !== me.did) {
      if (!(await owns(me, t.old.id, await keysFor(t)))) {
        failure = refusal(OTHER_PERSON);
        set(t, "identity", "failed", { why: "error", error: OTHER_PERSON });
        return false;
      }
      t.did = me.did;
      t.made = false;
      t.outcome = "same";
    }
    const did = t.did as string;
    const made = t.made === true;
    let sent = await deps.upgrade.ownLink(t.old.id);
    let denied: unknown;
    if (sent === "none") {
      const old = await keysFor(t);
      if (!old) {
        const status = deps.online() ? await deps.upgrade.linkStatus(t.old.id).catch(() => undefined) : undefined;
        if (status?.state === "linked" && status.did !== did) {
          t.outcome = "taken";
          set(t, "identity", "failed", { did: status.did, why: "other-key" });
        } else set(t, "identity", "waiting", { did, made, why: "old-key" });
        return false;
      }
      try {
        await deps.upgrade.link(old);
      } catch (err) {
        if (wordOf(err) !== "deny") {
          failure = err;
          set(t, "identity", "failed", { did, made, why: "error", error: messageOf(err) });
          return false;
        }
        denied = err;
      }
      sent = await deps.upgrade.ownLink(t.old.id);
    }
    const before = t.steps.identity?.detail;
    let link: IdentityDetail["link"] = before?.link === "linked" && before.did === did ? "linked" : sent === "none" ? undefined : sent;
    let code: LinkRefusal | undefined;
    if (link !== "linked" && (sent === "sent" || denied !== undefined) && deps.online()) {
      const status = await deps.upgrade.linkStatus(t.old.id).catch(() => undefined);
      if (status?.state === "linked" && status.did !== did) {
        t.outcome = "taken";
        set(t, "identity", "failed", { did: status.did, why: "other-key" });
        return false;
      }
      if (status?.state === "linked") link = "linked";
      else if (status?.state === "refused") {
        link = "refused";
        code = status.code;
      }
    }
    if (sent === "none") {
      failure = denied;
      set(t, "identity", "failed", { did, made, why: "error", error: messageOf(denied) });
      return false;
    }
    given = undefined;
    t.outcome = made ? "new" : "same";
    set(t, "identity", "done", { did, made, ...(link === undefined ? {} : { link }), ...(code === undefined ? {} : { code }) });
    return true;
  };

  const name = async (t: Table, preview: Preview | undefined): Promise<void> => {
    const handle = preview?.handle;
    const old = handle === undefined ? {} : { old: handle.name };
    const held = await deps.upgrade.nameOf();
    if (held !== undefined) {
      delete t.given;
      set(t, "name", "done", { name: held, ...old });
      return;
    }
    let want: { readonly name: string; readonly from?: { readonly id: string; readonly at: number } } | undefined;
    const link = t.steps.identity?.detail.link;
    if (t.given !== undefined) want = { name: t.given };
    else if (handle && handle.name !== t.lost && link !== "refused") {
      const linked = link === "linked";
      let holder: string | undefined;
      try {
        holder = linked ? await deps.upgrade.holderOf(handle.name) : undefined;
      } catch (err) {
        if (!waits(err)) throw err;
        set(t, "name", "offline", { name: handle.name, ...old });
        return;
      }
      if (!linked || holder?.startsWith(STAND_IN)) {
        set(t, "name", deps.online() ? "waiting" : "offline", { ...old, why: "link" });
        return;
      }
      if (holder !== undefined && holder !== t.did) t.lost = handle.name;
      else want = { name: handle.name, from: { id: handle.id, at: handle.at } };
    }
    if (!want) {
      if (!preview) set(t, "name", deps.online() ? "waiting" : "offline", {});
      else {
        const had = t.steps.name?.detail;
        const why = had?.why === "bad" || had?.why === "taken" ? had.why : handle ? "taken" : "none";
        set(t, "name", "waiting", { ...old, why, ...(had?.tried === undefined ? {} : { tried: had.tried }) });
      }
      return;
    }
    const had = t.steps.name?.detail;
    const asking = t.given !== undefined ? (had?.why && had.why !== "link" ? had.why : "none") : undefined;
    set(t, "name", "running", { name: want.name, ...old, ...(asking === undefined ? {} : { why: asking }) });
    try {
      await deps.upgrade.takeName(want.name, want.from);
      delete t.given;
      set(t, "name", "done", { name: want.name, ...old });
    } catch (err) {
      const word = wordOf(err);
      if (word === "deny" && want.from !== undefined && t.given === undefined) {
        const holder = await deps.upgrade.holderOf(want.name).catch(() => STAND_IN);
        if (holder === undefined || holder === t.did || holder.startsWith(STAND_IN)) {
          set(t, "name", deps.online() ? "waiting" : "offline", { ...old, why: "link" });
          return;
        }
      }
      if (word === "deny" || word === "bad") {
        if (t.given !== undefined) delete t.given;
        else t.lost = want.name;
        set(t, "name", "waiting", { ...old, why: word === "bad" ? "bad" : "taken", tried: want.name });
      } else if (waits(err)) set(t, "name", "offline", { name: want.name, ...old });
      else set(t, "name", "failed", { name: want.name, ...old, error: messageOf(err) });
    }
  };

  const standing = async (t: Table, preview: Preview | undefined): Promise<void> => {
    const id = t.steps.identity?.detail ?? {};
    let s: Standing;
    try {
      s = await deps.upgrade.standing(t.old.id);
    } catch (err) {
      set(t, "standing", "failed", { ...(t.steps.standing?.detail ?? NO_STANDING), error: messageOf(err) });
      return;
    }
    const roster = s.roster ?? (preview ? { member: preview.member, roles: preview.roles } : undefined);
    const base: StandingDetail = {
      ...(roster ? { member: roster.member, expected: roster.roles } : {}),
      resident: s.resident,
      roles: s.roles,
      given: s.given,
    };
    if (s.resident) {
      const owed = (roster?.roles ?? []).filter((role) => !s.given.includes(role) && !s.roles.includes(role));
      set(t, "standing", owed.length > 0 && id.link === "linked" ? "waiting" : "done", base);
      return;
    }
    if (!s.loaded || !roster) return set(t, "standing", deps.online() ? "waiting" : "offline", base);
    if (!roster.member) return set(t, "standing", "done", base);
    if (s.asked === "left") return set(t, "standing", "done", { ...base, left: true });
    if (s.asked === "waiting") return set(t, "standing", "waiting", { ...base, asked: true });
    if (id.link === "refused") return set(t, "standing", "failed", { ...base, ...(id.code === undefined ? {} : { refused: id.code }) });
    if (id.link !== "linked") return set(t, "standing", deps.online() ? "waiting" : "offline", base);
    set(t, "standing", "running", base);
    try {
      const word = await deps.upgrade.join();
      if (word === "left") set(t, "standing", "done", { ...base, left: true });
      else if (word === "resident") again = true;
      else set(t, "standing", "waiting", { ...base, asked: true });
    } catch (err) {
      if (waits(err)) set(t, "standing", "offline", base);
      else set(t, "standing", "failed", { ...base, error: messageOf(err) });
    }
  };

  let watching: (() => void) | undefined;
  const sending = (t: Table): void => {
    watching?.();
    watching = undefined;
    const look = (): void => {
      if (stopped) return;
      const step = t.steps.records;
      if (step?.state !== "done" || !deps.upgrade.unsent) return;
      const left = deps.upgrade.unsent();
      set(t, "records", "done", { ...step.detail, sending: left });
      if (left > 0) watching = deps.later(look, 1000);
    };
    look();
  };

  const records = async (t: Table, preview: Preview | undefined): Promise<void> => {
    const had = t.steps.records;
    if (!carryDue && had?.state === "done") return;
    const before = had?.detail ?? NO_RECORDS;
    if (had?.state !== "done") set(t, "records", "running", before);
    let carried: Carried;
    try {
      const kept = await deps.readOld(t.old.id);
      const lines = [...kept, ...(await deps.upgrade.fromHost(t.old.id))];
      const old = deps.upgrade.carryOwn ? await keysFor(t) : undefined;
      const own = old ? await deps.upgrade.carryOwn?.(old, lines).catch((err: unknown) => deps.debug?.(err)) : undefined;
      deps.apps?.(t.old.id, [...kept, ...(own?.inner ?? [])]);
      const waiting = preview?.waiting ?? before.waiting;
      carried = await deps.upgrade.carryOver(t.old.id, lines, (signed, total) => {
        if (t.steps.records?.state !== "running") return;
        set(t, "records", "running", { ...before, written: signed, total: total + waiting, last: signed });
      });
    } catch (err) {
      set(t, "records", deps.online() ? "failed" : "offline", { ...before, error: messageOf(err) });
      if (preview && preview.office > 0 && !t.steps.intake) set(t, "intake", "waiting", { signed: 0, total: preview.office });
      return;
    }
    carryDue = false;
    t.carried = deps.now();
    if (carried.refused !== undefined) {
      delete t.steps.intake;
      set(t, "records", "failed", { ...NO_RECORDS, refused: carried.refused });
      return;
    }
    const mine = carried.plan.done.filter((c) => c.type !== "garden/name");
    const gated = mine.filter((c) => BY_OFFICE.has(c.type));
    const turnedDown = (carried.turnedDown ?? []).filter((x) => x.type !== "garden/name").length;
    const plain = mine.length - gated.length;
    const office = gated.length - carried.forOffice.length;
    const detail: RecordsDetail = {
      written: plain - turnedDown,
      total: plain + carried.plan.waiting.length,
      waiting: carried.plan.waiting.length,
      last: carried.written,
      ...(turnedDown > 0 ? { turnedDown } : {}),
    };
    set(t, "records", deps.online() ? "done" : "offline", detail);
    sending(t);
    if (gated.length === 0) {
      if (t.steps.intake) {
        delete t.steps.intake;
        save();
        publish();
      }
    } else set(t, "intake", carried.forOffice.length === 0 ? "done" : "waiting", { signed: office, total: gated.length });
  };

  const waitsForWord = (t: Table): boolean => {
    const id = t.steps.identity;
    if (!id || !deps.online()) return false;
    if (Object.values(t.steps).some((step) => step?.state === "offline")) return true;
    if (id.state === "waiting" && id.detail.why === "unchecked") return true;
    if (id.state !== "done") return false;
    return id.detail.link === "unsent" || id.detail.link === "sent" || t.steps.name?.detail.why === "link";
  };

  const pass = async (): Promise<void> => {
    const t = table;
    if (!t) return;
    poll?.();
    poll = undefined;
    failure = undefined;
    busy = true;
    publish();
    try {
      if (await identity(t)) {
        const preview = await about(t);
        await name(t, preview).catch((err: unknown) => set(t, "name", "failed", { ...t.steps.name?.detail, error: messageOf(err) }));
        await standing(t, preview).catch((err: unknown) =>
          set(t, "standing", "failed", { ...(t.steps.standing?.detail ?? NO_STANDING), error: messageOf(err) }),
        );
        await records(t, preview).catch((err: unknown) =>
          set(t, "records", "failed", { ...(t.steps.records?.detail ?? NO_RECORDS), error: messageOf(err) }),
        );
      }
    } catch (err) {
      failure = err;
      set(t, "identity", "failed", { ...t.steps.identity?.detail, why: "error", error: messageOf(err) });
    } finally {
      busy = false;
      save();
      publish();
    }
    if (stopped || table !== t) return;
    if (!waitsForWord(t)) {
      pollMs = POLL_MS;
      polled = 0;
    } else if (polled < POLL_TIMES) {
      polled++;
      poll = deps.later(() => {
        poll = undefined;
        void run().catch(debug);
      }, pollMs);
      pollMs = Math.min(pollMs * 2, POLL_MAX_MS);
    }
  };

  const run = (): Promise<void> => {
    again = true;
    running ??= (async () => {
      try {
        while (again && !stopped) {
          again = false;
          await pass();
        }
        await saving;
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const leftToCarry = (t: Table): boolean => {
    const r = t.steps.records;
    if (r?.state !== "done") return true;
    if (t.steps.intake?.state === "waiting") return true;
    return r.detail.waiting > 0 && deps.now() - (t.carried ?? 0) >= (deps.recarryMs ?? RECARRY_MS);
  };

  const settledAll = (t: Table): boolean => {
    const s = t.steps;
    return (
      s.identity?.state === "done" &&
      s.identity.detail.link === "linked" &&
      s.name?.state === "done" &&
      s.standing?.state === "done" &&
      s.records?.state === "done" &&
      (s.intake === undefined || s.intake.state === "done")
    );
  };

  return {
    city: deps.city,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async begin(old) {
      await loaded;
      if (stopped) return;
      await running?.catch(() => undefined);
      const me = deps.me();
      if (me && !(table?.old.id === old.id && table.did === me.did) && !(await owns(me, old.id, old))) throw refusal(OTHER_PERSON);
      if (table?.old.id !== old.id) table = fresh(old);
      else if (table.old.name === undefined && typeof old.name === "string" && old.name.trim() !== "") table.old.name = old.name.trim();
      given = old;
      carryDue = true;
      polled = 0;
      save();
      publish();
      await run();
      if (failure !== undefined) throw failure;
    },

    async checkName(text) {
      await loaded;
      if (stopped) return "unknown";
      const wanted = text.trim().toLowerCase();
      if (!NAME.test(wanted)) return "bad";
      if (!deps.online()) return "unknown";
      try {
        const holder = await deps.upgrade.holderOf(wanted);
        if (holder === undefined) return "free";
        if (table?.did !== undefined && holder === table.did) return "free";
        if (table?.old.id !== undefined && holder === `${STAND_IN}${table.old.id}`) return "free";
        return "taken";
      } catch {
        return "unknown";
      }
    },

    async setName(text) {
      await loaded;
      if (stopped) return;
      const wanted = text.trim().toLowerCase();
      if (!NAME.test(wanted)) throw refusal(NOT_A_NAME);
      const t = table;
      if (t?.steps.identity?.state !== "done") throw refusal(NO_IDENTITY_YET);
      await running?.catch(() => undefined);
      if (t.steps.name?.state === "done") throw refusal(NAME_HELD);
      t.given = wanted;
      save();
      await run();
      const step = t.steps.name;
      if (step?.state === "waiting" && step.detail.tried === wanted) throw refusal(step.detail.why === "bad" ? NAME_UNUSABLE : NAME_TAKEN);
      if (step?.state === "failed") throw new Error(step.detail.error ?? NAME_UNUSABLE);
    },

    async resume() {
      await loaded;
      if (stopped) return;
      await running?.catch(() => undefined);
      const me = deps.me();
      const others =
        table !== undefined &&
        (table.did !== undefined ? table.did !== me?.did : me !== undefined && !(await owns(me, table.old.id, await keysFor(table))));
      if (others) {
        table = undefined;
        save();
        publish();
      }
      if (!table && me) {
        const [oldId] = await deps.upgrade.ownLinks().catch(() => []);
        if (oldId !== undefined) table = { ...fresh({ id: oldId }), did: me.did, made: false, outcome: "same" };
      }
      if (!table) return saving;
      carryDue = leftToCarry(table);
      polled = 0;
      await run();
    },

    preview: (oldId) => deps.upgrade.preview(oldId),

    wake(why) {
      const t = table;
      if (stopped || !t || settledAll(t)) return;
      polled = 0;
      if ((why === "link" && leftToCarry(t)) || t.steps.intake?.state === "waiting") carryDue = true;
      void run().catch(debug);
    },

    stop() {
      stopped = true;
      poll?.();
      poll = undefined;
      watching?.();
      watching = undefined;
      listeners.clear();
    },
  };
}
