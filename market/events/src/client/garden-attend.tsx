import { hostsEvent } from "@pol/app-kit";
import { isSafeInternalRoute } from "@pol/contract/routes";
import type { EntryProps } from "@pol/ui";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useRef, useState } from "react";
import type { PublicEventView } from "../model.ts";
import { publicEventOf } from "../select.ts";
import type { EventsCardFace } from "./card.tsx";
import { listedInCity } from "./card-data.ts";
import { WhenWhere } from "./parts.tsx";
import { ActionCard } from "./public.tsx";

type Props = EntryProps<"garden.attend", Required<EventsCardFace>, never, "events">;

export function GardenAttend({ event, here, useEvents, useCity, useClock, t, join, leave }: Props): ReactNode {
  const snap = useEvents((s) => s);
  const now = useClock((n) => n);
  const closed = useCity((city) => city.closed !== undefined);
  if (!snap.loaded) return <SectionSkeleton rows={2} label={t("Looking for the event…")} />;
  const e = snap.world.get(event);
  const view =
    e && e.scope === "public" && !e.pending && !e.archived && !snap.gone.has(e.id) && listedInCity(e, snap.city)
      ? publicEventOf(snap, { city: e.polis, event: e.id }, now)
      : undefined;
  if (!view) return <p>{t("Event not found")}</p>;
  const { title, going, cap, approve } = view.event;
  const signed = view.myCheckedIn || view.mySignup === "going" || view.mySignup === "pending";
  const full = !signed && !approve && cap !== null && going >= cap;
  const status =
    view.phase === "after"
      ? t("Event ended")
      : view.phase === "cancelled"
        ? t("This event was canceled.")
        : hostsEvent(view.role)
          ? view.role === "host"
            ? t("You’re hosting")
            : t("You’re a co-host")
          : full
            ? t("List full")
            : undefined;
  return (
    <div className="ev-sheet ev-attend">
      <h3 className="ev-title">{title || t("No name")}</h3>
      <WhenWhere k={{ t }} e={view.event} />
      {status ? (
        <p role="status">{status}</p>
      ) : (
        <Registration key={event + snap.me} t={t} view={view} closed={closed} signedIn={!!snap.me} here={here} join={join} leave={leave} />
      )}
    </div>
  );
}

function Registration({
  t,
  view,
  signedIn,
  closed,
  here,
  join,
  leave,
}: Pick<Props, "t" | "here" | "join" | "leave"> & {
  readonly view: PublicEventView;
  readonly signedIn: boolean;
  readonly closed: boolean;
}): ReactNode {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const perform = async (action: Props["join"]) => {
    if (lock.current || closed || !signedIn) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action(view.event.key.event);
    } catch (x) {
      setError(x instanceof Error ? x.message : String(x));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <fieldset disabled={busy} aria-busy={busy}>
      <ActionCard
        t={t}
        view={view}
        signedIn={signedIn}
        closed={closed}
        here={here.startsWith("/@") && isSafeInternalRoute(here) ? here : "/"}
        acts={{ join: () => void perform(join), leave: () => void perform(leave) }}
        strip={() => null}
      />
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
