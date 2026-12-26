import { useId } from "react";
import { DeviceArt } from "../devices/device-icon.tsx";
import type { Kind } from "../devices/device-names.ts";
import { DEVICE_MODEL } from "../devices/device-names.ts";
import { arcPath } from "../devices/visit/ink-ring.tsx";
import { STAMP_RING } from "../devices/visit/ring.ts";

const inkDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

const Ring = ({ kind, r, width }: { kind: Kind; r: number; width: number }) =>
  STAMP_RING[kind].map((a) => <path key={a.from} d={arcPath(a.from, a.to, r)} strokeWidth={width} />);

export function Stamp({ kind, day }: { kind: Kind; day: string }) {
  const id = useId();
  const date = inkDate.format(new Date(`${day}T12:00`));
  return (
    <>
      <svg className="h-st-sm" viewBox="28 28 344 344" aria-hidden="true">
        <g transform="rotate(-9 200 200)">
          <Ring kind={kind} r={160} width={15} />
          <circle cx="200" cy="200" r="134" strokeWidth="5" />
          <g transform="translate(140 82) scale(2.5)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <DeviceArt kind={kind} />
          </g>
          <text className="h-st-d" x="200" y="268" fontSize="58" textAnchor="middle">
            {date}
          </text>
        </g>
      </svg>
      <svg className="h-st-lg" viewBox="28 28 344 344" aria-hidden="true">
        <filter id={`${id}c`} x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency="0.12" numOctaves="3" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.8" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <path id={`${id}d`} d="M73 200A127 127 0 0 1 327 200" stroke="none" />
        <path id={`${id}e`} d="M53 200A147 147 0 0 0 347 200" stroke="none" />
        <g transform="rotate(-12 200 200)" filter={`url(#${id}c)`}>
          <Ring kind={kind} r={164} width={9} />
          <circle cx="200" cy="200" r="153" strokeWidth="1.8" />
          <circle cx="200" cy="200" r="114" strokeWidth="2.2" />
          <circle cx="200" cy="200" r="109" strokeWidth=".8" strokeDasharray="3 3" />
          <path className="h-st-f" d={STAR} />
          <path className="h-st-f" d={STAR} transform="translate(272)" />
          <text fontSize="27" letterSpacing="4">
            <textPath href={`#${id}d`} startOffset="50%" textAnchor="middle">
              Checked in
            </textPath>
          </text>
          <text fontSize="17" letterSpacing="1.6">
            <textPath href={`#${id}e`} startOffset="50%" textAnchor="middle">
              {DEVICE_MODEL[kind]}
            </textPath>
          </text>
          <g transform="translate(154 106) scale(1.92)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <DeviceArt kind={kind} />
          </g>
          <text className="h-st-d" x="200" y="252" fontSize="38" textAnchor="middle">
            {date}
          </text>
        </g>
      </svg>
    </>
  );
}

const STAR = "M64 193L66.06 197.17L70.66 197.84L67.33 201.09L68.12 205.67L64 203.5L59.88 205.67L60.67 201.09L57.34 197.84L61.94 197.17Z";
