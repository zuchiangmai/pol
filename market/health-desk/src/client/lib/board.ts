import type { Board, BoardLine, FdLine, Who } from "./desk.ts";

export const DESK_ROOMS = false;

export const selfDevices = (b: Board): BoardLine[] => b.devices.filter((d) => d.self === true);

export const deviceCodePath = (device: string): string => `/health/d/${device}`;

function dayNoon(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return new Date(t).getUTCDate() === Number(m[3]) ? t : null;
}

interface UsedDevice {
  device: string;
  name: string;
  day: string;
  at: number | null;
}
export function usedDevices(who: Who, devices: readonly BoardLine[]): UsedDevice[] {
  const name = (id: string) => devices.find((d) => d.id === id)?.name ?? id;
  return who.history
    .map((h) => ({ device: h.device, name: name(h.device), day: h.day, at: dayNoon(h.day) }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

export const openFor = (who: Who, kind: "device" | "room", id: string) => who.open.find((s) => s[kind] === id);

const HM = /^(\d{2}):(\d{2})$/;
function localMs(day: string, hm: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const t = HM.exec(hm);
  if (!d || !t) return null;
  const [y, mo, dd, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
  const at = new Date(y, mo - 1, dd, h, mi);
  return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === dd && h < 24 && mi < 60 ? at.getTime() : null;
}

export function checkout(day: string, hm: string, now: number): { ok: true; until: number } | { ok: false; code: "required" | "past" } {
  const until = day && hm ? localMs(day, hm) : null;
  if (until === null) return { ok: false, code: "required" };
  return until > now ? { ok: true, until } : { ok: false, code: "past" };
}

export const dayKey = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const FD_LONG_MS = 60 * 60_000;

export function fdRow(fd: FdLine, now: number): { state: FdLine["state"]; label: string | null; held: number | null; long: boolean } {
  const l = fd.lease && (fd.lease.state === "opening" || fd.lease.state === "open") ? fd.lease : null;
  const held = l ? Math.max(0, now - l.since) : null;
  return { state: fd.state, label: l?.label ?? null, held, long: held !== null && held > FD_LONG_MS };
}
