import { domain, fmt } from "@pol/locale/words";
import { lens } from "@pol/qr";
import { Button } from "@pol/ui-kit/button";
import { FileText } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { DEVICES, deviceTitle, type Kind, kindOf } from "../devices/registry.tsx";
import { openCode } from "../devices/self-device.tsx";
import { useStampBook, visitsOf } from "../devices/visit/book.ts";
import { visitDay } from "../devices/visit/visits.ts";
import { TopBar } from "../parts.tsx";

const t = domain("health");

export function guideOf(sub: string): Kind | null {
  return sub.startsWith("check-in/") ? kindOf(sub.slice("check-in/".length)) : null;
}

function lastDay(at: number, now: number): string {
  const day = visitDay(at, now);
  const year = day.slice(0, 4) === visitDay(now, now).slice(0, 4) ? undefined : ("numeric" as const);
  return fmt.dateTime(new Date(`${day}T12:00`), { ...(year ? { year } : {}), month: "short", day: "numeric" });
}

export function CheckInGuide({
  deps,
  kind,
  back,
  report,
}: {
  deps: Pick<Deps, "devicePrefix" | "shell" | "libLink">;
  kind: Kind;
  back: () => void;
  report: () => void;
}) {
  const [err, setErr] = useState("");
  const done = useRef(false);
  const now = useToday();
  const last = Math.max(0, ...visitsOf(useStampBook().results)[kind]);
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
      <TopBar
        title={deviceTitle(kind)}
        sub={last ? t("Last test: {date}", { date: lastDay(last, now) }) : DEVICES[kind].model}
        back="page"
        onBack={back}
        right={
          last ? (
            <Button variant="ghost" onClick={report}>
              <FileText aria-hidden="true" /> {t("Last report")}
            </Button>
          ) : null
        }
      />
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
