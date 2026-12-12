import { type LiveFields, readLive } from "@pol/boot/config";
import { type Meter, type MeterSource, type MeterSpec, QUOTA_GRANT_HISTORY_MS, type QuotaGrant } from "@pol/svc-kit";
import type { ActiveGrantPurse, CityOverviewReport, LedgerBook } from "./ledger.ts";
import type { ZutalkMeters, ZutalkServiceConfig } from "./provider.ts";

export const TALK_GRANT_TYPE = "talk/grant";

interface MeterRegistry {
  meter(spec: MeterSpec): Meter;
}

export function moneySource(ledger: LedgerBook, grants: (now: number) => readonly ActiveGrantPurse[], monthly: () => number): MeterSource {
  let at = Number.NaN;
  let lastMonthly = Number.NaN;
  let revision = -1;
  let last: CityOverviewReport | undefined;
  const report = (now: number): CityOverviewReport => {
    const curMonthly = monthly();
    if (last === undefined || at !== now || lastMonthly !== curMonthly || revision !== ledger.revision()) {
      last = ledger.overview({ allActiveGrants: grants(now), residentMonthlyMicros: curMonthly, nowMs: now });
      at = now;
      lastMonthly = curMonthly;
      revision = ledger.revision();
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
      return r.monthLiveMicros + r.monthAsyncMicros + r.monthAiMicros;
    },
    people(now) {
      return report(now)
        .recipientUsage.filter((r) => r.monthlyUsedMicros + r.grantUsedMicros > 0)
        .map((r) => r.did);
    },
    spentMicros(person, now) {
      if (ledger.shared(now)) return 0;
      if (person === undefined) {
        const r = report(now);
        return r.monthLiveMicros + r.monthAsyncMicros + r.monthAiMicros;
      }
      const r = row(person, now);
      return r ? r.liveMicros + r.asyncMicros + r.aiMicros : 0;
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

export function registerZutalkMeters(
  quota: MeterRegistry,
  config: LiveFields<ZutalkServiceConfig>,
  ledger: LedgerBook,
  grants: (now: number) => readonly ActiveGrantPurse[],
): ZutalkMeters {
  let money: Meter | undefined;
  const monthly = (): number => money?.perPerson() ?? readLive(config.residentMonthlyMicros);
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
    perPerson: 1_000_000,
    editable: false,
    carry: { book: "zutalk", name: "soniox-day" },
  });
  const ai = quota.meter({
    service: "zutalk",
    id: "ai",
    label: "ZuTalk AI calls",
    unit: "calls",
    window: "day",
    perPerson: 1_000_000,
    editable: false,
    carry: { book: "zutalk", name: "ai-day" },
  });
  return { money, soniox, ai };
}
