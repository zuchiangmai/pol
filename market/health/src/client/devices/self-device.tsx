import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import { packLink } from "../library/library-view.ts";
import { TopBar } from "../parts.tsx";
import { RoomSelf } from "../room/room-self.tsx";
import { BikeSelf } from "./bike/bike-self.tsx";
import { DynamoSelf } from "./dynamo/dynamo-self.tsx";
import { FdSelf } from "./forcedecks/fd-self.tsx";
import type { DeviceKind } from "./forcedecks/fd-self-flow.ts";
import { SecaSelf } from "./seca/seca-self.tsx";
import { scanTarget } from "./self-flow.ts";

const t = domain("health");

type ScanDeps = Pick<Deps, "devicePrefix" | "shell" | "libLink">;

export function openCode(deps: ScanDeps, code: string): true | string {
  const pack = packLink(code, deps.devicePrefix);
  if (pack) {
    deps.libLink.put(pack);
    deps.shell.go("health/lib");
    return true;
  }
  const to = scanTarget(code, deps.devicePrefix);
  if (!to) return t("This code isn’t valid. Scan it again or try another code.");
  deps.shell.go(to);
  return true;
}

export function scanDevice(deps: ScanDeps & Pick<Deps, "scan">): void {
  deps.scan(t("Scan Device Code"), t("Point the camera at the QR code next to the device."), (code) => openCode(deps, code));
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
  if (kind?.ok && kind.kind === "dynamo") return <DynamoSelf deps={deps} device={device} name={kind.name} back={back} changed={changed} />;
  if (kind?.ok && kind.kind === "room")
    return (
      <RoomSelf deps={deps} device={device} place={{ name: kind.name, tz: kind.tz, sides: kind.sides }} back={back} changed={changed} />
    );
  if (kind?.ok && kind.kind === "forcedecks") return <FdSelf deps={deps} device={device} name={kind.name} back={back} changed={changed} />;
  return (
    <div className="h-page h-self">
      <TopBar title={t("Self-Service Test")} back="page" onBack={back} />
      {kind === null ? <p className="h-note">{t("Opening…")}</p> : null}
      {kind?.ok && kind.kind === "lab" ? <p className="h-notice-t">{t("This device doesn’t support self-service tests.")}</p> : null}
      {kind && !kind.ok && kind.code === "gone" ? <p className="h-notice-t">{t("Can’t find this device.")}</p> : null}
      {kind && !kind.ok && kind.code !== "gone" ? (
        <div className="h-notice">
          <p className="h-notice-t">
            {kind.code === "network" ? t("Can’t reach the server. Check your connection.") : t("Something went wrong. Try again.")}
          </p>
          <Button onClick={() => setRound((n) => n + 1)}>{t("Try Again")}</Button>
        </div>
      ) : null}
    </div>
  );
}
