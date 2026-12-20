export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}
