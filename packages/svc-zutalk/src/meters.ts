import { type Meter, type MeterSource, type MeterSpec, QUOTA_GRANT_HISTORY_MS, type QuotaGrant } from "@pol/svc-kit";
import type { ActiveGrantPurse, CityOverviewReport, LedgerBook } from "./ledger.ts";
import type { ZutalkMeters, ZutalkServiceConfig } from "./provider.ts";

/** The record type of ZuTalk's own grants: `{ to, cents, until }`, signed by a coordinator. */
export const TALK_GRANT_TYPE = "talk/grant";

interface MeterRegistry {
  meter(spec: MeterSpec): Meter;
}

/**
 * ZuTalk's month of money as a meter whose counts its own ledger keeps: used is a person's resident allowance and
 * grants spent, the city's use and spending are its live captions and transcriptions this month, and its grants are
 * the talk/grant records, in micro-dollars.
 */
export function moneySource(ledger: LedgerBook, grants: (now: number) => readonly ActiveGrantPurse[], monthly: () => number): MeterSource {
  let at = Number.NaN;
  let last: CityOverviewReport | undefined;
  const report = (now: number): CityOverviewReport => {
    if (last === undefined || at !== now) {
      last = ledger.overview({ allActiveGrants: grants(now), residentMonthlyMicros: monthly(), nowMs: now });
      at = now;
    }
    return last;
  };
  const row = (person: string, now: number) => report(now).recipientUsage.find((r) => r.did === person);
  return {
    grantType: TALK_GRANT_TYPE,
    used(person, now) {
      const r = row(person, now);
      return r ? r.monthlyUsedMicros + r.grantUsedMicros : 0;
    },
    cityUsed(now) {
      const r = report(now);
      return r.monthLiveMicros + r.monthAsyncMicros;
    },
    people(now) {
      return report(now)
        .recipientUsage.filter((r) => r.monthlyUsedMicros + r.grantUsedMicros > 0)
        .map((r) => r.did);
    },
    spentMicros(person, now) {
      if (person === undefined) {
        const r = report(now);
        return r.monthLiveMicros + r.monthAsyncMicros;
      }
      const r = row(person, now);
      return r ? r.liveMicros + r.asyncMicros : 0;
    },
    grants(now): QuotaGrant[] {
      return grants(now - QUOTA_GRANT_HISTORY_MS).map((g) => ({
        id: g.id,
        type: TALK_GRANT_TYPE,
        by: g.by,
        key: g.key,
        at: g.at,
        to: g.to,
        service: "zutalk",
        meter: "money",
        amount: g.micros,
        until: g.until,
      }));
    },
  };
}

/** Registers ZuTalk's three meters: its month of money, and its live captions and AI calls a day. */
export function registerZutalkMeters(
  quota: MeterRegistry,
  config: ZutalkServiceConfig,
  ledger: LedgerBook,
  grants: (now: number) => readonly ActiveGrantPurse[],
): ZutalkMeters {
  let money: Meter | undefined;
  const monthly = (): number => money?.perPerson() ?? config.residentMonthlyMicros;
  money = quota.meter({
    service: "zutalk",
    id: "money",
    label: "ZuTalk captions and transcription",
    unit: "usd-micros",
    window: "month",
    perPerson: config.residentMonthlyMicros,
    source: moneySource(ledger, grants, monthly),
  });
  const soniox = quota.meter({
    service: "zutalk",
    id: "live",
    label: "ZuTalk live caption sessions",
    unit: "calls",
    window: "day",
    perPerson: config.sonioxPerDay,
    perCity: config.citySonioxPerDay,
    carry: { book: "zutalk", name: "soniox-day" },
  });
  const ai = quota.meter({
    service: "zutalk",
    id: "ai",
    label: "ZuTalk AI calls",
    unit: "calls",
    window: "day",
    perPerson: config.aiPerDay,
    perCity: config.cityAiPerDay,
    carry: { book: "zutalk", name: "ai-day" },
  });
  return { money, soniox, ai };
}
