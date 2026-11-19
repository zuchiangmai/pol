/* 最近扫码（2026-11-15 用户提出）：服务人员扫过的顾客，在这台设备上留一份，顾客换设备检测时不必再让他打开手机扫一次。
   只在这台设备上，不联网、不同步。最多 20 人、留 24 小时。V0.2 用 os.box 封好放草稿区；pol 里由应用存进
   ctx.data（本机、加密）并核对、丢掉过期的，这里只是 V0.2 的 Recent 接口。不放界面文字。 */
import type { DeskSeen, HealthDeskApi } from "@pol/app-kit/views/health-desk";

export { RECENT_MAX, RECENT_MS } from "@pol/app-kit/views/health-desk";

export type Seen = DeskSeen;

export interface Recent {
  /** 新的在前，已丢掉过期的 */
  list(): Promise<Seen[]>;
  /** 扫到了：同一个人只留最新的一条 */
  add(qr: string): Promise<void>;
  /** 身份码已失效（顾客换了手机）等情况：丢掉这个人 */
  remove(uid: string): Promise<void>;
}

export function createRecent(api: Pick<HealthDeskApi, "recent" | "addRecent" | "dropRecent">): Recent {
  return {
    list: async () => [...api.recent()],
    add: (qr) => api.addRecent(qr),
    remove: (uid) => api.dropRecent(uid),
  };
}
