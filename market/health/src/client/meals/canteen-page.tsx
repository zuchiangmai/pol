import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronRight, CircleOff, Lock, Utensils } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import type { LinkCode } from "../lib/health/cloud/link.ts";
import { Banner, Confirm, RowButton, TopBar, useLive, Waiting } from "../parts.tsx";
import { cloudFail } from "../sources/cloud.tsx";
import { TwiceConfirm } from "../sources/sources.tsx";
import type { Canteen, CanteenView } from "./canteen.ts";
import { MealArt } from "./meal-parts.tsx";

const t = domain("health");

const NAME = "Healthy Living";
export const CANTEEN_PATH = "health/healthyliving";
const useKitchen = (): CanteenView => useLive().useCanteen((v) => v);

const failText = (code: LinkCode): string => cloudFail(NAME, code === "client" || code === "forbidden" ? "server" : code);

const updated = (v: CanteenView): string | null => (v.status?.lastSync ? t("Updated {at}", { at: fmt.stamp(v.status.lastSync) }) : null);

const first = (v: CanteenView): boolean => v.status?.state === "connected" && !v.status.lastSync && !v.fail;

function ConnectPanel({ canteen, view }: { canteen: Canteen; view: CanteenView }) {
  return (
    <section className="h-card h-ct" aria-labelledby="h-ct-t">
      <div className="h-ct-h">
        <h2 id="h-ct-t">{t("Bring in your canteen meals")}</h2>
        <MealArt />
      </div>
      <ul>
        <li>
          <Utensils aria-hidden="true" />
          <span>
            <b>{t("What’s read")}</b>
            {t("The time, dishes and nutrition of meals you order with your member code")}
          </span>
        </li>
        <li>
          <CircleOff aria-hidden="true" />
          <span>
            <b>{t("What isn’t")}</b>
            {t("Payments, balance, phone number and food preferences")}
          </span>
        </li>
        <li>
          <Lock aria-hidden="true" />
          <span>
            <b>{t("Where it’s kept")}</b>
            {t("Encrypted on your devices. A summary goes to Health Assistant only when you ask it to analyze your meals.")}
          </span>
        </li>
      </ul>
      {view.fail ? (
        <p className={view.fail === "denied" ? "h-m" : "h-warn"} role="status">
          {failText(view.fail)}
        </p>
      ) : null}
      <Button variant="primary" onClick={() => void canteen.start()}>
        {t("Continue to {name}", { name: NAME })}
      </Button>
      <p className="h-m">{t("You sign in there with your member account, and can disconnect at any time.")}</p>
    </section>
  );
}

function OtherMember({
  canteen,
  view,
  changed,
  ready = true,
}: {
  canteen: Canteen;
  view: CanteenView;
  changed: () => void;
  ready?: boolean;
}) {
  return (
    <section className="h-card h-ct" aria-labelledby="h-ct-o">
      <h2 id="h-ct-o">{t("Is this your account?")}</h2>
      <p>
        {view.status?.name
          ? t("You connected {member}, but the meals saved here came from another member account. Nothing has been added yet.", {
              member: view.status.name,
            })
          : t("The account you connected isn’t the one your saved meals came from. Nothing has been added yet.")}
      </p>
      <Button variant="primary" disabled={view.busy} onClick={() => void canteen.stop()}>
        {t("Not Mine, Disconnect")}
      </Button>
      <Button disabled={view.busy || !ready} onClick={() => void canteen.accept().then((wrote) => wrote && changed())}>
        {t("Both Accounts Are Mine")}
      </Button>
    </section>
  );
}

function Expired({ canteen }: { canteen: Canteen }) {
  return (
    <Banner
      tone="warn"
      action={
        <Button variant="ghost" onClick={() => void canteen.start()}>
          {t("Reconnect")}
        </Button>
      }
    >
      {t("{name} authorization has expired. New meals aren’t being added.", { name: NAME })}
    </Banner>
  );
}

function Trouble({ canteen, view, changed, ready = true }: { canteen: Canteen; view: CanteenView; changed: () => void; ready?: boolean }) {
  if (!view.fail || view.status?.state !== "connected") return null;
  const last = updated(view);
  return (
    <Banner
      tone="warn"
      action={
        <Button variant="ghost" disabled={view.busy || !ready} onClick={() => void canteen.sync(true).then((wrote) => wrote && changed())}>
          {t("Try Again")}
        </Button>
      }
    >
      {[failText(view.fail), last].filter(Boolean).join(" · ")}
    </Banner>
  );
}

function StateLine({ view, go }: { view: CanteenView; go: (path: string) => void }) {
  return (
    <button type="button" className="h-ct-line" onClick={() => go(CANTEEN_PATH)}>
      <span role="status">
        {view.status?.state === "none"
          ? t("{name} isn’t connected on this device", { name: NAME })
          : view.busy || !view.status?.lastSync
            ? t("Getting your meals…")
            : `${NAME} · ${updated(view)}`}
      </span>
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

export function CanteenLine({ canteen, go, changed }: { canteen: Canteen; go: (path: string) => void; changed: () => void }) {
  const view = useKitchen();
  const { status } = view;
  if (!status) return null;
  if (status.state === "held") return <OtherMember canteen={canteen} view={view} changed={changed} />;
  if (status.state === "reauth")
    return (
      <>
        <Expired canteen={canteen} />
        {view.fail ? (
          <p className="h-note" role="status">
            {failText(view.fail)}
          </p>
        ) : null}
      </>
    );
  if (status.state === "connected" && view.fail) return <Trouble canteen={canteen} view={view} changed={changed} />;
  return (
    <>
      <StateLine view={view} go={go} />
      {view.fail ? (
        <p className="h-note" role="status">
          {failText(view.fail)}
        </p>
      ) : null}
    </>
  );
}

export function NoMeals({ canteen, go, changed }: { canteen: Canteen; go: (path: string) => void; changed: () => void }) {
  const view = useKitchen();
  const { status } = view;
  if (!status) return null;
  if (status.state === "none") return <ConnectPanel canteen={canteen} view={view} />;
  if (status.state === "held") return <OtherMember canteen={canteen} view={view} changed={changed} />;
  if (status.state === "reauth") return <Expired canteen={canteen} />;
  if (first(view)) return <Waiting title={t("Getting your meals…")} />;
  if (view.fail) return <Trouble canteen={canteen} view={view} changed={changed} />;
  return (
    <>
      <StateLine view={view} go={go} />
      <section className="h-card h-ct" aria-labelledby="h-ct-n">
        <div className="h-ct-h">
          <h2 id="h-ct-n">{t("No meals yet")}</h2>
          <MealArt />
        </div>
        <p>{t("Show your member code when you order at {name}, and the meal appears here.", { name: NAME })}</p>
      </section>
    </>
  );
}

export function CanteenCard({ go }: { go: (path: string) => void }) {
  const view = useKitchen();
  const { status } = view;
  if (!status) return null;
  const text =
    status.state === "none"
      ? t("See what’s in your canteen meals")
      : status.state === "reauth"
        ? t("{name} authorization has expired. Connect again.", { name: NAME })
        : status.state === "held"
          ? t("Check which member account you connected.")
          : first(view)
            ? t("Getting your meals…")
            : view.fail
              ? failText(view.fail)
              : t("Show your member code when you order, and the meal appears here.");
  return (
    <section className="h-sky h-hero h-sl-tap h-meal h-ct-c">
      <div>
        <h2>
          <button type="button" className="h-sl-open" onClick={() => go("health/meals")}>
            {status.state === "none" ? t("Connect {name}", { name: NAME }) : t("Healthy Meals")}
            <ChevronRight aria-hidden="true" />
          </button>
        </h2>
        <p>{text}</p>
      </div>
      <MealArt />
    </section>
  );
}

const stateText = (view: CanteenView): string | null => {
  switch (view.status?.state) {
    case undefined:
      return null;
    case "none":
      return t("Not connected");
    case "reauth":
      return t("Reconnect needed");
    case "held":
      return t("Check Account");
    default:
      return updated(view) ?? t("Connected");
  }
};

export function CanteenRow({ go }: { go: (path: string) => void }) {
  const view = useKitchen();
  const state = view.status?.state;
  return (
    <RowButton
      icon={<Utensils />}
      label={NAME}
      note={t("Canteen meals")}
      value={stateText(view)}
      tone={state === "connected" ? "ok" : state === "reauth" || state === "held" ? "warn" : undefined}
      onClick={() => go(CANTEEN_PATH)}
    />
  );
}

export function CanteenPage({
  deps,
  ready,
  stamp,
  back,
  go,
  changed,
}: {
  deps: Pick<Deps, "canteen" | "meals" | "db" | "shell" | "takeQuery">;
  ready: boolean;
  stamp: number;
  back: () => void;
  go: (path: string) => void;
  changed: () => void;
}) {
  const { canteen, meals, takeQuery } = deps;
  const view = useKitchen();
  const [returning, setReturning] = useState(() => !!canteen && /[?&](?:code|error)=/.test(location.search));
  const [saved, setSaved] = useState<boolean | null>(null);
  const [ask, setAsk] = useState<"off" | "erase" | null>(null);
  const ran = useRef(false);
  useEffect(() => {
    if (!returning || !canteen || ran.current) return;
    ran.current = true;
    void canteen.finish(takeQuery()).then(() => {
      setReturning(false);
      go("health/meals");
    });
  }, [returning, canteen, takeQuery, go]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp is how a refresh asks for a new reading
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void meals.last().then(
      (day) => live && setSaved(day !== null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [meals, ready, stamp]);
  useEffect(() => {
    if (!canteen || !ready || returning) return;
    void canteen.sync().then((wrote) => wrote && changed());
  }, [canteen, ready, returning, changed]);
  const erase = useCallback(async () => {
    const wipe = async () => void (await deps.db.rpc.eraseSource({ connector: "healthyliving" }));
    const ok = canteen
      ? await canteen.stop(wipe)
      : await wipe().then(
          () => true,
          () => false,
        );
    changed();
    if (ok) {
      setSaved(false);
      deps.shell.toast(t("Deleted"));
    } else if (canteen && canteen.view().status?.state !== "none")
      deps.shell.toast(
        canteen.view().status?.state === "reauth"
          ? t("Nothing was deleted, because {name} authorization has expired. You can delete the saved meals now.", { name: NAME })
          : t("Nothing was deleted. Check the connection, then try again."),
        true,
      );
    else deps.shell.toast(t("Couldn’t delete. Try again, and reload the page if it keeps failing."), true);
  }, [canteen, deps, changed]);

  if (returning)
    return (
      <div className="h-page">
        <TopBar title={NAME} back="page" onBack={back} />
        <Waiting title={t("Connecting to {name}…", { name: NAME })} />
      </div>
    );
  const state = view.status?.state ?? null;
  const on = state === "connected";
  const last = updated(view);
  return (
    <div className="h-page h-more">
      <TopBar title={NAME} back="page" onBack={back} />
      {canteen && state === "none" ? <ConnectPanel canteen={canteen} view={view} /> : null}
      {canteen && state === "held" ? <OtherMember canteen={canteen} view={view} changed={changed} ready={ready} /> : null}
      {canteen && state === "reauth" ? <Expired canteen={canteen} /> : null}
      {canteen && on ? <Trouble canteen={canteen} view={view} changed={changed} ready={ready} /> : null}
      {on ? (
        <ul className="h-rows h-ct-f">
          <li>
            <span>{t("Member")}</span>
            <b>{view.status?.name ?? t("Connected")}</b>
          </li>
          <li>
            <span>{t("Meals")}</span>
            <b role="status">{view.busy || first(view) ? t("Getting your meals…") : last}</b>
          </li>
        </ul>
      ) : null}
      {saved ? (
        <ul className="h-rows">
          <li>
            <RowButton icon={<Utensils />} label={t("See Your Meals")} onClick={() => go("health/meals")} />
          </li>
        </ul>
      ) : null}
      {canteen && (on || state === "reauth") ? (
        <div className="h-ct-a">
          {on ? (
            <Button
              variant="primary"
              disabled={view.busy || !ready}
              onClick={() => void canteen.sync(true).then((wrote) => wrote && changed())}
            >
              {view.busy ? t("Updating…") : t("Update Now")}
            </Button>
          ) : null}
          <Button disabled={view.busy} onClick={() => setAsk("off")}>
            {t("Disconnect")}
          </Button>
        </div>
      ) : null}
      {saved && state !== "held" ? (
        <div className="h-ct-a">
          <Button variant="danger" disabled={view.busy || !ready} onClick={() => setAsk("erase")}>
            {on ? t("Delete Meals and Disconnect") : t("Delete Saved Meals")}
          </Button>
        </div>
      ) : null}
      {!canteen && saved === false ? <p className="h-note">{t("No data yet")}</p> : null}
      <Confirm
        open={ask === "off"}
        onOpenChange={(o) => !o && setAsk(null)}
        title={t("Disconnect {name}?", { name: NAME })}
        description={t("New meals won’t be added on this device. Meals already saved stay.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Disconnect")}
        onAction={() => {
          setAsk(null);
          void canteen?.stop();
        }}
      />
      <TwiceConfirm
        open={ask === "erase"}
        title={t("Delete your canteen meals?")}
        description={
          on
            ? t("Saved meals are deleted from all your synced devices, and {name} is disconnected on each of them.", { name: NAME })
            : t(
                "Saved meals are deleted from all your synced devices. A device still connected to {name} will bring recent meals back, so disconnect it first.",
                { name: NAME },
              )
        }
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          setAsk(null);
          void erase();
        }}
      />
    </div>
  );
}
