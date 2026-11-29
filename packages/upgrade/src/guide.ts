import type { Source } from "@pol/app-kit/source";
import type { OldIdentity } from "./identity.ts";
import { type NameCheck, type Preview, type Snapshot, stepOf, type UpgradeModel } from "./model.ts";
import type { OldEntry } from "./old.ts";
import { parseOldKey } from "./oldKey.ts";

/** An old identity the person may upgrade as. */
export interface Found {
  /** Its V0.2 number. */
  readonly id: string;
  /** The name V0.2 knew it by: the keyring's, else the city's. */
  readonly name?: string;
  /** It came from an old recovery key read on this page (`readKey`), not from V0.2's keyring in this browser. */
  readonly typed?: boolean;
  /** What the city knows of it; absent until the city has answered, and while it cannot be asked. */
  readonly preview?: Preview;
}

/** The table's snapshot, and beside it whom the person may go on as. */
export interface GuideSnapshot extends Snapshot {
  /**
   * V0.2's keyring in this browser, the identity V0.2 had open first, then the one `readKey` gave; undefined until
   * the keyring has been read.
   */
  readonly found: readonly Found[] | undefined;
}

/**
 * What reading an old recovery key gave: the identity's number (it is in `found` from then on), or why it is not a
 * key: nothing was typed, or what was typed is not one (a character is wrong).
 */
export type KeyRead = { readonly id: string } | { readonly refused: "empty" | "wrong" };

export interface GuideApi {
  /** The source: the same object until something changes. */
  readonly getSnapshot: () => GuideSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads what the person typed or pasted as their V0.2 recovery key; spaces and line breaks do not count. */
  readKey(text: string): Promise<KeyRead>;
  /** Begins, or goes on, as one of `found` (the table's `begin`): how far it came is in the snapshot. */
  begin(id: string): Promise<void>;
  /** Checks whether a name can be taken in the city now (the table's `checkName`). */
  checkName(name: string): Promise<NameCheck>;
  /** Gives the name the name step asks for (the table's `setName`). */
  setName(name: string): Promise<void>;
}

/** The name the row's guide goes by: its interface plugin's key in `main` and the key of its page at /upgrade, and the plugin that provides it. */
export const GUIDE = "upgrade";

/**
 * The guide as its interface plugin is given it (src/client): the snapshot as a source, and its actions. The
 * service model.upgrade, provided by the device row while the guide is made (device.ts).
 */
export interface GuideModel {
  readonly sources: { readonly guide: Source<GuideSnapshot> };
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

/** The guide in the shape its interface plugin is given. */
export function guideModel(guide: GuideApi): GuideModel {
  return {
    sources: { guide: { getSnapshot: guide.getSnapshot, subscribe: guide.subscribe } },
    readKey: (text) => guide.readKey(text),
    begin: (id) => guide.begin(id),
    checkName: (name) => guide.checkName(name),
    setName: (name) => guide.setName(name),
  };
}

interface GuideDeps {
  olds(): Promise<readonly OldEntry[]>;
  readonly debug?: (err: unknown) => void;
}

export interface UpgradeGuideModel extends GuideApi {
  /** Ends it with its row: nothing is told afterwards, and the typed key is let go. */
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
