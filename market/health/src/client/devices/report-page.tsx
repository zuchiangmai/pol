import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Check, History } from "lucide-react";
import { type ReactNode, useState } from "react";
import { TopBar } from "../parts.tsx";
import { DeviceIcon } from "./device-icon.tsx";
import { DEVICES, deviceTitle, type Kind } from "./registry.tsx";
import { ReportWait } from "./report-wait.tsx";
import { tested } from "./station-time.ts";

const t = domain("health");

interface PastReport {
  key: string;
  at: number;
  tz: number;
  title: string;
  note?: string;
}

export function usePicked(keys: readonly string[]): [number, (n: number) => void] {
  const [key, setKey] = useState<string | null>(null);
  return [key === null ? 0 : Math.max(0, keys.indexOf(key)), (n) => setKey(n === 0 ? null : (keys[n] ?? null))];
}

export function ReportPage({
  kind,
  past,
  shown,
  pick,
  listName,
  count,
  viewing,
  empty,
  className = "",
  back,
  start,
  children,
}: {
  kind: Kind;
  past: readonly PastReport[] | null;
  shown: number;
  pick: (n: number) => void;
  listName: string;
  count: (n: number) => string;
  viewing: (date: string) => string;
  empty: { title: string; body: string };
  className?: string;
  back: () => void;
  start?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const cur = past?.[shown];
  const model = DEVICES[kind].model;
  return (
    <div className={`h-page h-seca h-rp ${className}`}>
      <TopBar
        title={deviceTitle(kind)}
        sub={cur ? `${model} · ${tested(cur.at, cur.tz)}` : model}
        back="page"
        onBack={back}
        right={
          past?.length ? (
            <Button
              variant={open ? "secondary" : "ghost"}
              aria-label={t("History")}
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              <History /> <span className="h-top-lbl">{t("History")}</span>
            </Button>
          ) : null
        }
      />
      {past === null ? <ReportWait kind={kind} /> : null}
      {past && !past.length ? (
        <div className="h-notice h-rp-none">
          <DeviceIcon kind={kind} />
          <p className="h-notice-t">{empty.title}</p>
          <p className="h-note">{empty.body}</p>
          {start ? (
            <Button variant="primary" onClick={start}>
              {t("How to get tested")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {open && past?.length ? (
        <section className="h-sec-hist" aria-label={listName}>
          <p className="h-note">{count(past.length)}</p>
          <ul>
            {past.map((x, n) => (
              <li key={x.key}>
                <Button
                  variant="ghost"
                  className="h-sec-hi"
                  aria-current={n === shown ? "true" : undefined}
                  onClick={() => {
                    pick(n);
                    setOpen(false);
                  }}
                >
                  <span className="h-sec-hi-t">
                    <span>{x.title}</span>
                    {x.note ? <small>{x.note}</small> : null}
                  </span>
                  {n === 0 ? <span className="h-tag">{t("Latest")}</span> : null}
                  {n === shown ? <Check /> : null}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cur && shown > 0 ? (
        <div className="h-banner" data-tone="info" role="status">
          <span className="h-banner-t">{viewing(cur.title)}</span>
          <Button variant="ghost" onClick={() => pick(0)}>
            {t("Back to Latest")}
          </Button>
        </div>
      ) : null}
      {cur ? children : null}
    </div>
  );
}
