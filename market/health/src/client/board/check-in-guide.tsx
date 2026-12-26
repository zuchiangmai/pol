import { domain } from "@pol/locale/words";
import { lens } from "@pol/qr";
import { useCallback, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { DEVICES, deviceTitle, type Kind, kindOf } from "../devices/registry.tsx";
import { openCode } from "../devices/self-device.tsx";
import { TopBar } from "../parts.tsx";

const t = domain("health");

export function guideOf(sub: string): Kind | null {
  return sub.startsWith("check-in/") ? kindOf(sub.slice("check-in/".length)) : null;
}

export function CheckInGuide({
  deps,
  kind,
  back,
}: {
  deps: Pick<Deps, "devicePrefix" | "shell" | "libLink">;
  kind: Kind;
  back: () => void;
}) {
  const [err, setErr] = useState("");
  const done = useRef(false);
  const n = DEVICES[kind].checkpoint;
  const cam = useCallback(
    (box: HTMLDivElement | null) =>
      box
        ? lens(box, (code) => {
            if (done.current) return;
            const r = openCode(deps, code);
            if (r === true) done.current = true;
            else setErr(r);
          })
        : undefined,
    [deps],
  );
  return (
    <div className="h-page h-guide">
      <TopBar title={deviceTitle(kind)} back="page" onBack={back} />
      <div className="h-guide-b">
        <section className="h-sec h-guide-c">
          <span className="h-guide-n" aria-hidden="true">
            {n}
          </span>
          <p>{t("Go to #{n, number} checkpoint and scan the QR code on the wall.", { n })}</p>
          <img src={DEVICES[kind].guide} alt={t("The device and the QR code of #{n, number} checkpoint", { n })} width="480" height="480" />
        </section>
        <div className="h-guide-s">
          <div ref={cam} />
          <p className="h-guide-e" role="alert">
            {err}
          </p>
        </div>
      </div>
    </div>
  );
}
