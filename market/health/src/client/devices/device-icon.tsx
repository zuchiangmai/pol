import { DEVICES, type Kind } from "./registry.tsx";

export const DeviceArt = ({ kind }: { kind: Kind }) => DEVICES[kind].art;

export const DeviceIcon = ({ kind }: { kind: Kind }) => (
  <svg className="h-dev-i" viewBox="0 0 48 48" aria-hidden="true">
    {DEVICES[kind].art}
  </svg>
);
