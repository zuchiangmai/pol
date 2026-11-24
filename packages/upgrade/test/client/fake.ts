// A fake of the guide's model (src/guide.ts), for the tests of the interface:
// a snapshot a test sets, the calls the view made, and actions a test may
// give. The snapshot is the same object until `set` is called, as the model's
// is. The steps and previews are of the object layer's own shapes (model.ts).

import { hookOf } from "@pol/ui/testing";
import type { UpgradeGuideProps } from "../../src/client/guide.tsx";
import { createUpgradeWords } from "../../src/client/words.ts";
import type { Found, GuideApi, GuideSnapshot, KeyRead } from "../../src/guide.ts";
import type { NameCheck, Preview, Step, StepId, StepState } from "../../src/model.ts";

export interface FakeGuide extends GuideApi {
  /** What the view called, in order: "begin <id>", "checkName <name>", "setName <name>", "readKey <text>". */
  readonly calls: string[];
  /** Changes the snapshot and tells whoever follows it. */
  set(next: Partial<GuideSnapshot>): void;
  /** How many follow the snapshot now. */
  followers(): number;
}

export interface FakeActions {
  readKey?: (text: string) => Promise<KeyRead> | KeyRead;
  begin?: (id: string, fake: FakeGuide) => Promise<void> | void;
  checkName?: (name: string, fake: FakeGuide) => Promise<NameCheck> | NameCheck;
  setName?: (name: string, fake: FakeGuide) => Promise<void> | void;
}

export const OLD_ID = "a".repeat(64);
export const OTHER_ID = "b".repeat(64);

/** What the city says of an old identity: a coordinator with the short name logan and 128 records, unless said otherwise. */
export function preview(over: Partial<Omit<Preview, "handle">> & { readonly handle?: string } = {}): Preview {
  const { handle = "logan", ...rest } = over;
  return {
    id: OLD_ID,
    member: true,
    roles: ["coordinator"],
    records: 128,
    waiting: 0,
    office: 0,
    link: { state: "none" },
    // An empty name: the person had no short name.
    ...(handle === "" ? {} : { handle: { name: handle, id: "c".repeat(64), at: 1 } }),
    ...rest,
  };
}

/** Logan, as V0.2's keyring and the city know them. */
export const LOGAN: Found = { id: OLD_ID, name: "Logan", preview: preview() };

export const UNDER_WAY = { id: OLD_ID, name: "Logan" } as const;

type Over<Id extends StepId> = {
  readonly state?: StepState;
  readonly detail?: Partial<Extract<Step, { readonly id: Id }>["detail"]>;
};

/**
 * The steps of an upgrade that has its identity, each done unless the test says otherwise (what it gives of a detail
 * is laid over the done one's); intake is in the list only when the test names it.
 */
export function steps(over: { readonly [Id in StepId]?: Over<Id> } = {}): Step[] {
  const list: Step[] = [
    {
      id: "identity",
      state: over.identity?.state ?? "done",
      detail: { did: "did:zu:new", made: false, link: "linked", ...over.identity?.detail },
      at: 1,
    },
    { id: "name", state: over.name?.state ?? "done", detail: { name: "logan", ...over.name?.detail }, at: 1 },
    {
      id: "standing",
      state: over.standing?.state ?? "done",
      detail: { member: true, resident: true, roles: ["coordinator"], given: ["coordinator"], ...over.standing?.detail },
      at: 1,
    },
    {
      id: "records",
      state: over.records?.state ?? "done",
      detail: { written: 128, total: 128, waiting: 0, last: 128, ...over.records?.detail },
      at: 1,
    },
  ];
  if (over.intake)
    list.push({ id: "intake", state: over.intake.state ?? "waiting", detail: { signed: 0, total: 2, ...over.intake.detail }, at: 1 });
  return list;
}

export function fakeGuide(first: Partial<GuideSnapshot> = {}, actions: FakeActions = {}): FakeGuide {
  let snapshot: GuideSnapshot = { found: [], old: undefined, outcome: undefined, busy: false, steps: [], ...first };
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const fake: FakeGuide = {
    calls,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next) {
      snapshot = { ...snapshot, ...next };
      for (const listener of [...listeners]) listener();
    },
    followers: () => listeners.size,
    async readKey(text) {
      calls.push(`readKey ${text}`);
      return (await actions.readKey?.(text)) ?? { refused: "wrong" };
    },
    async begin(id) {
      calls.push(`begin ${id}`);
      await actions.begin?.(id, fake);
    },
    async checkName(name) {
      calls.push(`checkName ${name}`);
      return (await actions.checkName?.(name, fake)) ?? "unknown";
    },
    async setName(name) {
      calls.push(`setName ${name}`);
      await actions.setName?.(name, fake);
    },
  };
  return fake;
}

/** What the guide's registration gives it of a guide (src/client/index.ts): the snapshot as a hook, and the actions. */
export function propsOf(guide: GuideApi): Pick<UpgradeGuideProps, "useGuide" | "words" | "readKey" | "begin" | "checkName" | "setName"> {
  return {
    useGuide: hookOf<GuideSnapshot>(guide),
    words: createUpgradeWords(),
    readKey: (text) => guide.readKey(text),
    begin: (id) => guide.begin(id),
    checkName: (name) => guide.checkName(name),
    setName: (name) => guide.setName(name),
  };
}
