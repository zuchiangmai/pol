/* 顾客备注（需求 2，用户 2026-11-14 决定）：服务人员给自己扫过的顾客设一个本地暱称，按身份号存，
   只在这台设备上，不联网、不同步。V0.2 用 os.box 封好放草稿区；pol 里由应用存进 ctx.data（本机、加密），
   这里只是 V0.2 的 Notes 接口，读写都交给应用的 api。不放界面文字。 */
import type { HealthDeskApi } from "@pol/app-kit/views/health-desk";

export { NOTE_MAX } from "@pol/app-kit/views/health-desk";

/** 身份号的后四码，没备注时界面显示用 */
export const tailOf = (uid: string): string => uid.slice(-4);

export interface Notes {
  /** 没有备注是 null */
  get(uid: string): Promise<string | null>;
  /** 空白的删掉这一条 */
  set(uid: string, text: string): Promise<void>;
}

export function createNotes(api: Pick<HealthDeskApi, "note" | "setNote">): Notes {
  return {
    get: async (uid) => api.note(uid) || null,
    set: (uid, text) => api.setNote(uid, text),
  };
}
