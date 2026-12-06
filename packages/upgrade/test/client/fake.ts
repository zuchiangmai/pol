import { hookOf } from "@pol/ui/testing";
import type { UpgradeGuideProps } from "../../src/client/guide.tsx";
import { createUpgradeWords } from "../../src/client/words.ts";
import type { Found, GuideApi, GuideSnapshot, KeyRead } from "../../src/guide.ts";
import type { NameCheck, Preview, Step, StepId, StepState } from "../../src/model.ts";

export interface FakeGuide extends GuideApi {
  readonly calls: string[];
  set(next: Partial<GuideSnapshot>): void;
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
    ...(handle === "" ? {} : { handle: { name: handle, id: "c".repeat(64), at: 1 } }),
    ...rest,
  };
}

export const LOGAN: Found = { id: OLD_ID, name: "Logan", preview: preview() };

export const UNDER_WAY = { id: OLD_ID, name: "Logan" } as const;

type Over<Id extends StepId> = {
  readonly state?: StepState;
  readonly detail?: Partial<Extract<Step, { readonly id: Id }>["detail"]>;
};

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
