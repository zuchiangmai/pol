import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useState } from "react";
import { BikeSelf } from "./bike-self.tsx";
import type { Deps } from "./deps.ts";
import { FdSelf } from "./fd-self.tsx";
import type { DeviceKind } from "./fd-self-flow.ts";
import { TopBar } from "./parts.tsx";
import { SecaSelf } from "./seca-self.tsx";
import { scanTarget } from "./self-flow.ts";

const t = domain("health");

/** Opens the scanner for a device's code and goes to the page it names. */
export function scanDevice(deps: Pick<Deps, "scan" | "devicePrefix" | "shell">): void {
  deps.scan(t("扫描设备码"), t("对准设备旁的二维码"), (code) => {
    const to = scanTarget(code, deps.devicePrefix);
    if (!to) return t("此码无效");
    deps.shell.go(to);
    return true;
  });
}

export function SelfDevice({ deps, device, back, changed }: { deps: Deps; device: string; back: () => void; changed: () => void }) {
  const [kind, setKind] = useState<DeviceKind | null>(null);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is what 重试 changes, to ask again
  useEffect(() => {
    let live = true;
    setKind(null);
    void deps.fd.kind(device).then((k) => live && setKind(k));
    return () => {
      live = false;
    };
  }, [deps, device, round]);

  if (kind?.ok && kind.kind === "seca") return <SecaSelf deps={deps} device={device} back={back} changed={changed} />;
  if (kind?.ok && kind.kind === "bike") return <BikeSelf deps={deps} device={device} name={kind.name} back={back} changed={changed} />;
  if (kind?.ok && kind.kind === "forcedecks") return <FdSelf deps={deps} device={device} name={kind.name} back={back} changed={changed} />;
  return (
    <div className="h-page h-self">
      <TopBar title={t("自助检测")} back="page" onBack={back} />
      {kind === null ? <p className="h-note">{t("正在打开…")}</p> : null}
      {kind?.ok && kind.kind === "lab" ? <p className="h-notice-t">{t("这台设备不支持自助检测")}</p> : null}
      {kind && !kind.ok && kind.code === "gone" ? <p className="h-notice-t">{t("找不到这台设备")}</p> : null}
      {kind && !kind.ok && kind.code !== "gone" ? (
        <div className="h-notice">
          <p className="h-notice-t">{kind.code === "network" ? t("连不上服务器，请检查网络") : t("出了点问题，请重试")}</p>
          <Button onClick={() => setRound((n) => n + 1)}>{t("重试")}</Button>
        </div>
      ) : null}
    </div>
  );
}
