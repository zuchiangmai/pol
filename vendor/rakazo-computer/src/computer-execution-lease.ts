// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407:
// extracted pure execution lease constants and lifecycle claim checks without @rakazo/db Prisma dependencies.

export const EXECUTION_LEASE_MS = 5 * 60_000;

export const BOOT_CLAIM_STALE_MS = EXECUTION_LEASE_MS;

export interface ComputerExecutionLease {
  computerId: string;
  botId: string;
  runId: string;
  fence: number;
}

/**
 * Booting and suspending claims newer than an execution-lease TTL are live.
 * Older ones are abandoned: the worker died mid-transition, and Reset or a later
 * provision may reclaim them. Missing stamps fail closed (treated as live).
 */
export function isAbandonedLifecycleClaim(
  updatedAt: Date | null | undefined,
  now = Date.now(),
): boolean {
  return updatedAt instanceof Date && now - updatedAt.getTime() >= BOOT_CLAIM_STALE_MS;
}

export function isLiveSuspending(computer: {
  state: string;
  updatedAt?: Date | null | undefined;
}): boolean {
  return computer.state === "suspending" && !isAbandonedLifecycleClaim(computer.updatedAt);
}
