export const wallClockNow = (): number => Date.now();

export function deviceClockNow(ctx?: { get(name: "clock"): { now(): number } | undefined }): number {
  return ctx?.get("clock")?.now() ?? wallClockNow();
}
