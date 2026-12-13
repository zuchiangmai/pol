import type { EscRegion } from "./score2.ts";

const LISTS: Record<EscRegion, string> = {
  low: "BE DK FR IL LU NO ES CH NL GB",
  moderate: "AT CY FI DE GR IS IE IT MT PT SM SI SE",
  high: "AL BA HR CZ EE HU KZ PL SK TR",
  veryHigh: "DZ AM AZ BY BG EG GE KG LV LB LY LT ME MA MD RO RU RS SY MK TN UA UZ",
};

export const ESC_REGION: ReadonlyMap<string, EscRegion> = new Map(
  (Object.entries(LISTS) as [EscRegion, string][]).flatMap(([r, s]) => s.split(" ").map((c) => [c, r] as const)),
);

export const COUNTRIES: readonly string[] = (
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CK CL CM CN CO CR CU CV CY CZ " +
  "DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FO FR GA GB GD GE GH GI GL GM GN GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NC NE NG NI NL NO " +
  "NP NR NZ OM PA PE PF PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO TR " +
  "TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS XK YE ZA ZM ZW"
).split(" ");
