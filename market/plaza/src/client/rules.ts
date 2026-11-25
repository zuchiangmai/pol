// Pure client-side rule matching and preset discovery for 广场's UI and `/plaza/pick` drawer.

import { DEFAULT_RULES, type PlazaConfig, type PlazaEvent, type PlazaRule, type ShowcaseEvent } from "../model.ts";

export function rulesOf(config: PlazaConfig): readonly PlazaRule[] {
  return config.rules ?? DEFAULT_RULES;
}

export function matchesClientRule(e: PlazaEvent, rule: PlazaRule): boolean {
  if (rule.kind === "resident") return e.residentHosted === true;
  const needle = rule.value.trim().toLowerCase();
  if (!needle) return false;
  if (rule.kind === "person") {
    return e.host === rule.value.trim() || (e.organizer ?? "").trim().toLowerCase() === needle;
  }
  if (rule.kind === "organizer") {
    const org = (e.organizer ?? "").trim().toLowerCase();
    return org !== "" && (org === needle || org.includes(needle));
  }
  if (rule.kind === "group") {
    const grp = (e.group ?? "").trim().toLowerCase();
    return grp !== "" && (grp === needle || grp.includes(needle));
  }
  if (rule.kind === "tag") {
    return (e.tags ?? []).some((t) => t.trim().toLowerCase() === needle);
  }
  const terms = needle
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (terms.length === 0) return false;
  const hay = [e.title, e.organizer ?? "", e.group ?? "", ...(e.tags ?? [])].join("\n").toLowerCase();
  return terms.some((term) => hay.includes(term));
}

export function clientRuleRankOf(e: PlazaEvent, rules: readonly PlazaRule[]): number {
  const active = rules.filter((r) => r.on);
  for (let i = 0; i < active.length; i++) {
    const rule = active[i];
    if (rule && matchesClientRule(e, rule)) return i;
  }
  return Number.POSITIVE_INFINITY;
}

export function slugRuleId(prefix: string, label: string): string {
  const clean = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${prefix}-${clean || "rule"}`;
}

/** Auto-discovers clickable rule presets from the city's actual events so operators never have to blind-type names. */
export function discoverPresets(
  events: readonly ShowcaseEvent[],
  coming: readonly PlazaEvent[],
  existing: readonly PlazaRule[],
  residentLabel: string,
): PlazaRule[] {
  const taken = new Set(existing.map((r) => `${r.kind}:${r.value.trim().toLowerCase()}`));
  const takenLabels = new Set(existing.map((r) => r.label.trim().toLowerCase()));
  const out: PlazaRule[] = [];

  if (!existing.some((r) => r.kind === "resident")) {
    out.push({ id: "resident", label: residentLabel, kind: "resident", value: "", on: true });
  }

  const all: readonly PlazaEvent[] = [...events, ...coming];
  const orgCounts = new Map<string, { name: string; count: number }>();
  const tagCounts = new Map<string, { tag: string; count: number }>();
  const groupCounts = new Map<string, { group: string; count: number }>();

  for (const e of all) {
    const org = e.organizer?.trim() ?? "";
    if (org && !/^[0-9a-f]{16}$/i.test(org)) {
      const key = org.toLowerCase();
      const prev = orgCounts.get(key);
      orgCounts.set(key, { name: prev?.name ?? org, count: (prev?.count ?? 0) + 1 });
    }
    for (const rawTag of e.tags ?? []) {
      const tag = rawTag.trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      const prev = tagCounts.get(key);
      tagCounts.set(key, { tag: prev?.tag ?? tag, count: (prev?.count ?? 0) + 1 });
    }
    const grp = e.group?.trim() ?? "";
    if (grp) {
      const key = grp.toLowerCase();
      const prev = groupCounts.get(key);
      groupCounts.set(key, { group: prev?.group ?? grp, count: (prev?.count ?? 0) + 1 });
    }
  }

  for (const [key, { name }] of [...orgCounts.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 6)) {
    if (taken.has(`organizer:${key}`) || takenLabels.has(key)) continue;
    out.push({ id: slugRuleId("org", name), label: name, kind: "organizer", value: name, on: true });
  }

  for (const [key, { tag }] of [...tagCounts.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 4)) {
    if (taken.has(`tag:${key}`) || takenLabels.has(key)) continue;
    out.push({ id: slugRuleId("tag", tag), label: tag, kind: "tag", value: tag, on: true });
  }

  for (const [key, { group }] of [...groupCounts.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 3)) {
    if (taken.has(`group:${key}`) || takenLabels.has(key)) continue;
    out.push({ id: slugRuleId("grp", group), label: group, kind: "group", value: group, on: true });
  }

  return out.slice(0, 10);
}
