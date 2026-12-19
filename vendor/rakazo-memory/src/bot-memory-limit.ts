export function botMemoryMaxBytes(): number {
  const kilobytes = Number(process.env.RAKAZO_BOT_MEMORY_MAX_KB?.trim() || 4);
  return (Number.isSafeInteger(kilobytes) && kilobytes >= 1 ? kilobytes : 4) * 1024;
}
