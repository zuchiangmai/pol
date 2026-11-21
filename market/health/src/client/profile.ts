/* 个人资料（「更多 → 个人资料 → 编辑」进「个人档案」，用户 2026-11-18 定）：出生年月、性别，os.box 封好存在本机草稿区，不联网。
   种族也存在这里，但只在 seca 自助检测页问（不在个人档案里显示）。seca 登记要这三样（seca-self-flow.ts）：都有就不再问；
   改了任何一样，让 seca 下次重新登记（changed 回调），免得设备那边还按旧的资料算。身高、体重不放这里：取库里最新的一条，见 personal.tsx。 */
import { ETHNICITIES, type Ethnicity } from "./seca-self-flow.ts";

export interface Profile {
  /** YYYY-MM */
  birth?: string;
  gender?: "Male" | "Female";
  ethnicity?: Ethnicity;
}

export interface ProfileStore {
  get(): Promise<Profile>;
  /** 合并进现有的；格式不对抛错 */
  set(patch: Profile): Promise<void>;
}

const K = "profile";
const BIRTH = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;

export const isComplete = (p: Profile): p is Required<Profile> => !!p.birth && !!p.gender && !!p.ethnicity;

/** 按月算的周岁：生日那个月起就算过了 */
export function ageOf(birth: string, now: number): number {
  const [y, m] = birth.split("-").map(Number);
  /* 按当地日历：时差几个小时不该让年龄差一岁 */
  const d = new Date(now);
  return Math.max(0, d.getFullYear() - (y as number) - (d.getMonth() + 1 < (m as number) ? 1 : 0));
}

export function createProfile(d: {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  /** 资料真的变了：让 seca 重新登记 */
  changed(): void | Promise<void>;
}): ProfileStore {
  const get = async (): Promise<Profile> => {
    const raw = await d.scratch.get(K);
    if (raw == null) return {};
    try {
      const v = (await d.box.open(raw)) as Profile;
      return {
        ...(typeof v.birth === "string" && BIRTH.test(v.birth) ? { birth: v.birth } : {}),
        ...(v.gender === "Male" || v.gender === "Female" ? { gender: v.gender } : {}),
        ...(ETHNICITIES.includes(v.ethnicity as Ethnicity) ? { ethnicity: v.ethnicity } : {}),
      };
    } catch {
      return {};
    }
  };
  /* 一个接一个写：连点几下时，每次都读旧值合并再写，同时进行的会互相盖掉 */
  let chain: Promise<unknown> = Promise.resolve();
  const apply = async (patch: Profile): Promise<void> => {
    if (patch.birth !== undefined && !BIRTH.test(patch.birth)) throw new Error("birth");
    if (patch.gender !== undefined && patch.gender !== "Male" && patch.gender !== "Female") throw new Error("gender");
    if (patch.ethnicity !== undefined && !ETHNICITIES.includes(patch.ethnicity)) throw new Error("ethnicity");
    const old = await get();
    const next = { ...old, ...patch };
    if (next.birth === old.birth && next.gender === old.gender && next.ethnicity === old.ethnicity) return;
    await d.scratch.set(K, await d.box.seal(next));
    await d.changed();
  };
  return {
    get,
    set(patch) {
      const run = chain.then(() => apply(patch));
      chain = run.catch(() => {});
      return run;
    },
  };
}
