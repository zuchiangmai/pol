import type { Source } from "@pol/app-kit/source";
import { type UpgradeCommands, upgradeCommands } from "./commands.ts";
import type { OldIdentity } from "./identity.ts";
import { type NameCheck, type Preview, type Snapshot, stepOf, type UpgradeModel } from "./model.ts";
import type { OldEntry } from "./old.ts";
import { parseOldKey } from "./oldKey.ts";

export interface Found {
  readonly id: string;
  readonly name?: string;
  readonly typed?: boolean;
  readonly preview?: Preview;
}

export interface GuideSnapshot extends Snapshot {
  readonly found: readonly Found[] | undefined;
}

export type KeyRead = { readonly id: string } | { readonly refused: "empty" | "wrong" };

export interface GuideApi {
  readonly getSnapshot: () => GuideSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readKey(text: string): Promise<KeyRead>;
  begin(id: string): Promise<void>;
  checkName(name: string): Promise<NameCheck>;
  setName(name: string): Promise<void>;
}

export const GUIDE = "upgrade";

export interface GuideModel {
  readonly sources: { readonly guide: Source<GuideSnapshot> };
  readonly commands: UpgradeCommands;
  readKey(text: string): Promise<KeyRead>;
  begin(id: string): Promise<void>;
  checkName(name: string): Promise<NameCheck>;
  setName(name: string): Promise<void>;
}

declare module "cordis" {
  interface Context {
    "model.upgrade": GuideModel;
  }
}

export function guideModel(guide: GuideApi): GuideModel {
  const readKey = (text: string) => guide.readKey(text);
  const begin = (id: string) => guide.begin(id);
  const checkName = (name: string) => guide.checkName(name);
  const setName = (name: string) => guide.setName(name);
  return {
    sources: { guide: { getSnapshot: guide.getSnapshot, subscribe: guide.subscribe } },
    commands: upgradeCommands({
      snapshot: guide.getSnapshot,
      readKey,
      begin,
      checkName,
      setName,
    }),
    readKey,
    begin,
    checkName,
    setName,
  };
}

interface GuideDeps {
  olds(): Promise<readonly OldEntry[]>;
  readonly debug?: (err: unknown) => void;
}

export interface UpgradeGuideModel extends GuideApi {
  stop(): void;
}

export function upgradeGuide(model: UpgradeModel, deps: GuideDeps): UpgradeGuideModel {
  let ring: readonly OldEntry[] | undefined;
  let reading: Promise<void> | undefined;
  let typed: OldIdentity | undefined;
  const previews = new Map<string, Preview>();
  const asking = new Set<string>();
  let steps = model.getSnapshot();
  let snapshot: GuideSnapshot = { ...steps, found: undefined };
  const listeners = new Set<() => void>();
  let stopped = false;

  const debug = (err: unknown): void => deps.debug?.(err);

  const entry = (id: string, named: string | undefined, key: boolean): Found => {
    const preview = previews.get(id);
    const name = named?.trim() || preview?.name;
    return { id, ...(name ? { name } : {}), ...(key ? { typed: true } : {}), ...(preview ? { preview } : {}) };
  };

  const publish = (): void => {
    if (stopped) return;
    const found =
      ring === undefined
        ? undefined
        : [
            ...ring.filter((old) => old.id !== typed?.id).map((old) => entry(old.id, old.name, false)),
            ...(typed ? [entry(typed.id, undefined, true)] : []),
          ];
    snapshot = { ...steps, found };
    for (const listener of [...listeners]) listener();
  };

  const ask = (id: string): void => {
    if (stopped || asking.has(id)) return;
    asking.add(id);
    model.preview(id).then(
      (preview) => {
        asking.delete(id);
        if (!preview || JSON.stringify(preview) === JSON.stringify(previews.get(id))) return;
        previews.set(id, preview);
        publish();
      },
      (err: unknown) => {
        asking.delete(id);
        debug(err);
      },
    );
  };

  const read = (): Promise<void> => {
    reading ??= deps
      .olds()
      .catch((err: unknown): readonly OldEntry[] => {
        debug(err);
        return [];
      })
      .then((olds) => {
        ring = olds;
        publish();
        for (const old of olds) ask(old.id);
      });
    return reading;
  };

  const unfollow = model.subscribe(() => {
    steps = model.getSnapshot();
    publish();
  });

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (ring === undefined) void read();
      else for (const old of snapshot.found ?? []) if (!old.preview) ask(old.id);
      return () => void listeners.delete(listener);
    },

    async readKey(text) {
      const key = parseOldKey(text);
      if ("reason" in key) return { refused: key.reason === "empty" ? "empty" : "wrong" };
      await read();
      typed = key.old;
      publish();
      ask(key.old.id);
      const identity = stepOf(steps, "identity");
      if (steps.old?.id === key.old.id && identity?.state === "waiting" && identity.detail.why === "old-key") {
        void model.begin(key.old).catch(debug);
      }
      return { id: key.old.id };
    },

    async begin(id) {
      await read();
      const old = typed?.id === id ? typed : ring?.find((o) => o.id === id);
      if (!old) throw new Error(`the old identity ${id} is not on this device`);
      const name = snapshot.found?.find((f) => f.id === id)?.name;
      await model.begin(name === undefined ? old : { ...old, name });
    },

    checkName: (name) => model.checkName(name),
    setName: (name) => model.setName(name),

    stop() {
      stopped = true;
      unfollow();
      listeners.clear();
      typed = undefined;
    },
  };
}
