import type { ProfileSetting, Stamp } from "./lib/health/db/sync.ts";
import { BIRTH, ETHNICITIES, type Ethnicity } from "./lib/health/profile-values.ts";

export interface Profile {
  birth?: string;
  gender?: "Male" | "Female";
  ethnicity?: Ethnicity;
}

export interface ProfileStore {
  get(): Promise<Profile>;
  set(patch: Profile): Promise<void>;
  synced(): Promise<ProfileSetting | undefined>;
  take(p: ProfileSetting): Promise<void>;
}

const K = "profile";

export const isComplete = (p: Profile): p is Required<Profile> => !!p.birth && !!p.gender && !!p.ethnicity;

export function ageOf(birth: string, now: number): number {
  const [y, m] = birth.split("-").map(Number);
  const d = new Date(now);
  return Math.max(0, d.getFullYear() - (y as number) - (d.getMonth() + 1 < (m as number) ? 1 : 0));
}

export function createProfile(d: {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  changed(): void | Promise<void>;
  kept?: () => void;
  stamp?: () => Promise<Stamp>;
}): ProfileStore {
  const read = async (): Promise<{ p: Profile; stamp: Stamp | null } | null> => {
    const raw = await d.scratch.get(K);
    if (raw == null) return null;
    try {
      const v = (await d.box.open(raw)) as Profile & Partial<Stamp>;
      return {
        p: {
          ...(typeof v.birth === "string" && BIRTH.test(v.birth) ? { birth: v.birth } : {}),
          ...(v.gender === "Male" || v.gender === "Female" ? { gender: v.gender } : {}),
          ...(ETHNICITIES.includes(v.ethnicity as Ethnicity) ? { ethnicity: v.ethnicity } : {}),
        },
        stamp: typeof v.set_at === "string" && typeof v.set_by === "string" ? { set_at: v.set_at, set_by: v.set_by } : null,
      };
    } catch {
      return null;
    }
  };
  const get = async (): Promise<Profile> => (await read())?.p ?? {};
  const same = (a: Profile, b: Profile) => a.birth === b.birth && a.gender === b.gender && a.ethnicity === b.ethnicity;
  const another = (next: Profile, old: Profile) =>
    (old.birth !== undefined && next.birth !== old.birth) ||
    (old.gender !== undefined && next.gender !== old.gender) ||
    (old.ethnicity !== undefined && next.ethnicity !== old.ethnicity);
  let chain: Promise<unknown> = Promise.resolve();
  const apply = async (patch: Profile): Promise<void> => {
    if (patch.birth !== undefined && !BIRTH.test(patch.birth)) throw new Error("birth");
    if (patch.gender !== undefined && patch.gender !== "Male" && patch.gender !== "Female") throw new Error("gender");
    if (patch.ethnicity !== undefined && !ETHNICITIES.includes(patch.ethnicity)) throw new Error("ethnicity");
    const old = await get();
    const next = { ...old, ...patch };
    if (same(next, old)) return;
    const stamp = d.stamp ? await d.stamp() : null;
    await d.scratch.set(K, await d.box.seal({ ...next, ...stamp }));
    d.kept?.();
    if (another(next, old)) await d.changed();
  };
  const take = async (p: ProfileSetting): Promise<void> => {
    const old = await get();
    const next: Profile = {
      ...(p.birth !== undefined ? { birth: p.birth } : {}),
      ...(p.gender === "Male" || p.gender === "Female" ? { gender: p.gender } : {}),
      ...(p.ethnicity !== undefined ? { ethnicity: p.ethnicity as Ethnicity } : {}),
    };
    await d.scratch.set(K, await d.box.seal({ ...next, set_at: p.set_at, set_by: p.set_by }));
    if (another(next, old)) await d.changed();
  };
  return {
    get,
    set(patch) {
      const run = chain.then(() => apply(patch));
      chain = run.catch(() => {});
      return run;
    },
    async synced() {
      const r = await read();
      if (!r) return undefined;
      return { ...(r.stamp ?? { set_at: "0", set_by: "" }), ...r.p };
    },
    take(p) {
      const run = chain.then(() => take(p));
      chain = run.catch(() => {});
      return run;
    },
  };
}
