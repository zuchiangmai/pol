import type { ReactNode } from "react";
import type { DEVICE_MODEL } from "./device-names.ts";

const ART: Record<keyof typeof DEVICE_MODEL, ReactNode> = {
  seca: (
    <>
      <rect x="8" y="38" width="32" height="5" rx="2" />
      <path d="M24 38V5h-9M12 38V29a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v9M24 15h4" />
      <rect x="28" y="11" width="7" height="9" rx="1.5" />
    </>
  ),
  dynamo: (
    <>
      <path d="M33 15H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h27l4 3V12zM10 15v18" />
      <path d="M37 12h5a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3h-5" />
      <rect x="15" y="19" width="14" height="6" rx="1" />
      <path d="M15.5 29H18M20.8 29h2.5M26 29h2.5" />
    </>
  ),
  fd: (
    <>
      <path d="M9 13h13v20H4zM39 13H26v20h18zM4 33v3h18v-3M26 33v3h18v-3" />
      <path d="M7 36v3M19 36v3M29 36v3M41 36v3" />
    </>
  ),
  bike: (
    <>
      <circle cx="14" cy="31" r="9" />
      <circle cx="31" cy="33" r="5" />
      <path d="M14 22l12-1 6 7M14 40h17v-2M26 21V15h12M18 15h8M20 8v7M15 8h10M31 33l5 3M5 43h38" />
      <path d="M38 17V9h3a4 4 0 0 1 0 8" />
    </>
  ),
};

export const DeviceArt = ({ kind }: { kind: keyof typeof DEVICE_MODEL }) => ART[kind];

export const DeviceIcon = ({ kind }: { kind: keyof typeof DEVICE_MODEL }) => (
  <svg className="h-dev-i" viewBox="0 0 48 48" aria-hidden="true">
    {ART[kind]}
  </svg>
);
