import { domain } from "@pol/locale/words";
import { lens } from "@pol/qr";
import { useCallback, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { deviceTitle } from "../devices/device-names.ts";
import { openCode } from "../devices/self-device.tsx";
import { TopBar } from "../parts.tsx";
import type { Kind } from "./check-ins.tsx";
import bike from "./guide-bike.svg";
import dynamo from "./guide-dynamo.svg";
import fd from "./guide-fd.svg";
import seca from "./guide-seca.svg";

const t = domain("health");

const SPOTS: Record<Kind, { n: number; art: string }> = {
  seca: { n: 1, art: seca },
  dynamo: { n: 2, art: dynamo },
  fd: { n: 3, art: fd },
  bike: { n: 4, art: bike },
};

export function guideOf(sub: string): Kind | null {
  const kind = /^check-in\/(seca|dynamo|fd|bike)$/.exec(sub)?.[1];
  return (kind as Kind | undefined) ?? null;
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
  const { n, art } = SPOTS[kind];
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
          <img src={art} alt={t("The device and the QR code of #{n, number} checkpoint", { n })} width="480" height="480" />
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
