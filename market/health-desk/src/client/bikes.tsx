import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import type { Kit, T } from "./face.ts";
import type { BikeLine } from "./lib/desk.ts";
import { Group, Row } from "./parts.tsx";

type Riding = BikeLine & { readonly open: NonNullable<BikeLine["open"]> };
const isRiding = (b: BikeLine): b is Riding => b.state === "in_use" && b.open !== undefined;

function downText(t: T, b: BikeLine): string {
  switch (b.detail) {
    case "offline":
      return t("The bike gateway is offline.");
    case "releasing":
      return t("Resetting after a ride. Available again in a few minutes.");
    case "no_bike":
      return t("The gateway can’t reach the bike. Check that it’s plugged in.");
    default:
      return t("Unavailable");
  }
}

function metaOf(t: T, b: BikeLine, admin: boolean): ReactNode {
  if (b.stuck && !isRiding(b))
    return (
      <span>
        {admin
          ? t("The resistance didn’t reset. Check that the pedals turn freely.")
          : t("The resistance didn’t reset. Ask an admin to check the bike.")}
      </span>
    );
  if (isRiding(b))
    return (
      <>
        {b.open.mode ? (
          <>
            <span>{b.open.mode === "ramp" ? t("Max test") : t("Free ride")}</span>{" "}
          </>
        ) : null}
        <span>{t("In use since {time}", { time: fmt.time(b.open.from) })}</span>
      </>
    );
  if (b.state === "in_use") return <span>{t("In use")}</span>;
  return <span>{b.state === "available" ? t("Available") : downText(t, b)}</span>;
}

export function BikeRows({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const bikes = p.useBikes((b) => b);
  const [asking, setAsking] = useState<{ readonly k: "end"; readonly b: Riding } | { readonly k: "clear"; readonly b: BikeLine } | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (a: NonNullable<typeof asking>): Promise<void> => {
    setBusy(a.b.id);
    const done = a.k === "end" ? await p.bikeEnd(a.b.id, a.b.open.from) : await p.bikeClear(a.b.id);
    setBusy(null);
    p.refresh();
    if (!done.ok) return k.fail(done.code, "bike");
    p.toast(
      a.k === "end"
        ? t("The ride on {bike} has ended. The bike is available again once its resistance resets.", { bike: a.b.name })
        : t("{bike} is available again.", { bike: a.b.name }),
    );
  };
  if (!bikes?.length && !asking) return null;
  return (
    <Group title={t("Bikes")}>
      {(bikes ?? []).map((b) => (
        <Row
          key={b.id}
          name={b.name}
          tone={b.stuck && !isRiding(b) ? "late" : b.state === "available" ? "free" : b.state === "in_use" ? "busy" : "plain"}
          meta={metaOf(t, b, k.admin)}
        >
          {isRiding(b) ? (
            <Button
              variant="ghost"
              aria-label={t("End the ride on {bike}", { bike: b.name })}
              disabled={busy === b.id}
              onClick={() => setAsking({ k: "end", b })}
            >
              {t("End")}
            </Button>
          ) : b.stuck && k.admin ? (
            <Button
              variant="ghost"
              aria-label={t("Mark Available: {bike}", { bike: b.name })}
              disabled={busy === b.id}
              onClick={() => setAsking({ k: "clear", b })}
            >
              {t("Mark Available")}
            </Button>
          ) : null}
        </Row>
      ))}
      {asking ? (
        <AlertDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title={
            asking.k === "end"
              ? t("End the ride on {bike}?", { bike: asking.b.name })
              : t("Mark {bike} available?", { bike: asking.b.name })
          }
          description={
            asking.k === "end"
              ? t(
                  "Check on the rider first. The ride ends now and the resistance drops to a low level. The rider keeps the data recorded so far. The bike is available again once its resistance resets.",
                )
              : t("Only do this after checking that the pedals turn freely with no resistance. Anyone can then start a ride on this bike.")
          }
          cancelLabel={t("Cancel")}
          actionLabel={asking.k === "end" ? t("End Ride") : t("Mark Available")}
          danger
          onAction={() => void run(asking)}
        />
      ) : null}
    </Group>
  );
}
