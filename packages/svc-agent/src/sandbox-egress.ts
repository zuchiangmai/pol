import { SvcFailure } from "@pol/svc-kit";
import { type ExeEgressPolicy, isBlockedHost } from "./sandbox.ts";

export const DEFAULT_SANDBOX_EGRESS: ExeEgressPolicy = "none";
const MAX_EGRESS_HOSTS = 16;

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

interface SandboxEgress {
  readonly policy: ExeEgressPolicy;
  readonly allowHosts: readonly string[];
}

type EgressDecision = { readonly allowed: true; readonly host: string } | { readonly allowed: false; readonly reason: string };

export function normalizeEgressAllowlist(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new SvcFailure("bad", "egress must be a list of domain names");
  const hosts = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") throw new SvcFailure("bad", "egress must be a list of domain names");
    const host = item.trim().toLowerCase().replace(/\.$/, "");
    if (host === "") continue;
    if (isBlockedHost(host) || !DOMAIN.test(host)) {
      throw new SvcFailure("bad", `egress domain is not allowed: ${item}`);
    }
    hosts.add(host);
  }
  if (hosts.size > MAX_EGRESS_HOSTS) throw new SvcFailure("bad", `egress allows at most ${MAX_EGRESS_HOSTS} domains`);
  return [...hosts].sort();
}

export function sandboxEgressFor(configured: ExeEgressPolicy | undefined, allowHosts: readonly string[] = []): SandboxEgress {
  return { policy: configured ?? DEFAULT_SANDBOX_EGRESS, allowHosts: [...allowHosts] };
}

function targetHost(target: string): string | undefined {
  const raw = target.trim();
  if (raw === "") return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    return undefined;
  }
}

export function egressDecision(egress: SandboxEgress, target: string): EgressDecision {
  const host = targetHost(target);
  if (!host) return { allowed: false, reason: "only http and https requests can leave the cloud computer" };
  if (isBlockedHost(host)) return { allowed: false, reason: `private, loopback or metadata address blocked: ${host}` };
  if (egress.policy === "all") return { allowed: true, host };
  if (egress.allowHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) return { allowed: true, host };
  return { allowed: false, reason: `outbound internet is off for this task: ${host} is not on its egress allowlist` };
}
