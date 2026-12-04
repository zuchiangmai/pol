import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import { type HallCity, isSyncCandidate } from "../model.ts";
import type { HallProps, T } from "./kit.ts";

/** Sheet allowing the person to choose which open resident city carries Sync (`me/box` personal records). */
export function SyncSheet({
  open,
  onOpenChange,
  syncCity,
  cities,
  setSyncCity,
  words,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly syncCity: string | undefined;
  readonly cities: readonly HallCity[];
  readonly setSyncCity: HallProps["setSyncCity"];
  readonly words: HallProps["words"];
  readonly toast: HallProps["toast"];
  readonly t: T;
}): ReactNode {
  const candidates = cities.filter(isSyncCandidate);
  const initialPick = (): string => {
    if (syncCity && candidates.some((c) => c.did === syncCity)) return syncCity;
    return candidates[0]?.did ?? "";
  };
  const [picked, setPicked] = useState<string>(initialPick);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    setErr("");
    setPicked(
      syncCity && cities.some((c) => c.did === syncCity && isSyncCandidate(c)) ? syncCity : (cities.find(isSyncCandidate)?.did ?? ""),
    );
  }, [open, syncCity, cities]);

  const standingLabel = (s: HallCity["standing"]): string => {
    if (s === "coordinator") return words.os("Coordinator");
    if (s === "curator") return words.os("Curator");
    if (s === "resident") return words.os("Resident");
    return "";
  };

  const close = (): void => {
    setErr("");
    onOpenChange(false);
  };

  const submit = async (): Promise<void> => {
    if (!picked || picked === syncCity) return;
    setBusy(true);
    setErr("");
    try {
      await setSyncCity(picked);
      const chosen = candidates.find((c) => c.did === picked);
      close();
      if (chosen) toast(t("Now syncing through {city}", { city: chosen.name }));
    } catch (e) {
      setErr((e instanceof Error && e.message) || t("Couldn’t change Sync."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(on) => (on ? onOpenChange(true) : close())}
      title={t("Sync")}
      closeLabel={t("Cancel")}
      closable={false}
      {...(err ? { error: err } : {})}
      actions={
        <div className="hl-sheet-acts">
          <Button variant="primary" data-yes disabled={busy || !picked || picked === syncCity} onClick={() => void submit()}>
            {t("Use This City")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("Cancel")}
          </Button>
        </div>
      }
    >
      <p className="hl-sheet-meta">
        {t(
          "Your personal data — installed apps, desktop layout, and cities — is encrypted and synced across your devices through this city. Only open cities where you’re a resident can be used.",
        )}
      </p>
      <div className="hl-sync-list">
        {candidates.map((c) => {
          const active = picked === c.did;
          return (
            <button
              key={c.did}
              type="button"
              aria-pressed={active}
              className={`hl-sync-item${active ? " on" : ""}`}
              disabled={busy}
              onClick={() => setPicked(c.did)}
            >
              <span className="hl-sig">
                <Sigil value={c.did} size={28} />
              </span>
              <span className="hl-sync-name">
                <b>{c.name}</b>
                {c.did === syncCity ? <span className="hl-sync-cur">{t("Current")}</span> : null}
              </span>
              {c.standing ? <span className="chip sm">{standingLabel(c.standing)}</span> : null}
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}
