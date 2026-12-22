import { describe, expect, test } from "vitest";
import type { AppServices } from "../src/app.ts";
import {
  type IdentityAuthState,
  resolveServiceReadiness,
  type ServiceDirectorySnapshot,
  type ServiceReadinessState,
  serviceReadinessCopy,
} from "../src/index.ts";
import { stepOf } from "../src/link.ts";
import { resolveServiceReadiness as resolveDirect } from "../src/service-readiness.ts";

function makeSnapshot(overrides: Partial<ServiceDirectorySnapshot> = {}): ServiceDirectorySnapshot {
  return {
    phase: "ready",
    directoryMode: "authenticated",
    authState: "authenticated",
    did: "did:zu:alice",
    city: "did:zu:city",
    ownerEpoch: 1,
    credentialGeneration: 1,
    services: ["agent", "pub"],
    active: { agent: "cid-agent", pub: "cid-pub" },
    updatedAt: 1_000,
    ...overrides,
  };
}

describe("service readiness resolution and copy", () => {
  test("re-exports resolveServiceReadiness from index and types domain.services on AppServices", () => {
    expect(resolveServiceReadiness).toBe(resolveDirect);
    expect(stepOf("conflict")).toBe("no");
    const checkType: AppServices["domain.services"] = undefined;
    expect(checkType).toBeUndefined();
  });

  test("resolves ready or forbidden when service is available or mounted in snapshot.active", () => {
    expect(resolveServiceReadiness(undefined, "agent", { available: true })).toBe("ready");
    expect(resolveServiceReadiness(undefined, "agent", { available: true, hasPermission: false })).toBe("forbidden");

    const snap = makeSnapshot({ phase: "offline" });
    expect(resolveServiceReadiness(snap, "agent")).toBe("ready");
    expect(resolveServiceReadiness(snap, "agent", { hasPermission: false })).toBe("forbidden");
    expect(resolveServiceReadiness(snap, "toString")).not.toBe("ready");
  });

  test("distinguishes discovering, offline, authenticating, auth_expired, forbidden, not_found, and unavailable", () => {
    expect(resolveServiceReadiness(undefined, "agent")).toBe("discovering");

    expect(resolveServiceReadiness(makeSnapshot({ phase: "offline", active: {} }), "agent")).toBe("offline");

    expect(
      resolveServiceReadiness(makeSnapshot({ phase: "discovering", authState: "authenticating", services: [], active: {} }), "agent"),
    ).toBe("authenticating");

    for (const authState of ["auth_failed", "revoked", "unregistered", "anonymous"] as const satisfies readonly IdentityAuthState[]) {
      expect(
        resolveServiceReadiness(makeSnapshot({ authState, directoryMode: "anonymous", services: ["pub"], active: {} }), "agent", {
          requiresAuth: true,
        }),
      ).toBe("auth_expired");
    }

    expect(
      resolveServiceReadiness(
        makeSnapshot({ phase: "discovering", authState: "anonymous", directoryMode: "anonymous", services: [], active: {} }),
        "pub",
        { requiresAuth: false },
      ),
    ).toBe("discovering");

    expect(
      resolveServiceReadiness(
        makeSnapshot({ phase: "ready", authState: "revoked", directoryMode: "anonymous", services: [], active: {} }),
        "pub",
        { requiresAuth: false },
      ),
    ).toBe("not_found");

    expect(resolveServiceReadiness(makeSnapshot({ phase: "discovering", active: {} }), "agent")).toBe("discovering");
    expect(resolveServiceReadiness(makeSnapshot({ phase: "unavailable", active: {} }), "agent")).toBe("unavailable");
    expect(resolveServiceReadiness(makeSnapshot({ active: {} }), "agent", { hasPermission: false })).toBe("forbidden");

    expect(
      resolveServiceReadiness(
        makeSnapshot({ directoryMode: "anonymous", authState: "authenticated", services: ["pub"], active: {} }),
        "agent",
        { requiresAuth: true },
      ),
    ).toBe("auth_expired");

    expect(resolveServiceReadiness(makeSnapshot({ services: ["pub"], active: {} }), "agent")).toBe("not_found");
    expect(resolveServiceReadiness(makeSnapshot({ services: ["agent"], active: {} }), "agent")).toBe("unavailable");
  });

  test("returns concise Apple HIG English copy for every ServiceReadinessState", () => {
    const expected: Readonly<Record<ServiceReadinessState, string>> = {
      ready: "",
      discovering: "Connecting…",
      authenticating: "Verifying account…",
      offline: "Reconnecting…",
      auth_expired: "Sign in again to continue.",
      forbidden: "You don’t have access to this service.",
      unavailable: "Service is temporarily unavailable.",
      not_found: "This city hasn’t enabled this service.",
    };
    for (const [state, copy] of Object.entries(expected) as [ServiceReadinessState, string][]) {
      expect(serviceReadinessCopy(state)).toBe(copy);
    }
  });
});
