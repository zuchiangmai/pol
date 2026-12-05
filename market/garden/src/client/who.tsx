import { seatDid } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import type { Garden } from "../model.ts";
import "./seat.css";

/** What 花园 gives its entry in 大使馆's reserved visa rows. */
export interface SeatFace {
  readonly hooks: { readonly garden: Source<Garden> };
  /** Asks for a .zip or an .html file and publishes it as the visa's garden site. */
  importSite(seat: string): Promise<void>;
  nameCard(seat: string, name: string): Promise<void>;
}

type Props = EntryProps<"embassy.seat", SeatFace, never, "garden">;

/** The garden of an open reserved visa, as its issuer fills it before anyone claims it: the card's name and a website. */
export function SeatGarden({ seat, name, useGarden, importSite, nameCard, t }: Props): ReactNode {
  const view = useGarden((g) => g.people.get(seatDid(seat)));
  const kept = view?.card?.body.name ?? "";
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
  const hasSite = view?.plots.get("") === "static";
  return (
    <span className="gd-seat">
      <input
        className="ui-field-box gd-seat-name"
        aria-label={t("Name on the card")}
        placeholder={name}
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
        {t("Import Website")}
      </Button>
      {hasSite ? <span className="gd-seat-m">{t("Website imported")}</span> : null}
      {err ? (
        <span className="gd-seat-m" role="alert">
          {err}
        </span>
      ) : null}
    </span>
  );
}
