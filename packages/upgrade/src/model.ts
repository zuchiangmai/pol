// The upgrade of one V0.2 identity on this device, as one table of steps
// (zumind 整理/2026-11-20-升级插件-设计.md, section 三). Whatever way in the
// person took (V0.2's keyring in this browser, or their old recovery key),
// the same steps follow, in this order:
//
//   identity  the did:zu the old identity continues as: asked of the city
//             first (continuity.ts), made here or taken again, and linked to
//             the old identity both ways (v02/from). Its recovery key is the
//             identity side's to show; the step only says one was made.
//   name      their name in the city (garden/name): the old short name, taken
//             by itself once the city links them; else a name they give.
//   standing  entering the city and the roles: the device signs the join for
//             someone on V0.2's roster, the city admits and gives roles back.
//   records   what they wrote in V0.2, signed again (`carryOver`).
//   intake    only for someone with Social Layer grants or follows: those
//             wait for an office and are signed once the city gives it back.
//
// The model gives a view two things (zumind 整理/2026-11-20-前端质量标准.md,
// section 三): a source, `getSnapshot` and `subscribe`, whose snapshot is the
// same object until something changes; and actions, which throw a sentence
// for the person (`refusal`) when they cannot be done.
//
// The table is kept on the device (ModelDeps.table: ctx.data under the
// upgrade row's grant), written after every change, so a reload goes on from
// where it stopped. A pass over the steps runs each of them again: each first
// looks at what holds already (the keys on the device, the records in its
// store, the city's word), so running twice changes nothing. With no way to
// the city a step that needs it says `offline` and the pass is run again when
// the link is up (`wake`), as it is when the city admits the person or gives
// a role back. Nothing here keeps an old key: the keyring is read again when
// it is needed, and a recovery key the person typed is held only as long as
// the page.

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
  /** The old identity with its keys, as `begin` was given it: in memory only. */
  let given: OldIdentity | undefined;
  let busy = false;
  let running: Promise<void> | undefined;
  let again = false;
  /** The records are to be carried over on the next pass: asked for, or something they wait for may have changed. */
  let carryDue = false;
  /** What stopped the identity step in the last pass, for `begin` to throw. */
  let failure: unknown;
  let poll: (() => void) | undefined;
  let pollMs = POLL_MS;
  let polled = 0;
  let stopped = false;
  let saving: Promise<void> = Promise.resolve();

  const debug = (err: unknown): void => deps.debug?.(err);

  // ------------------------------------------------------ table and snapshot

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
    // The same object until something changes.
    if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  /** Writes the table down as it is now, one write after another. */
  const save = (): void => {
    const copy = table === undefined ? undefined : (JSON.parse(JSON.stringify(table)) as Table);
    saving = saving.then(() => deps.table.save(copy)).catch(debug);
  };

  /** One step's state and detail; the time moves only when they change. */
  const set = <Id extends StepId>(t: Table, id: Id, state: StepState, detail: Extract<Step, { readonly id: Id }>["detail"]): void => {
    const steps = t.steps as Record<string, { state: StepState; detail: unknown; at: number } | undefined>;
    const had = steps[id];
    // `undefined` members are left out, as the table is kept.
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
      // A step that was running when the page closed did not end: it runs again.
      const steps = kept.steps as Record<string, { readonly state: StepState } | undefined>;
      for (const [id, step] of Object.entries(steps)) if (step?.state === "running") steps[id] = { ...step, state: "waiting" };
      table = kept;
      publish();
    })
    .catch(debug);

  // ----------------------------------------------------------------- steps

  /** The old identity with its keys: the one `begin` was given, else V0.2's keyring on this origin, read again. */
  const keysFor = async (t: Table): Promise<OldIdentity | undefined> => {
    if (given?.id === t.old.id) return given;
    return (await deps.olds().catch(() => [])).find((o) => o.id === t.old.id);
  };

  /** What the city says of the old identity, asked once a pass; what it said before when it cannot be asked now. */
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

  /**
   * Whether the identity on this device is an old identity's own: by a link it signed for it, or by its key (`old`
   * is the old identity with its keys, when they are at hand).
   */
  const owns = async (me: { readonly pub: string }, oldId: string, old: OldIdentity | undefined): Promise<boolean> =>
    (await deps.upgrade.ownLink(oldId)) !== "none" || (old !== undefined && (await zuPubOf(old)) === me.pub);

  /** The did:zu on this device and its link to the old identity; false while the steps after it cannot go on. */
  const identity = async (t: Table): Promise<boolean> => {
    const me = deps.me();
    if (!me) {
      // No identity on this device (none yet, or the person signed out): the city is asked where the old one went.
      delete t.did;
      delete t.made;
      const old = await keysFor(t);
      if (!old) {
        set(t, "identity", "waiting", { why: "old-key" });
        return false;
      }
      // What the last pass said, but not that the directory has the genesis: a page loaded again asks it afresh.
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
      // An identity is on this device already: the steps go on only when it is this old identity's own.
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
    // The two-way link: signed here with the old key, unless this device holds one already.
    let sent = await deps.upgrade.ownLink(t.old.id);
    let denied: unknown;
    if (sent === "none") {
      const old = await keysFor(t);
      if (!old) {
        // No key at hand to sign the link. When the city holds the old identity as another DID's, that is the answer;
        // else the person gives the old key again (`begin`).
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
        // "deny": the city holds this old identity as another DID's (host.ts); what it says is read below.
        if (wordOf(err) !== "deny") {
          failure = err;
          set(t, "identity", "failed", { did, made, why: "error", error: messageOf(err) });
          return false;
        }
        denied = err;
      }
      sent = await deps.upgrade.ownLink(t.old.id);
    }
    // The city's word on the link, asked until it has one.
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
    // The link is signed: the old key has done all it is for, and is let go of.
    given = undefined;
    t.outcome = made ? "new" : "same";
    set(t, "identity", "done", { did, made, ...(link === undefined ? {} : { link }), ...(code === undefined ? {} : { code }) });
    return true;
  };

  /** Their name in the city: the old short name by itself, else the one the person gives. */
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
    // A link the city refused gives them no old short name: the city keeps it for whoever it says continues the old identity.
    else if (handle && handle.name !== t.lost && link !== "refused") {
      // It is asked for once the city has said so, which is a moment after it took the link. Until then the name's
      // holder is their stand-in.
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
      // Someone took it in V0.3 before the city kept it for them: theirs stays theirs.
      if (holder !== undefined && holder !== t.did) t.lost = handle.name;
      else want = { name: handle.name, from: { id: handle.id, at: handle.at } };
    }
    if (!want) {
      // Whether they had a short name is the city's to say; until it has, nothing is asked of the person.
      if (!preview) set(t, "name", deps.online() ? "waiting" : "offline", {});
      else {
        const had = t.steps.name?.detail;
        const why = had?.why === "bad" || had?.why === "taken" ? had.why : handle ? "taken" : "none";
        set(t, "name", "waiting", { ...old, why, ...(had?.tried === undefined ? {} : { tried: had.tried }) });
      }
      return;
    }
    const had = t.steps.name?.detail;
    // Keep the asking reason while a person-given name is checked with the city so the name screen stays mounted until
    // the city accepts it (done) or turns it down (waiting with tried). Automatic old-handle claims have no asking `why`.
    const asking = t.given !== undefined ? (had?.why && had.why !== "link" ? had.why : "none") : undefined;
    set(t, "name", "running", { name: want.name, ...old, ...(asking === undefined ? {} : { why: asking }) });
    try {
      await deps.upgrade.takeName(want.name, want.from);
      delete t.given;
      set(t, "name", "done", { name: want.name, ...old });
    } catch (err) {
      const word = wordOf(err);
      // The old short name turned down while the host's names still hold it for the old identity's stand-in (or for
      // no one, or for them): the city has not yet signed who continues its owner (its v02/link comes a moment after
      // the host takes the person's v02/from). Asked for again on the next pass, when the city admits them.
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

  /** Entering the city and the roles: the join is signed here for someone on the roster; the city does the rest. */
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
      // The city gives each of the roster's roles back once, after it admits: one not given yet is on its way.
      const owed = (roster?.roles ?? []).filter((role) => !s.given.includes(role) && !s.roles.includes(role));
      set(t, "standing", owed.length > 0 && id.link === "linked" ? "waiting" : "done", base);
      return;
    }
    if (!s.loaded || !roster) return set(t, "standing", deps.online() ? "waiting" : "offline", base);
    // Someone V0.2's roster does not list has nothing to be given back: they ask in 护照 like anyone.
    if (!roster.member) return set(t, "standing", "done", base);
    if (s.asked === "left") return set(t, "standing", "done", { ...base, left: true });
    if (s.asked === "waiting") return set(t, "standing", "waiting", { ...base, asked: true });
    if (id.link === "refused") return set(t, "standing", "failed", { ...base, ...(id.code === undefined ? {} : { refused: id.code }) });
    // The join is signed once the city holds the link: it admits from the roster by that link.
    if (id.link !== "linked") return set(t, "standing", deps.online() ? "waiting" : "offline", base);
    set(t, "standing", "running", base);
    try {
      const word = await deps.upgrade.join();
      if (word === "left") set(t, "standing", "done", { ...base, left: true });
      else if (word === "resident") again = true;
      else set(t, "standing", "waiting", { ...base, asked: true });
    } catch (err) {
      // A governance record needs the host's word: with no way to the city nothing is kept, and it is signed later.
      if (waits(err)) set(t, "standing", "offline", base);
      else set(t, "standing", "failed", { ...base, error: messageOf(err) });
    }
  };

  /**
   * After the records are signed here: how many the city has not kept yet, looked at each second until it has them
   * all (RecordsDetail.sending), so the person sees them arrive rather than a step that seems to wait.
   */
  let watching: (() => void) | undefined;
  const sending = (t: Table): void => {
    watching?.();
    watching = undefined;
    const look = (): void => {
      // Stopped, the row's services are gone: a pass that ends after stop() must not start counting again.
      if (stopped) return;
      const step = t.steps.records;
      if (step?.state !== "done" || !deps.upgrade.unsent) return;
      const left = deps.upgrade.unsent();
      set(t, "records", "done", { ...step.detail, sending: left });
      if (left > 0) watching = deps.later(look, 1000);
    };
    look();
  };

  /** What they wrote in V0.2, signed again; and the grants and follows that wait for an office. */
  const records = async (t: Table, preview: Preview | undefined): Promise<void> => {
    const had = t.steps.records;
    if (!carryDue && had?.state === "done") return;
    const before = had?.detail ?? NO_RECORDS;
    // Looked at again, a step that is done stays done: the snapshot's `busy` says a pass is running.
    if (had?.state !== "done") set(t, "records", "running", before);
    let carried: Carried;
    try {
      const kept = await deps.readOld(t.old.id);
      const lines = [...kept, ...(await deps.upgrade.fromHost(t.old.id))];
      // What they sealed for themself (zumind 0166): only with their old key at hand, and never in the way of the rest.
      const old = deps.upgrade.carryOwn ? await keysFor(t) : undefined;
      const own = old ? await deps.upgrade.carryOwn?.(old, lines).catch((err: unknown) => deps.debug?.(err)) : undefined;
      deps.apps?.(t.old.id, [...kept, ...(own?.inner ?? [])]);
      // As it goes: 正在重签 a / b (owner 2026-11-21: 「显示重签的条数，这样类似于一种进度感」).
      // What waits for others is known before the pass from the city's preview, after it from the pass itself.
      const waiting = preview?.waiting ?? before.waiting;
      carried = await deps.upgrade.carryOver(t.old.id, lines, (signed, total) => {
        if (t.steps.records?.state !== "running") return;
        set(t, "records", "running", { ...before, written: signed, total: total + waiting, last: signed });
      });
    } catch (err) {
      // Which V0.2 city this was is read from the city's roster, which a device that never reached the city lacks.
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
    // The name is the name step's; a grant or a follow is the intake's.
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
    // Signed here with no way to the city: they are sent by themselves, and the host's own copy is read on a later pass.
    set(t, "records", deps.online() ? "done" : "offline", detail);
    // Then, until the city has kept them all: 正在交给本城 · 本城已收到 x / y.
    sending(t);
    if (gated.length === 0) {
      if (t.steps.intake) {
        delete t.steps.intake;
        save();
        publish();
      }
    } else set(t, "intake", carried.forOffice.length === 0 ? "done" : "waiting", { signed: office, total: gated.length });
  };

  // ------------------------------------------------------------------ passes

  /**
   * Whether the city is to be asked again by itself, after a while: it can be reached, and a word of its own is on
   * its way that no record's arrival will tell of, or it could not say just now (a host that is still starting).
   * With no way to the city nothing is asked: the pass runs again when the link is up (`wake`).
   */
  const waitsForWord = (t: Table): boolean => {
    const id = t.steps.identity;
    if (!id || !deps.online()) return false;
    if (Object.values(t.steps).some((step) => step?.state === "offline")) return true;
    if (id.state === "waiting" && id.detail.why === "unchecked") return true;
    if (id.state !== "done") return false;
    // The city's word on the link, and then its word on who continues the old identity (the name step waits for that).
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
        // One step that breaks does not stop the next: each stands by itself.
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

  /** Runs a pass after whatever asked for it; a pass asked for while one runs is run once that one has ended. */
  const run = (): Promise<void> => {
    again = true;
    running ??= (async () => {
      try {
        while (again && !stopped) {
          again = false;
          await pass();
        }
        // An action ends once the table is written down as the pass left it.
        await saving;
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  /**
   * Whether a start or a link coming back has something to carry over: the records step is not done (never ran,
   * offline, failed), a grant or follow waits for an office, or some records wait for others to upgrade and the
   * last carry was a while ago. A device that carried everything reads V0.2's records and the host's copy no more.
   */
  const leftToCarry = (t: Table): boolean => {
    const r = t.steps.records;
    if (r?.state !== "done") return true;
    if (t.steps.intake?.state === "waiting") return true;
    return r.detail.waiting > 0 && deps.now() - (t.carried ?? 0) >= (deps.recarryMs ?? RECARRY_MS);
  };

  /** Whether nothing is left that the city or the link could move: every step done, the link held by the city. */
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
      // A table of someone who is no longer the person on this device is not theirs to go on with; nor is one that
      // made nothing yet (it waited for the city) once the device holds an identity that is not the old one's own.
      const others =
        table !== undefined &&
        (table.did !== undefined ? table.did !== me?.did : me !== undefined && !(await owns(me, table.old.id, await keysFor(table))));
      if (others) {
        table = undefined;
        save();
        publish();
      }
      if (!table && me) {
        // Upgraded before there was a table, or on another device: the link this device holds says for which old identity.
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
      // What was signed with no way to the city is read against the host's copy; an office given back lets the intake be signed.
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

// ------------------------------------------------ for the page that is there

/**
 * The snapshot in the words of the welcome that continues a V0.2 identity (apps/web continue-page.ts), until a view
 * of the steps replaces that page; undefined while the identity step has no outcome to tell.
 */
