// Pure rule evaluation for 广场's topic, organizer, group, tag, and resident-event priority rules.

import type { PlazaEvent, PlazaRule } from "./model.ts";

export function matchesRule(e: PlazaEvent, rule: PlazaRule): boolean {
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

export function ruleMatchOf(e: PlazaEvent, rules: readonly PlazaRule[]): { readonly rank: number; readonly ruleId: string } {
  const active = rules.filter((r) => r.on);
  for (let i = 0; i < active.length; i++) {
    const rule = active[i];
    if (rule && matchesRule(e, rule)) return { rank: i, ruleId: rule.id };
  }
  return { rank: Number.POSITIVE_INFINITY, ruleId: "" };
}
