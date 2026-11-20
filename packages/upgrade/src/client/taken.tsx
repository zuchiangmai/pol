// 这个身份已经升级: the old identity already has its new one, signed for by a
// key this device does not hold, so none is made here (one old identity is one
// person). The way on is 登录's two ways, in the words 登录 says them.

import { domain } from "@pol/ui/words";
import type { ReactNode } from "react";
import { enter } from "./page.tsx";

const t = domain("pol-upgrade");
const tId = domain("pol-identity");
const tKernel = domain("kernel");

export interface TakenScreenProps {
  /** The name V0.2 knew the identity by, or the start of its number. */
  readonly name: string;
  /** Moves to another page of the shell, by its address without the first slash. */
  readonly go: (path: string) => void;
}

export function TakenScreen({ name, go }: TakenScreenProps): ReactNode {
  return (
    <>
      <h2 {...enter(0)}>{t("这个身份已经升级")}</h2>
      <p {...enter(1, "upg-line")}>{t("旧版的身份「{name}」已在其他设备上升级到新版。请登录新版的身份。", { name })}</p>
      <div className="id-choices">
        <button type="button" {...enter(2, "id-choice net")} onClick={() => go("receive/scan")}>
          <b>{tId("我可以用已登录的设备")}</b>
          <span>{tId("用已登录的设备扫描二维码，快速登录")}</span>
        </button>
        <button type="button" {...enter(3, "id-choice")} onClick={() => go("recover")}>
          <b>{tId("我无法用已登录的设备")}</b>
          <span>{tKernel("使用恢复密钥登录")}</span>
        </button>
      </div>
    </>
  );
}
