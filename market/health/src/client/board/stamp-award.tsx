import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useId, useRef, useState } from "react";
import { DEVICES, deviceTitle, type Kind } from "../devices/registry.tsx";
import { Stamp } from "../devices/visit/stamp.tsx";
import { inTime } from "../lib/limits.ts";
import { useCalm } from "../still.ts";
import type { Row } from "./check-ins.tsx";

const t = domain("health");

const FIRST_MS = 400;
const NEXT_MS = 600;
const FALL_MS = 380;
const FLY_MS = 450;

export function StampAward({
  rows,
  spot,
  landed,
  close,
}: {
  rows: Row[];
  spot: (kind: Kind) => HTMLElement | undefined;
  landed: () => void;
  close: () => void;
}) {
  const id = useId();
  const box = useRef<HTMLDialogElement>(null);
  const stamps = useRef(new Map<Kind, HTMLSpanElement>());
  const calls = useRef({ landed, close });
  calls.current = { landed, close };
  const kept = useRef(false);
  const calm = useCalm();
  const [leaving, setLeaving] = useState(false);
  const count = rows.length;

  useEffect(() => {
    const dialog = box.current;
    dialog?.showModal();
    dialog?.scrollTo?.(0, 0);
    return () => dialog?.close();
  }, []);

  const keep = () => {
    if (kept.current) return;
    kept.current = true;
    calls.current.landed();
  };
  const keepNow = useRef(keep);
  keepNow.current = keep;
  useEffect(() => {
    const timer = setTimeout(() => keepNow.current(), FIRST_MS + (count - 1) * NEXT_MS + FALL_MS);
    return () => clearTimeout(timer);
  }, [count]);

  const collect = () => {
    if (leaving) return;
    keep();
    const runs = calm
      ? []
      : rows.flatMap((r) => {
          const from = stamps.current.get(r.kind);
          const to = spot(r.kind)?.getBoundingClientRect();
          if (!from?.animate || !to?.width || to.bottom < 0 || to.top > window.innerHeight) return [];
          const at = from.getBoundingClientRect();
          const x = to.x + to.width / 2 - at.x - at.width / 2;
          const y = to.y + to.height / 2 - at.y - at.height / 2;
          return [
            from.animate([{ transform: "none" }, { transform: `translate(${x}px, ${y}px) scale(${to.width / at.width})` }], {
              duration: FLY_MS,
              easing: "cubic-bezier(.2, 0, 0, 1)",
              fill: "forwards",
            }).finished,
          ];
        });
    if (!runs.length) return box.current?.close();
    setLeaving(true);
    void inTime(Promise.allSettled(runs), 2 * FLY_MS)
      .catch(() => {})
      .then(() => box.current?.close());
  };

  return (
    <dialog
      ref={box}
      className="h-aw"
      aria-labelledby={id}
      data-leaving={leaving ? "" : undefined}
      onCancel={(e) => {
        e.preventDefault();
        collect();
      }}
      onClose={() => {
        keep();
        calls.current.close();
      }}
    >
      <div className="h-aw-in">
        <h2 id={id}>{t("Well done.")}</h2>
        <ul className="h-aw-l" data-n={count}>
          {rows.map((r, i) => (
            <li key={r.kind} style={{ animationDelay: `${FIRST_MS + i * NEXT_MS + FALL_MS * 0.8}ms` }}>
              <span
                className="h-aw-s"
                ref={(el) => {
                  if (el) stamps.current.set(r.kind, el);
                  else stamps.current.delete(r.kind);
                }}
              >
                <i aria-hidden="true" style={{ animationDelay: `${FIRST_MS + i * NEXT_MS + FALL_MS * 0.8}ms` }} />
                <span style={{ animationDelay: `${FIRST_MS + i * NEXT_MS}ms` }}>
                  <Stamp kind={r.kind} day={r.last} />
                </span>
              </span>
              <span className="visually-hidden">
                {t("Checked in", { $ctx: "body check-in" })} {fmt.dateTime(new Date(`${r.last}T12:00`), { month: "short", day: "numeric" })}
              </span>
              <b>{deviceTitle(r.kind)}</b>
              <small>{DEVICES[r.kind].model}</small>
              <span className="h-aw-n">{t("Stamp {n}", { n: r.visits })}</span>
            </li>
          ))}
        </ul>
        <Button variant="primary" onClick={collect}>
          {t("Collect", { $ctx: "a stamp" })}
        </Button>
      </div>
    </dialog>
  );
}
