import type { ReactNode } from "react";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

interface TakenScreenProps {
  readonly name: string;
  readonly go: (address: string) => void;
  readonly words: UpgradeWords;
}

export function TakenScreen({ name, go, words }: TakenScreenProps): ReactNode {
  const { upgrade: t, id: tId, kernel: tKernel } = words;
  return (
    <>
      <h2 {...enter(0)}>{t("这个身份已经升级")}</h2>
      <p {...enter(1, "upg-line")}>{t("旧版的身份「{name}」已在其他设备上升级到新版。请登录新版的身份。", { name })}</p>
      <div className="id-choices">
        <button type="button" {...enter(2, "id-choice net")} onClick={() => go("/receive/scan")}>
          <b>{tId("我可以用已登录的设备")}</b>
          <span>{tId("用已登录的设备扫描二维码，快速登录")}</span>
        </button>
        <button type="button" {...enter(3, "id-choice")} onClick={() => go("/recover")}>
          <b>{tId("我无法用已登录的设备")}</b>
          <span>{tKernel("使用恢复密钥登录")}</span>
        </button>
      </div>
    </>
  );
}
