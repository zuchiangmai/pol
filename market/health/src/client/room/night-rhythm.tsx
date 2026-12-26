import { domain } from "@pol/locale/words";
import { useMemo, useState } from "react";
import { Flower } from "../flower/flower.tsx";
import { restingMoves } from "../flower/frames.ts";
import { useCalm } from "../still.ts";

const t = domain("health");

const BREATHS = 5;

export function NightRhythm({ pace }: { pace: number }) {
  const calm = useCalm();
  const [moving, setMoving] = useState(!calm);
  const moves = useMemo(() => (moving ? restingMoves(pace, BREATHS) : null), [moving, pace]);
  const n = Math.round(pace);
  return (
    <div className="h-rhythm">
      <Flower size={184} moves={moves} onEnd={() => setMoving(false)} />
      <button type="button" className="h-fl-b" onClick={() => setMoving((m) => !m)}>
        {moving ? t("Stop") : t("Play the breathing pace")}
      </button>
      <p>
        {calm && !moving
          ? t("About {n} breaths a minute through this night.", { n })
          : t("About {n} breaths a minute through this night. The flower keeps that rhythm.", { n })}
      </p>
    </div>
  );
}
