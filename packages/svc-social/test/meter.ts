import type { Meter, Quota } from "@pol/svc-kit";

export function dayMeter(quota: Quota, perDay: number, cityPerDay: number): Meter {
  const id = `d${perDay}-${cityPerDay}`;
  return (
    quota.get(`social.${id}`) ??
    quota.register({ service: "social", id, label: "Posts", unit: "posts", window: "day", perPerson: perDay, perCity: cityPerDay }).meter
  );
}
