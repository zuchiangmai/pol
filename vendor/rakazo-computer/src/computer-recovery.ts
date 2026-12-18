// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407:
// replaced @rakazo/* workspace package imports with ./types.ts.

import { RELEASED_CONTROL, type ComputerRef, type ComputerState } from "./types.ts";

// Only a later save proves the machine worked again and earns another automatic recovery.
export function damageRecovery(
  computer: { homeRevisionAt: Date | null; autoRecoveredAt: Date | null },
  ref: ComputerRef,
) {
  const last = computer.autoRecoveredAt;
  if (last && !(computer.homeRevisionAt && computer.homeRevisionAt > last)) return "quarantine";
  return ref.fresh ? "destroy" : "stop";
}

export function provisionRollback(
  ref: ComputerRef | undefined,
  reconnecting: boolean,
  damaged: boolean,
) {
  // A failed reconnect does not own the live workspace. Only damage warrants stopping it.
  if (!ref || (reconnecting && !ref.fresh && !damaged)) return undefined;
  return ref;
}

export function failedProvision(
  existing: { state: string; providerRef: string | null; kind: string; restorePending: boolean },
  input: {
    provisioned: ComputerRef | undefined;
    reconnecting: boolean;
    pendingRevoke: boolean;
    incomplete: boolean;
    damaged: boolean;
    unsafeStop: boolean;
    rollbackFailed: boolean;
    retainForRetry?: boolean | undefined;
    reclaimed: boolean;
  },
) {
  const { provisioned: ref, reconnecting, incomplete, damaged, unsafeStop, rollbackFailed } = input;
  const kept =
    input.retainForRetry || (rollbackFailed && (!reconnecting || (unsafeStop && ref?.fresh)))
      ? ref
      : undefined;
  const releaseControl = damaged && !rollbackFailed;
  let state: ComputerState;
  if (damaged || ((reconnecting || rollbackFailed) && unsafeStop)) {
    state = "quarantined";
  } else if (
    input.pendingRevoke &&
    ref &&
    !reconnecting &&
    !rollbackFailed &&
    !ref.fresh &&
    ref.providerRef === existing.providerRef &&
    ref.kind === existing.kind &&
    (existing.state === "stopped" || existing.state === "suspended")
  ) {
    state = existing.state;
  } else if (reconnecting && !existing.restorePending && !incomplete) {
    state = "running";
  } else {
    state = "error";
  }
  return {
    kept,
    releaseControl,
    data: {
      state,
      ...(kept
        ? {
            providerRef: kept.providerRef,
            kind: kept.kind,
            ownConnection: kept.ownConnection === true,
            restorePending: needsWorkspaceRestore(existing, kept, input.reclaimed),
          }
        : {}),
      ...(incomplete || damaged ? { restorePending: true } : {}),
      ...(releaseControl ? RELEASED_CONTROL : {}),
    },
  };
}

export function needsWorkspaceRestore(
  existing: { providerRef: string | null; kind: string; restorePending: boolean },
  ref: ComputerRef,
  reclaimed: boolean,
): boolean {
  return (
    reclaimed ||
    existing.restorePending ||
    ref.fresh === true ||
    !existing.providerRef ||
    existing.providerRef !== ref.providerRef ||
    existing.kind !== ref.kind
  );
}

export function failedReplacementState(
  previous: string,
  phase: "saving" | "recreating" | "stopped",
  retained: boolean,
): ComputerState | undefined {
  if (phase === "stopped") return undefined;
  if (retained && (previous === "stopped" || previous === "suspended")) return previous;
  if (previous === "quarantined") return previous;
  if (previous === "running" && phase === "saving") return previous;
  return "error";
}
