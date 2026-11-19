/* 结束检测、退房：先弹确认（ui.md：收不回来的先问）。 */
import { useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { AlertDialog } from "../../v02/ui/alert-dialog.tsx";
import type { Ctx } from "./ctx.ts";

const t = domain("health-desk");

interface Asking {
  session: string;
  uid: string;
  room: boolean;
}

export function useStop(c: Ctx, after?: () => void) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const stop = async (a: Asking) => {
    const r = await c.act(`stop:${a.session}`, (o) => c.desk.stop(a.session, o));
    if (!r.ok) return c.fail(r.code);
    c.refresh();
    after?.();
  };
  const name = asking ? c.label(asking.uid) : "";
  const dialog = asking ? (
    <AlertDialog
      open
      onOpenChange={(open) => !open && setAsking(null)}
      title={asking.room ? t("为{name}退房？", { name }) : t("结束{name}的检测？", { name, $key: true })}
      description={asking.room ? t("退房后不再向其发送这间房的数据") : t("结束后设备回到空闲，后面的结果不会再记到其名下", { $key: true })}
      cancelLabel={t("取消")}
      actionLabel={asking.room ? t("退房") : t("结束")}
      danger
      onAction={() => void stop(asking)}
    />
  ) : null;
  return { ask: setAsking, dialog };
}
