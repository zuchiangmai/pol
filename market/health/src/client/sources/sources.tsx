import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useCallback, useEffect, useRef, useState } from "react";
import { BoneRows, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { BatchPreview, BatchRow, SourceSummary } from "../lib/health/db/batches.ts";
import { NAMED_SOURCES } from "../lib/health/db/batches.ts";
import { shownOf, unitLabel } from "../model.ts";
import { metricName, metricTerm, sourceName } from "../names.ts";
import { Confirm, copier, Failed, MetricName, RowButton, TopBar, useSheetHost } from "../parts.tsx";
import { Value } from "../value.tsx";
import { cloudOf } from "./cloud.tsx";

const t = domain("health");

const when = (ms: number | null): string => (ms === null ? "–" : fmt.dateTime(ms));

export function TwiceConfirm({
  open,
  title,
  description,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const chose = useRef(false);
  useEffect(() => {
    chose.current = false;
    setStep(open ? 1 : 0);
  }, [open]);
  const closed = (o: boolean) => {
    if (o) return;
    if (chose.current) chose.current = false;
    else {
      setStep(0);
      onCancel();
    }
  };
  return (
    <>
      <Confirm
        open={step === 1}
        onOpenChange={closed}
        title={title}
        description={description}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete")}
        danger
        onAction={() => {
          chose.current = true;
          setStep(2);
        }}
      />
      <Confirm
        open={step === 2}
        onOpenChange={closed}
        title={t("Delete this data?")}
        description={t("This can’t be undone. Backups exported earlier still contain this data.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete", { $ctx: "confirm dialog action" })}
        danger
        onAction={() => {
          chose.current = true;
          setStep(0);
          onConfirm();
        }}
      />
    </>
  );
}

export function SourcesPage({ deps, ready, back, stamp }: { deps: Deps; ready: boolean; back: () => void; stamp?: number }) {
  const [list, setList] = useState<SourceSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void stamp;
    void round;
    setFailed(false);
    deps.db.rpc.sources().then(
      (s) => live && setList(s),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, stamp, round]);
  return (
    <div className="h-page h-more">
      <TopBar title={t("Manage Data")} back="page" onBack={back} />
      {failed ? <Failed title={t("Can’t read the data.")} retry={() => setRound((n) => n + 1)} /> : null}
      {!list && !failed ? (
        <Placeholder>
          <BoneRows n={3} />
        </Placeholder>
      ) : null}
      {list && !list.length ? <p className="h-note">{t("No data yet")}</p> : null}
      {list?.length ? (
        <>
          <ul className="h-rows" aria-label={t("Manage Data")}>
            {list.map((s) => (
              <li key={s.connector}>
                <RowButton
                  label={sourceName(s.connector)}
                  value={t("{n, plural, one {# time} other {# times}}", { n: s.batches })}
                  onClick={() =>
                    deps.shell.go(
                      s.connector === "healthyliving" ? "health/healthyliving" : `health/sources/${encodeURIComponent(s.connector)}`,
                    )
                  }
                />
              </li>
            ))}
          </ul>
          <p className="h-note">{t("Manage the data you’ve added.")}</p>
        </>
      ) : null}
    </div>
  );
}

export function SourcePage({
  deps,
  ready,
  connector,
  focus,
  back,
  changed,
  stamp,
}: {
  deps: Deps;
  ready: boolean;
  connector: string;
  focus?: number | undefined;
  back: () => void;
  changed: () => void;
  stamp?: number;
}) {
  const host = useSheetHost();
  const [list, setList] = useState<BatchRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<BatchRow | null>(null);
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [ask, setAsk] = useState<"one" | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(undefined);
  const focused = useRef(false);
  const name = sourceName(connector);
  const wholeOnly = cloudOf(deps, connector) !== null;

  const load = useCallback(() => {
    if (!ready) return;
    let live = true;
    void stamp;
    setFailed(false);
    deps.db.rpc.batches({ connector }).then(
      (b) => {
        if (!live) return;
        setList(b);
        const hit = focused.current ? undefined : b.find((x) => x.importId === focus);
        focused.current = true;
        if (hit) setOpen(hit);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, connector, focus, stamp]);

  useEffect(load, [load]);
  const copy = copier(deps);

  useEffect(() => {
    setPreview(null);
    setErr(undefined);
    if (!open) return;
    let live = true;
    deps.db.rpc.batch({ importId: open.importId, limit: 50 }).then(
      (p) => live && setPreview(p),
      () => live && setErr(t("Can’t read the data.")),
    );
    return () => {
      live = false;
    };
  }, [deps, open]);

  const eraseOne = async () => {
    if (!open) return;
    setBusy(true);
    try {
      await deps.db.rpc.eraseBatch({ importId: open.importId });
      setOpen(null);
      deps.shell.toast(t("Deleted"));
      changed();
      load();
    } catch {
      setErr(t("Couldn’t delete. Try again, and reload the page if it keeps failing."));
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };

  const eraseAll = async () => {
    setBusy(true);
    try {
      await cloudOf(deps, connector)?.link.disconnect();
      await deps.db.rpc.eraseSource({ connector });
      deps.shell.toast(t("Deleted"));
      changed();
      back();
    } catch {
      deps.shell.toast(t("Couldn’t delete. Try again, and reload the page if it keeps failing."), true);
      load();
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };

  const shown = (v: number | string | null): string => (typeof v === "number" ? fmt.number(v) : (v ?? "–"));

  return (
    <div className="h-page h-more h-src">
      <TopBar title={name} back="page" onBack={back} />
      {failed ? <Failed title={t("Can’t read the data.")} retry={() => void load()} /> : null}
      {!list && !failed ? (
        <Placeholder>
          <BoneRows n={3} />
        </Placeholder>
      ) : null}
      {list && !list.length ? <p className="h-note">{t("No data yet")}</p> : null}
      {list?.length ? (
        <>
          <ul className="h-rows" aria-label={name}>
            {list.map((b) => (
              <li key={b.importId}>
                <RowButton
                  label={when(b.at)}
                  value={
                    b.status === "review"
                      ? t("To Confirm")
                      : NAMED_SOURCES.has(connector)
                        ? b.source
                        : t("{n, plural, one {# metric} other {# metrics}}", { n: b.metrics })
                  }
                  tone={b.status === "review" ? "warn" : undefined}
                  onClick={() => setOpen(b)}
                />
              </li>
            ))}
          </ul>
          {wholeOnly ? (
            <p className="h-note">
              {t("Each {name} sync fetches the last few days again, so {name} data can only be deleted all at once.", { name })}
            </p>
          ) : null}
          <Button variant="danger" disabled={busy} onClick={() => setAsk("all")}>
            {wholeOnly ? t("Delete All and Disconnect") : t("Delete All")}
          </Button>
        </>
      ) : null}

      <Sheet
        open={open !== null}
        onOpenChange={(o) => !o && !busy && setOpen(null)}
        dismissOutside={!busy}
        closable={!busy}
        title={open ? `${name} · ${when(open.at)}` : name}
        closeLabel={t("Close")}
        container={host}
        {...(err === undefined ? {} : { error: err })}
        actions={
          wholeOnly ? undefined : (
            <>
              <Button variant="danger" disabled={busy || !preview} onClick={() => setAsk("one")}>
                {t("Delete This Batch")}
              </Button>
              <TwiceConfirm
                open={ask === "one"}
                title={t("Delete this batch of data?")}
                description={t("{n, plural, one {# record} other {# records}} will be deleted.", { n: preview?.rows ?? 0 })}
                onCancel={() => setAsk(null)}
                onConfirm={() => void eraseOne()}
              />
            </>
          )
        }
      >
        {open && NAMED_SOURCES.has(connector) ? <p className="h-m">{open.source}</p> : null}
        {preview ? (
          <>
            <p className="h-m">{t("{n, plural, one {# record} other {# records}}", { $ctx: "import preview total", n: preview.rows })}</p>
            <ul className="h-batch">
              {preview.items.map((i) => (
                <li key={`${i.code}|${i.start_ms}`} className="h-batch-i">
                  <span>
                    {connector === "ocr" ? <MetricName term={metricTerm(i.code, i.name)} copy={copy} /> : metricName(i.code, i.name)}
                  </span>
                  <span>
                    {connector === "ocr" ? (
                      <>
                        {shown(i.value)} {unitLabel(i.unit)}
                      </>
                    ) : (
                      <Value s={shownOf(i)} />
                    )}
                  </span>
                  <span className="h-m">{fmt.dateTime(i.start_ms)}</span>
                </li>
              ))}
            </ul>
            {preview.rows > preview.items.length ? (
              <p className="h-m">{t("Showing the newest {n, number}", { n: preview.items.length })}</p>
            ) : null}
          </>
        ) : null}
      </Sheet>

      <TwiceConfirm
        open={ask === "all"}
        title={t("Delete all data from {name}?", { name })}
        description={
          wholeOnly
            ? t("Data from {n, plural, one {# sync} other {# syncs}} will be deleted, and {name} disconnected.", {
                n: list?.length ?? 0,
                name,
              })
            : t("Data from {n, plural, one {# batch} other {# batches}} will be deleted.", { n: list?.length ?? 0 })
        }
        onCancel={() => setAsk(null)}
        onConfirm={() => void eraseAll()}
      />
    </div>
  );
}
