import { useId } from "react";

const inkDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function Stamp({ day }: { day: string }) {
  const id = useId();
  const date = inkDate.format(new Date(`${day}T12:00`));
  return (
    <>
      <svg className="h-st-sm" viewBox="6 6 148 148" aria-hidden="true">
        <path id={`${id}b`} d="M28 80A52 52 0 0 1 132 80" stroke="none" />
        <g transform="rotate(-7.5 80 80)">
          <circle cx="80" cy="80" r="72" strokeWidth="3" />
          <circle cx="80" cy="80" r="66" strokeWidth="1.2" strokeDasharray="4 2.5" />
          <circle cx="80" cy="80" r="43" strokeDasharray="2.5 2.5" strokeOpacity=".75" />
          <path className="h-st-f" d={SMALL_STAR} />
          <path className="h-st-f" d={SMALL_STAR} transform="translate(116)" />
          <path d="M73 140h.01M80 140h.01M87 140h.01" strokeWidth="3.5" strokeLinecap="round" />
          <text fontSize="14.5" letterSpacing=".8">
            <textPath href={`#${id}b`} startOffset="50%" textAnchor="middle">
              Checked in
            </textPath>
          </text>
          <text className="h-st-d" x="80" y="88.5" fontSize="24" strokeWidth="5" textAnchor="middle">
            {date}
          </text>
        </g>
      </svg>
      <svg className="h-st-lg" viewBox="32 32 336 336" aria-hidden="true">
        <filter id={`${id}c`} x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency="0.12" numOctaves="3" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.8" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <path id={`${id}d`} d="M73 200A127 127 0 0 1 327 200" stroke="none" />
        <path id={`${id}e`} d="M57 200A143 143 0 0 0 343 200" stroke="none" />
        <g transform="rotate(-12 200 200)" filter={`url(#${id}c)`} opacity=".92">
          <circle cx="200" cy="200" r="164" strokeWidth="4.2" strokeDasharray="140 1 65 1.5 120 1 85 2" />
          <circle cx="200" cy="200" r="156" strokeWidth="1.8" />
          <circle cx="200" cy="200" r="116" strokeWidth="2.2" />
          <circle cx="200" cy="200" r="111" strokeWidth=".8" strokeDasharray="3 3" />
          <circle cx="200" cy="200" r="82" strokeWidth="1.5" strokeDasharray="6 4" strokeOpacity=".8" />
          <path className="h-st-f" d={LARGE_STAR} />
          <path className="h-st-f" d={LARGE_STAR} transform="translate(272)" />
          <text fontSize="26" letterSpacing="4">
            <textPath href={`#${id}d`} startOffset="50%" textAnchor="middle">
              Checked in
            </textPath>
          </text>
          <text fontSize="18" letterSpacing="3">
            <textPath href={`#${id}e`} startOffset="50%" textAnchor="middle">
              Body check-in
            </textPath>
          </text>
          <text className="h-st-d" x="200" y="213" fontSize="37" strokeWidth="10" textAnchor="middle">
            {date}
          </text>
        </g>
      </svg>
    </>
  );
}

const SMALL_STAR = "M22 80L23.2 82.5L26 82.8L24 84.8L24.5 87.5L22 86.2L19.5 87.5L20 84.8L18 82.8L20.8 82.5Z";
const LARGE_STAR =
  "M64 193L66.06 197.17L70.66 197.84L67.33 201.09L68.12 205.67L64 203.5L59.88 205.67L60.67 201.09L57.34 197.84L61.94 197.17Z";
