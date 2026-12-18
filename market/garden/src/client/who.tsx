import type { EntryProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import type { Garden } from "../model.ts";
import "./who.css";

export interface WhoGardenFace {
  readonly hooks: { readonly garden: Source<Garden> };
  importSite(seat: string): Promise<void>;
  nameCard(seat: string, name: string): Promise<void>;
}

type PageProps = EntryProps<"who.page", WhoGardenFace, never, "garden">;
type HostedProps = EntryProps<"who.hosted", WhoGardenFace, never, "garden">;

export function WhoGardenPage({ did, handle, seat, useGarden, useApps, useCity, go, importSite, nameCard, t }: PageProps): ReactNode {
  const view = useGarden((g) => g.people.get(did));
  const assistantEnabled = useApps((apps) => apps.some((app) => app.name === "demos" && app.enabled));
  const canCoordinate = useCity((c) => c.roles.includes("coordinator"));
  const kept = view?.card?.body.name ?? "";
  const hosted = view?.hosted;
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const shown = typed ?? kept;
  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="gd-who">
      <dl className="gd-who-facts">
        {seat === undefined ? (
          <>
            <dt>{t("Name on the card")}</dt>
            <dd>{kept || "—"}</dd>
          </>
        ) : null}
        <dt>{t("Published", { $ctx: "Row name: whether this person's personal page is published" })}</dt>
        <dd>{hosted ? t("Yes") : t("No")}</dd>
        {hosted ? (
          <>
            <dt>{t("Pages")}</dt>
            <dd>{fmt.number(hosted.pages)}</dd>
            <dt>{t("Last updated")}</dt>
            <dd>{fmt.date(hosted.at)}</dd>
          </>
        ) : null}
      </dl>
      {handle ? (
        <a className="gd-who-link" href={`/@${handle}`} target="_blank" rel="noopener">
          /@{handle}
        </a>
      ) : null}
      {seat === undefined ? null : (
        <div className="gd-who-edit">
          <input
            className="ui-field-box gd-who-name"
            aria-label={t("Name on the card")}
            placeholder={t("Name on the card")}
            maxLength={40}
            value={shown}
            disabled={busy}
            onChange={(e) => setTyped(e.target.value)}
          />
          {typed !== null && typed.trim() !== "" && typed.trim() !== kept ? (
            <Button
              disabled={busy}
              onClick={run(async () => {
                await nameCard(seat, typed);
                setTyped(null);
              })}
            >
              {t("Save")}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={run(() => importSite(seat))}>
            {t("Deploy Personal Page")}
          </Button>
          {hosted && assistantEnabled && canCoordinate ? (
            <Button disabled={busy} onClick={() => go(`/demos/garden?seat=${encodeURIComponent(handle ? `@${handle}` : seat)}`)}>
              {t("Edit in Assistant")}
            </Button>
          ) : null}
          {err ? (
            <span className="gd-who-m" role="alert">
              {err}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function WhoGardenHosted({ did, useGarden, t }: HostedProps): ReactNode {
  const hosted = useGarden((g) => g.people.get(did)?.hosted);
  if (!hosted) return <p className="gd-who-m">{t("No personal page hosted")}</p>;
  return (
    <dl className="gd-who-facts">
      <dt>{t("Site files")}</dt>
      <dd>{t("{n, plural, one {# file} other {# files}} · {size}", { n: hosted.files, size: fmt.bytes(hosted.bytes) })}</dd>
    </dl>
  );
}
