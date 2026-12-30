import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Heart } from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { useLeave } from "../once.ts";
import { RowButton, useLive, useSheetHost } from "../parts.tsx";
import type { AppleState } from "./apple-state.ts";

const t = domain("health");

type State = AppleState;

const failText = (code: string): string => {
  switch (code) {
    case "not_apple":
      return t("Choose a file exported from Apple Health.");
    case "damaged":
      return t("This file is incomplete or damaged. Export it from the Health app again.");
    case "db":
      return t("Available once the database on this device is open.");
    default:
      return t("Couldn’t import. Try again.");
  }
};

export function AppleRow({
  deps,
  changed,
  dbReady = true,
  last,
  onOpen,
}: {
  deps: Deps;
  changed: () => void;
  dbReady?: boolean;
  last?: number | null | undefined;
  onOpen?: (open: boolean) => void;
}) {
  const host = useSheetHost();
  const state = useLive().useApple((x) => x);
  const setState = deps.apple.set;
  useEffect(
    () => () => {
      if (deps.apple.getSnapshot().s !== "running") deps.apple.set({ s: "idle" });
    },
    [deps.apple],
  );
  const [open, setShown] = useState(false);
  const setOpen = (o: boolean) => {
    setShown(o);
    onOpen?.(o);
  };
  const told = useRef(onOpen);
  told.current = onOpen;
  useLeave(() => {
    setShown(false);
    told.current?.(false);
  });
  const pick = useRef<HTMLInputElement>(null);

  const chosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || deps.apple.getSnapshot().s === "running") return;
    setState({ s: "running", pct: 0 });
    const release = deps.keepOpen();
    const off = deps.db.onProgress((p) => {
      if (p.op === "apple" && p.total > 0) setState({ s: "running", pct: Math.min(99, Math.floor((p.done / p.total) * 100)) });
    });
    try {
      const st = await deps.db.open();
      if (st.state !== "ready") throw Object.assign(new Error("db"), { code: "db" });
      const r = await deps.db.longOp(() => deps.db.rpc.importApple({ file }));
      setState({ s: "done", r });
      changed();
    } catch (err) {
      setState({ s: "fail", code: String((err as { code?: unknown })?.code ?? "") });
    } finally {
      off();
      release();
    }
  };

  const running = state.s === "running";
  const value =
    state.s === "running"
      ? t("Importing {pct, number}%", { pct: state.pct })
      : state.s === "done"
        ? t("{n, number} added", { n: state.r.added })
        : state.s === "fail"
          ? t("Couldn’t import.")
          : last === undefined
            ? null
            : last !== null
              ? t("Imported {at}", { at: fmt.stamp(last) })
              : t("Not imported");
  return (
    <>
      <RowButton
        icon={<Heart />}
        label={t("Apple Health")}
        value={value}
        tone={state.s === "fail" ? "warn" : state.s === "done" ? "ok" : undefined}
        onClick={() => setOpen(true)}
      />
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={t("Apple Health")}
        closeLabel={t("Close")}
        container={host}
        actions={
          <Button variant="primary" disabled={running || !dbReady} onClick={() => pick.current?.click()}>
            {t("Choose Apple Health File")}
          </Button>
        }
      >
        {dbReady ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
        <ol className="h-steps">
          <li>{t("Open the Health app on your iPhone and choose your picture in the top-right corner.")}</li>
          <li>{t("Choose “Export All Health Data” and wait for the zip file.")}</li>
          <li>{t("Choose the zip file here.")}</li>
        </ol>
        <input
          ref={pick}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(e) => void chosen(e)}
          aria-label={t("Choose an Apple Health export file")}
        />
        {state.s === "running" ? (
          <div className="h-apple-run" role="status">
            <progress max={100} value={state.pct} aria-label={t("Import progress")} />
            <p className="h-m">
              {state.pct >= 99
                ? t("Organizing your data. Keep this page open.")
                : t("Importing {pct, number}%. Keep this page open.", { pct: state.pct })}
            </p>
          </div>
        ) : null}
        {state.s === "done" ? (
          <p className="h-ok" role="status">
            {t("Imported {n, plural, one {# new record} other {# new records}} from {k, plural, one {# device} other {# devices}}.", {
              n: state.r.added,
              k: state.r.sources,
            })}
          </p>
        ) : null}
        {state.s === "fail" ? (
          <p className="h-warn" role="status">
            {failText(state.code)}
          </p>
        ) : null}
      </Sheet>
    </>
  );
}
