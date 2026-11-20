/* 结束检测、退房：先弹确认（ui.md：收不回来的先问）。 */
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { type ReactNode, useState } from "react";
import type { Kit } from "./face.ts";
import { labelOf } from "./text.ts";

interface Asking {
  readonly session: string;
  readonly uid: string;
  readonly room: boolean;
}

export function useStop(k: Kit, after?: () => void): { readonly ask: (a: Asking) => void; readonly dialog: ReactNode } {
  const { t } = k;
  const [asking, setAsking] = useState<Asking | null>(null);
  const name = k.p.useNotes((notes) => (asking ? labelOf(t, notes, asking.uid) : ""));
  const stop = async (a: Asking): Promise<void> => {
    const r = await k.p.stop(a.session);
    if (!r.ok) return k.fail(r.code);
    k.p.refresh();
    after?.();
  };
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
