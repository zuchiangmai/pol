/* 服务台界面用的纯函数：从看板和谁里算出界面要画的东西。不放界面文字，不碰 DOM、网络、时钟（时刻都是参数）。 */
import type { Board, BoardLine, FdLine, Who } from "./desk.ts";

/** 开放自助的设备。后端的 board 现在不给 self（协议 4 的缺口）；没给的一律不算开放，设备码页就是空的，而不是印出一张进不去的码。 */
export const selfDevices = (b: Board): BoardLine[] => b.devices.filter((d) => d.self === true);

/** 设备码页上的二维码内容的路径部分，前面接 publicUrl 的结果（协议 3.3：城邦页面的网址） */
export const deviceCodePath = (device: string): string => `/health/d/${device}`;

/** 「YYYY-MM-DD」（后端时区的一天）换成这一天的正午（UTC）：按本地时区显示时不会差一天 */
export function dayNoon(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return new Date(t).getUTCDate() === Number(m[3]) ? t : null;
}

export interface UsedDevice {
  device: string;
  name: string;
  day: string;
  /** 这一天的正午，给 fmt.date 用；day 不规范是 null */
  at: number | null;
}
/** 用过的设备，最近的在前；设备已不在后端配置里的，名字退回设备 id */
export function usedDevices(who: Who, devices: readonly BoardLine[]): UsedDevice[] {
  const name = (id: string) => devices.find((d) => d.id === id)?.name ?? id;
  return who.history
    .map((h) => ({ device: h.device, name: name(h.device), day: h.day, at: dayNoon(h.day) }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** 他自己名下进行中的场次：已经在用这台设备或房间的，开始键换成「查看」 */
export const openFor = (who: Who, kind: "device" | "room", id: string) => who.open.find((s) => s[kind] === id);

const HM = /^(\d{2}):(\d{2})$/;
/** 本地时区的「年-月-日」加「时:分」换成毫秒；缺一项或不是真的时刻是 null */
export function localMs(day: string, hm: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const t = HM.exec(hm);
  if (!d || !t) return null;
  const [y, mo, dd, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
  const at = new Date(y, mo - 1, dd, h, mi);
  return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === dd && h < 24 && mi < 60 ? at.getTime() : null;
}

/** 睡眠屋入住的退房时刻：必填，没有预设值，必须晚于现在（后端对 until ≤ 现在回 bad） */
export function checkout(day: string, hm: string, now: number): { ok: true; until: number } | { ok: false; code: "required" | "past" } {
  const until = day && hm ? localMs(day, hm) : null;
  if (until === null) return { ok: false, code: "required" };
  return until > now ? { ok: true, until } : { ok: false, code: "past" };
}

/** 现在的本地时区偏移的「年-月-日」（DatePicker 的 from：不能选今天以前） */
export const dayKey = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** pol: a ForceDecks lease held this long is shown in red: someone may have left it on the recording screen */
export const FD_LONG_MS = 60 * 60_000;

/** pol: how a ForceDecks device stands for the board: its state, the label of whoever holds it and for how long (ms),
    and whether that's over FD_LONG_MS. Nobody holds it when there's no open or opening lease */
export function fdRow(fd: FdLine, now: number): { state: FdLine["state"]; label: string | null; held: number | null; long: boolean } {
  const l = fd.lease && (fd.lease.state === "opening" || fd.lease.state === "open") ? fd.lease : null;
  const held = l ? Math.max(0, now - l.since) : null;
  return { state: fd.state, label: l?.label ?? null, held, long: held !== null && held > FD_LONG_MS };
}
