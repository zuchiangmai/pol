/** Authentication lifecycle of the device's active identity against the city host. */
export type IdentityAuthState = "anonymous" | "authenticating" | "authenticated" | "unregistered" | "auth_failed" | "revoked";

/** Whether the last loaded host service directory reflects an authenticated or anonymous request. */
export type ServiceDirectoryMode = "authenticated" | "anonymous";

/** Lifecycle phase of `/.well-known/zu-svc` service discovery against the city host. */
export type ServiceDiscoveryPhase = "discovering" | "ready" | "offline" | "unavailable";

/** Distinct readiness states of a named city service from an app's perspective. */
export type ServiceReadinessState =
  | "discovering"
  | "authenticating"
  | "ready"
  | "offline"
  | "auth_expired"
  | "forbidden"
  | "unavailable"
  | "not_found";

/** Immutable reactive snapshot published on `domain.services` by the device service directory. */
export interface ServiceDirectorySnapshot {
  readonly phase: ServiceDiscoveryPhase;
  readonly directoryMode: ServiceDirectoryMode;
  readonly authState: IdentityAuthState;
  readonly did: string | undefined;
  readonly city: string | undefined;
  readonly ownerEpoch: number;
  readonly credentialGeneration: number;
  readonly services: readonly string[];
  readonly active: Readonly<Record<string, string>>;
  readonly updatedAt: number;
  readonly retryAt?: number | undefined;
  readonly errorWord?: string | undefined;
}

/** Caller overrides when resolving readiness for a specific city service. */
export interface ResolveServiceReadinessOptions {
  readonly available?: boolean | undefined;
  readonly requiresAuth?: boolean | undefined;
  readonly hasPermission?: boolean | undefined;
}

/** Resolves the deterministic readiness state of `service` from the current directory snapshot and local injection flags. */
export function resolveServiceReadiness(
  snapshot: ServiceDirectorySnapshot | undefined,
  service: string,
  options?: ResolveServiceReadinessOptions,
): ServiceReadinessState {
  if (!snapshot) {
    if (options?.available === true) {
      return options.hasPermission === false ? "forbidden" : "ready";
    }
    return "discovering";
  }
  if (options?.hasPermission === false) return "forbidden";
  const activeSource = Object.hasOwn(snapshot.active, service) ? snapshot.active[service] : undefined;
  const hasNonCityActive = activeSource !== undefined && activeSource !== "city";
  if (snapshot.phase === "offline" && !hasNonCityActive) {
    return "offline";
  }
  if (
    options?.requiresAuth !== false &&
    !hasNonCityActive &&
    (snapshot.authState === "auth_failed" ||
      snapshot.authState === "revoked" ||
      snapshot.authState === "unregistered" ||
      (options?.requiresAuth === true && snapshot.authState === "anonymous"))
  ) {
    return "auth_expired";
  }
  const isMounted = options?.available === true || activeSource !== undefined;
  if (isMounted) {
    return "ready";
  }
  if (options?.requiresAuth !== false) {
    if (snapshot.authState === "authenticating") return "authenticating";
    if (snapshot.authState === "anonymous") return "auth_expired";
  }
  if (snapshot.phase === "discovering") return "discovering";
  if (snapshot.phase === "unavailable") return "unavailable";
  if (options?.requiresAuth === true && snapshot.directoryMode === "anonymous") return "auth_expired";
  if (!snapshot.services.includes(service)) return "not_found";
  return "unavailable";
}

/** Concise Apple HIG English status copy for a `ServiceReadinessState` (`""` when ready). */
export function serviceReadinessCopy(state: ServiceReadinessState): string {
  switch (state) {
    case "ready":
      return "";
    case "discovering":
      return "Connecting…";
    case "authenticating":
      return "Verifying account…";
    case "offline":
      return "Reconnecting…";
    case "auth_expired":
      return "Sign in again to continue.";
    case "forbidden":
      return "You don’t have access to this service.";
    case "unavailable":
      return "Service is temporarily unavailable.";
    case "not_found":
      return "This city hasn’t enabled this service.";
  }
}
