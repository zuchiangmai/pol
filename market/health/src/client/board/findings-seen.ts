const KEY = "findings-seen";

interface SeenStore {
  get(key: string): Promise<unknown>;
  set(key: string, json: unknown): Promise<unknown>;
}

export interface FindingsSeen {
  read(): Promise<number>;
  mark(upTo: number): Promise<void>;
}

export const findingsSeen = (kept: SeenStore): FindingsSeen => ({
  async read() {
    const x = await kept.get(KEY).catch(() => 0);
    return typeof x === "number" && Number.isSafeInteger(x) && x > 0 ? x : 0;
  },
  async mark(upTo) {
    await kept.set(KEY, upTo);
  },
});
