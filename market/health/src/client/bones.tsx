import { domain } from "@pol/locale/words";
import { type ReactNode, useEffect, useState } from "react";
import { Bones } from "./loading/dots.tsx";
import type { Shape } from "./loading/shapes.ts";

const t = domain("health");

const LONG_MS = 8_000;
const waiting: symbol[] = [];

export const Bar = ({ w = "100%", h = 14 }: { w?: string; h?: number }) => <i style={{ inlineSize: w, blockSize: h }} />;

export function Placeholder({ title, shape, children }: { title?: string; shape?: Shape | readonly Shape[]; children: ReactNode }) {
  const [lead, setLead] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const me = Symbol();
    waiting.push(me);
    setLead(waiting[0] === me);
    const timer = setTimeout(() => setLong(waiting[0] === me), LONG_MS);
    return () => {
      clearTimeout(timer);
      waiting.splice(waiting.indexOf(me), 1);
    };
  }, []);
  return (
    <div className="h-bones">
      <p role={lead || long ? "status" : undefined}>
        <span className="visually-hidden">{title ?? t("Loading…")}</span>
        {long ? <span className="h-bones-long">{t("Taking a little longer than usual.")}</span> : null}
      </p>
      <Bones shape={shape}>{children}</Bones>
    </div>
  );
}

export const ValueWait = () => (
  <span className="h-bones-b h-value-wait">
    <Bar w="52px" h={16} />
    <span className="visually-hidden">{t("Loading…")}</span>
  </span>
);

const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

export const BoneRows = ({ n, h = 54 }: { n: number; h?: number }) => (
  <div className="h-bone-card">
    {upTo(n).map((i) => (
      <div key={i} className="h-bone-row" style={{ blockSize: h }}>
        <Bar w={i % 2 ? "36%" : "28%"} />
        <Bar w="18%" />
      </div>
    ))}
  </div>
);

export const BoneCard = ({ h, children }: { h: number; children?: ReactNode }) => (
  <div className="h-bone-card h-bone-in" style={{ blockSize: h }}>
    <Bar w="34%" h={16} />
    {children ?? (
      <>
        <Bar w="92%" h={12} />
        <Bar w="70%" h={12} />
      </>
    )}
  </div>
);

export const BoneFolds = ({ n }: { n: number }) => (
  <>
    {upTo(n).map((i) => (
      <div key={i} className="h-bone-card h-bone-row" style={{ blockSize: 52 }}>
        <Bar w="30%" />
      </div>
    ))}
  </>
);

export const BoneAir = ({ n = 4 }: { n?: number }) => (
  <div className="h-bone-air">
    {upTo(n).map((i) => (
      <div key={i}>
        <Bar w={i % 2 ? "30%" : "24%"} />
        <Bar w="26%" h={18} />
        <Bar h={6} />
      </div>
    ))}
  </div>
);

export const BoneTicket = () => (
  <>
    <div className="h-bone-card h-bone-in" style={{ blockSize: 437 }}>
      <Bar w="44%" h={24} />
      <Bar h={190} />
      <Bar w="80%" />
      <Bar w="64%" />
    </div>
    <Bar h={44} />
  </>
);
