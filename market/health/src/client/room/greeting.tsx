import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Flower } from "../flower/flower.tsx";
import { useCalm } from "../still.ts";
import { warmBells } from "./bells.ts";
import { Bloom, justArrived } from "./bloom.tsx";
import type { GreetingKind } from "./greeting-when.ts";
import type { RoomStay } from "./room-flow.ts";

const t = domain("health");

function Card({ title, top, children }: { title: string; top?: ReactNode; children?: ReactNode }) {
  const id = useId();
  return (
    <section className="h-sec h-greet" aria-labelledby={id}>
      {top}
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

const LEAVE_MS = 1600;

export function Arrive({ stay }: { stay: RoomStay }) {
  const [phase, setPhase] = useState<"here" | "leaving" | "gone">(() => (justArrived(stay.stay, Date.now()) ? "here" : "gone"));
  const calm = useCalm();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase !== "leaving") return;
    const card = box.current;
    if (card && !calm)
      card.animate?.([{ height: `${card.offsetHeight}px` }, { height: "0px", marginBottom: "-16px" }], {
        duration: LEAVE_MS,
        easing: "cubic-bezier(.4, 0, .2, 1)",
        fill: "forwards",
      });
    const timer = setTimeout(() => setPhase("gone"), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [phase, calm]);
  if (phase === "gone") return null;
  return (
    <div ref={box} className="h-arrive" data-out={phase === "leaving" ? "" : undefined}>
      <Card title={t("You’re here. Sit for a while. There’s no rush.")} top={<Bloom done={() => setPhase("leaving")} />}></Card>
    </div>
  );
}

function WaitCard() {
  return (
    <Card title={t("Good morning.")}>
      <p>{t("Last night’s report isn’t here yet.")}</p>
      <p className="h-greet-m">{t("No need to wait for it. Have some water first.")}</p>
    </Card>
  );
}

function NightCard({ late, breathe }: { late: boolean; breathe: () => void }) {
  useEffect(warmBells, []);
  return (
    <Card top={<Flower size={168} />} title={late ? t("It’s fine to still be awake.") : t("That’s enough for today.")}>
      <p>{t("For a quiet moment, breathe slowly with the light for one minute.")}</p>
      <Button variant="secondary" onClick={breathe}>
        {t("Start")}
      </Button>
    </Card>
  );
}

export function Greeting({ kind, breathe }: { kind: GreetingKind; breathe: () => void }) {
  if (kind === "evening" || kind === "late") return <NightCard late={kind === "late"} breathe={breathe} />;
  return kind === "morning" ? <WaitCard /> : null;
}
