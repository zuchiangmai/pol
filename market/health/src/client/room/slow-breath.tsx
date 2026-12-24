import { domain } from "@pol/locale/words";
import { Bell, BellOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { holdScreen, onHidden } from "../devices/bike/room-live.ts";
import { Flower } from "../flower/flower.tsx";
import { guidedMoves } from "../flower/frames.ts";
import { useCalm } from "../ink/still.ts";
import { bellsOn, hushBells, keepBells, startBells, strike } from "./bells.ts";
import { type Breath, breathAt, glowAt, LENGTHS } from "./breaths.ts";

const t = domain("health");

const TOLD = 3;
const TIP_S = 12;

export function SlowBreath({ close }: { close: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const leave = useRef(close);
  leave.current = close;
  const calm = useCalm();
  const [bell, setBell] = useState(bellsOn);
  const [now, setNow] = useState<Breath>({ phase: "in", index: 0 });
  const [tip, setTip] = useState(true);
  const done = now.phase === "done";
  const shut = useCallback(() => box.current?.close(), []);

  useEffect(() => {
    const dialog = box.current;
    dialog?.showModal();
    const stop = onHidden(() => dialog?.close());
    return () => {
      stop();
      hushBells();
      dialog?.close();
    };
  }, []);

  const began = useRef(performance.now());
  useEffect(() => {
    const from = began.current;
    const timer = setInterval(() => {
      const sec = (performance.now() - from) / 1000;
      const next = breathAt(sec);
      setNow((b) => (b.phase === next.phase && b.index === next.index ? b : next));
      setTip(sec < TIP_S);
      if (next.phase === "done") clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, []);

  const moves = useMemo(() => guidedMoves(LENGTHS, calm, glowAt), [calm]);

  useEffect(() => (done ? undefined : holdScreen()), [done]);

  const { index } = now;
  const struck = useRef<number | null>(null);
  useEffect(() => {
    if (struck.current === index) return;
    struck.current = index;
    if (bell) void strike(index === 0 || done ? "long" : "short");
  }, [index, done, bell]);

  const words = done
    ? t("You can put the phone down now. Good night.")
    : calm || index < TOLD
      ? now.phase === "in"
        ? t("In", { $ctx: "breathe in" })
        : t("Out", { $ctx: "breathe out" })
      : "";
  return (
    <dialog ref={box} className="h-breath" aria-label={t("Slow breathing")} aria-describedby="h-breath-s" onClose={() => leave.current()}>
      <p id="h-breath-s" className="visually-hidden" role="status">
        {done ? t("You can put the phone down now. Good night.") : t("Slow breathing started. Three minutes.")}
      </p>
      <p className="visually-hidden" role="status">
        {bell && !done ? t("Breathe in each time you hear the bell.") : ""}
      </p>
      {done ? (
        <span />
      ) : (
        <button
          type="button"
          className="h-breath-b"
          aria-pressed={bell}
          onClick={() => {
            keepBells(!bell);
            if (bell) hushBells();
            else startBells();
            setBell(!bell);
          }}
        >
          {bell ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
          {t("Bell")}
        </button>
      )}
      <div className="h-breath-m" aria-hidden="true">
        {done ? null : (
          <div className="h-breath-o">
            <Flower size="100%" moves={moves} since={began.current} />
          </div>
        )}
        <p>{words}</p>
      </div>
      <p className="h-breath-t">
        {tip && !done ? t("Breathe gently, not deeply. If it feels uncomfortable, stop and breathe as usual.") : ""}
      </p>
      <button type="button" className="h-breath-e" onClick={shut}>
        {done ? t("Back") : t("End")}
      </button>
    </dialog>
  );
}
