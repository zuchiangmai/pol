import { domain } from "@pol/locale/words";
import { LAB_TERMS } from "./lib/health/metrics/lab-terms.data.ts";

const t = domain("health");

const NAMES: Record<string, () => string> = {
  "x:cvd_smoking": () => t("Smoking"),
  "x:cvd_diabetes": () => t("Diabetes"),
  "x:cvd_bp_med": () => t("Blood pressure medicine"),
  "x:cvd_lipid_med": () => t("Cholesterol medicine"),
  "x:cvd_known": () => t("Heart or blood vessel disease"),
  "x:cvd_fh": () => t("Inherited high cholesterol"),
  "x:cvd_ckd": () => t("Kidney disease"),
  "x:cvd_family": () => t("Family history"),
  "x:cvd_pregnant": () => t("Pregnancy"),
  "x:hrv_rmssd": () => t("HRV (RMSSD)"),
  "loinc:40443-4": () => t("Resting heart rate"),
  "loinc:59408-5": () => t("Blood oxygen"),
  "x:skin_temperature": () => t("Skin temperature"),
  "x:room_temperature": () => t("Room temperature"),
  "x:room_humidity": () => t("Room humidity"),
  "x:room_co2": () => t("Room CO₂"),
  "x:room_pm25": () => t("Room PM2.5"),
  "x:bed_temperature": () => t("Bed temperature"),
  "x:bed_occupied": () => t("Bed presence"),
  "x:bed_sleep_stage": () => t("Sleep stage"),
  "x:bed_target_temperature": () => t("Eight Sleep target temperature"),
  "x:bed_level_temperature": () => t("Heating or cooling setting"),
  "x:bed_level": () => t("Heating or cooling power"),
  "x:bed_mode": () => t("Eight Sleep mode"),
  "x:bed_sleep_fitness_score": () => t("Sleep fitness score"),
  "x:bed_sleep_quality_score": () => t("Sleep quality score"),
  "x:bed_sleep_routine_score": () => t("Sleep routine score"),
  "x:bed_time_slept": () => t("Time slept"),
  "x:recovery_score": () => t("Recovery"),
  "x:strain": () => t("Day strain"),
  "x:daily_calories_total": () => t("Calories burned"),
  "x:daily_heart_rate_avg": () => t("Daily average heart rate"),
  "x:daily_heart_rate_max": () => t("Daily max heart rate"),
  "x:daily_sleep_avg_hrv": () => t("Average HRV in sleep"),
  "x:daily_sleep_respiratory_rate": () => t("Respiratory rate in sleep"),
  "loinc:103213-5": () => t("Time in bed"),
  "x:daily_awake_time": () => t("Awake time"),
  "x:daily_light_sleep": () => t("Light sleep"),
  "x:daily_deep_sleep": () => t("Deep sleep"),
  "x:daily_rem_sleep": () => t("REM sleep"),
  "x:daily_sleep_cycle_times": () => t("Sleep cycles"),
  "loinc:103211-9": () => t("Awakenings"),
  "x:sleep_efficiency": () => t("Sleep efficiency"),
  "x:sleep_performance": () => t("Sleep performance"),
  "x:sleep_consistency": () => t("Sleep consistency"),
  "x:sleep_nap": () => t("Nap"),
  "x:workout_strain": () => t("Workout strain"),
  "x:heart_rate_max": () => t("Workout max heart rate"),
  "loinc:55412-1": () => t("Exercise distance"),
  "x:max_heart_rate_profile": () => t("Max heart rate (profile)"),
  "loinc:112429-6": () => t("HRV (SDNN)"),
  "x:walking_heart_rate": () => t("Walking heart rate average"),
  "x:recovery_time": () => t("Heart rate recovery (1 min)"),
  "loinc:9279-1": () => t("Respiratory rate"),
  "x:vo2_max": () => t("VO2 max"),
  "x:walking_speed": () => t("Walking speed"),
  "x:walking_asymmetry_percentage": () => t("Walking asymmetry"),
  "loinc:112434-6": () => t("Double support time"),
  "loinc:112431-2": () => t("Stair ascent speed"),
  "loinc:112430-4": () => t("Stair descent speed"),
  "loinc:64098-7": () => t("Six-minute walk distance"),
  "loinc:41982-0": () => t("Body fat percentage"),
  "loinc:91557-9": () => t("Lean body mass"),
  "x:waist_circumference": () => t("Waist circumference"),
  "x:wrist_temperature": () => t("Sleeping wrist temperature"),
  "loinc:61006-3": () => t("Perfusion index"),
  "loinc:112427-0": () => t("Walking and running distance"),
  "loinc:100304-5": () => t("Flights climbed"),
  "loinc:41981-2": () => t("Active energy"),
  "x:calories_basal": () => t("Resting energy"),
  "x:active_time": () => t("Exercise time"),
  "x:sleep_asleep_rem": () => t("REM sleep segment"),
  "x:sleep_asleep_deep": () => t("Deep sleep segment"),
  "x:sleep_asleep_core": () => t("Core sleep segment"),
  "x:sleep_awake": () => t("Awake segment"),
  "x:sleep_unspecified": () => t("Sleep segment (unstaged)"),
  "loinc:2339-0": () => t("Glucose"),
  "loinc:8867-4": () => t("Heart rate"),
  "loinc:8302-2": () => t("Height"),
  "loinc:29463-7": () => t("Weight"),
  "loinc:39156-5": () => t("BMI"),
  "loinc:8480-6": () => t("Systolic blood pressure"),
  "loinc:8462-4": () => t("Diastolic blood pressure"),
  "loinc:8310-5": () => t("Body temperature"),
  "loinc:55423-8": () => t("Steps"),
  "loinc:26464-8": () => t("White blood cells"),
  "loinc:789-8": () => t("Red blood cells"),
  "loinc:718-7": () => t("Hemoglobin"),
  "loinc:4544-3": () => t("Hematocrit"),
  "loinc:20570-8": () => t("Hematocrit"),
  "loinc:787-2": () => t("MCV"),
  "loinc:785-6": () => t("MCH"),
  "loinc:786-4": () => t("MCHC"),
  "loinc:26515-7": () => t("Platelets"),
  "loinc:770-8": () => t("Neutrophils %"),
  "loinc:736-9": () => t("Lymphocytes %"),
  "loinc:5905-5": () => t("Monocytes %"),
  "loinc:713-8": () => t("Eosinophils %"),
  "loinc:706-2": () => t("Basophils %"),
  "loinc:6742-1": () => t("Red blood cell morphology"),
  "loinc:2345-7": () => t("Glucose"),
  "loinc:1558-6": () => t("Fasting glucose"),
  "loinc:4548-4": () => t("HbA1c"),
  "loinc:2093-3": () => t("Total cholesterol"),
  "loinc:2085-9": () => t("HDL cholesterol"),
  "loinc:18262-6": () => t("LDL cholesterol"),
  "loinc:13457-7": () => t("LDL cholesterol (calculated)"),
  "loinc:9830-1": () => t("Total cholesterol / HDL"),
  "loinc:2571-8": () => t("Triglycerides"),
  "loinc:1742-6": () => t("ALT"),
  "loinc:1920-8": () => t("AST"),
  "loinc:6768-6": () => t("Alkaline phosphatase"),
  "loinc:1751-7": () => t("Albumin"),
  "loinc:2160-0": () => t("Creatinine"),
  "loinc:3094-0": () => t("Urea nitrogen"),
  "loinc:3084-1": () => t("Uric acid"),
  "loinc:62238-1": () => t("eGFR"),
  "loinc:98979-8": () => t("eGFR (2021)"),
  "loinc:2132-9": () => t("Vitamin B12"),
  "loinc:62292-8": () => t("25-hydroxyvitamin D"),
  "loinc:19171-8": () => t("AFP"),
  "loinc:16935-9": () => t("Hepatitis B surface antibody"),
  "loinc:22322-2": () => t("Hepatitis B surface antibody (qualitative)"),
  "loinc:5778-6": () => t("Urine color"),
  "loinc:5767-9": () => t("Urine appearance"),
  "loinc:5811-5": () => t("Urine specific gravity"),
  "loinc:5803-2": () => t("Urine pH"),
  "loinc:20454-5": () => t("Urine protein"),
  "loinc:25428-4": () => t("Urine glucose"),
  "loinc:5794-3": () => t("Urine blood"),
  "loinc:5799-2": () => t("Urine leukocyte esterase"),
  "loinc:5821-4": () => t("Urine white blood cells (microscopy)"),
  "loinc:13945-1": () => t("Urine red blood cells (microscopy)"),
  "loinc:11277-1": () => t("Urine squamous epithelial cells"),
  "loinc:24124-0": () => t("Urine casts"),
  "loinc:49755-2": () => t("Urine crystals"),
  "loinc:25145-4": () => t("Urine bacteria"),
  "loinc:32356-8": () => t("Urine yeast"),
  "loinc:8247-9": () => t("Urine mucus"),
  "x:fd/cmj/jump_height_imp_mom": () => t("Jump height (impulse-momentum)"),
  "x:fd/cmj/jump_height_flight_time": () => t("Jump height (flight time)"),
  "x:fd/cmj/rsi_modified": () => t("Modified reactive strength index (RSI-mod)"),
  "x:fd/cmj/flight_time": () => t("Flight time"),
  "x:fd/cmj/contraction_time": () => t("Contraction time"),
  "x:fd/cmj/eccentric_duration": () => t("Eccentric duration"),
  "x:fd/cmj/concentric_duration": () => t("Concentric duration"),
  "x:fd/cmj/peak_power": () => t("Peak power"),
  "x:fd/cmj/peak_power_bm": () => t("Peak power per kg body mass"),
  "x:fd/cmj/concentric_mean_force_bm": () => t("Concentric mean force per kg body mass"),
  "x:fd/cmj/concentric_impulse": () => t("Concentric impulse"),
  "x:fd/cmj/countermovement_depth": () => t("Countermovement depth"),
  "x:fd/cmj/concentric_peak_velocity": () => t("Concentric peak velocity"),
  "x:fd/cmj/eccentric_braking_rfd": () => t("Eccentric braking rate of force development"),
  "x:fd/cmj/body_mass": () => t("Body weight on VALD ForceDecks"),
  "x:dynamo/session": () => t("Handheld dynamometer test"),
  "x:dynamo/movement": () => t("Tested movement"),
  "x:dynamo/force_max": () => t("Peak force"),
  "x:dynamo/rom_max": () => t("Maximum joint angle"),
  "x:dynamo/bad_s": () => t("Seconds with lost data"),
  "x:dynamo/force_5hz": () => t("Force, 5 times per second"),
  "x:dynamo/rom_5hz": () => t("Joint angle, 5 times per second"),
  "x:bike/session": () => t("Ride"),
  "x:bike/distance": () => t("Ride distance"),
  "x:bike/work": () => t("Ride work"),
  "x:bike/power_avg": () => t("Ride average power"),
  "x:bike/power_max": () => t("Ride max power"),
  "x:bike/cadence_avg": () => t("Ride average cadence"),
  "x:bike/hr_avg": () => t("Ride average heart rate"),
  "x:bike/hr_max": () => t("Ride max heart rate"),
  "x:bike/power_1s": () => t("Ride power, per second"),
  "x:bike/cadence_1s": () => t("Ride cadence, per second"),
  "x:bike/hr_1s": () => t("Ride heart rate, per second"),
  "x:bike/target_1s": () => t("Ride target power, per second"),
};

export function metricName(code: string, name: string): string {
  const f = Object.hasOwn(NAMES, code) ? NAMES[code] : undefined;
  return f ? f() : name;
}

export interface MetricTerm {
  local: string;
  abbr: string | null;
  en: string | null;
  loinc: string | null;
}

const LAB_NAMES: Record<string, () => string> = {
  "Basophil count": () => t("Basophil count"),
  "Eosinophil count": () => t("Eosinophil count"),
  "Lymphocyte count": () => t("Lymphocyte count"),
  "Monocyte count": () => t("Monocyte count"),
  "Neutrophil count": () => t("Neutrophil count"),
  "Mean platelet volume": () => t("Mean platelet volume"),
  "Red cell distribution width": () => t("Red cell distribution width"),
  "Albumin/globulin ratio": () => t("Albumin/globulin ratio"),
  Amylase: () => t("Amylase"),
  "Alpha-fetoprotein": () => t("Alpha-fetoprotein"),
  "Anion gap": () => t("Anion gap"),
  Bicarbonate: () => t("Bicarbonate"),
  "Direct bilirubin": () => t("Direct bilirubin"),
  "Total bilirubin": () => t("Total bilirubin"),
  "C-reactive protein": () => t("C-reactive protein"),
  "25-hydroxyvitamin D3": () => t("25-hydroxyvitamin D3"),
  Calcium: () => t("Calcium"),
  "Carbon dioxide": () => t("Carbon dioxide"),
  "Carcinoembryonic antigen": () => t("Carcinoembryonic antigen"),
  Chloride: () => t("Chloride"),
  "Creatine kinase": () => t("Creatine kinase"),
  Ferritin: () => t("Ferritin"),
  Folate: () => t("Folate"),
  "Gamma-glutamyl transferase": () => t("Gamma-glutamyl transferase"),
  Globulin: () => t("Globulin"),
  Homocysteine: () => t("Homocysteine"),
  Iron: () => t("Iron"),
  Magnesium: () => t("Magnesium"),
  Phosphorus: () => t("Phosphorus"),
  Potassium: () => t("Potassium"),
  "Prostate-specific antigen": () => t("Prostate-specific antigen"),
  Albumin: () => t("Albumin"),
  "Total protein": () => t("Total protein"),
  Sodium: () => t("Sodium"),
  "Thyroid-stimulating hormone": () => t("Thyroid-stimulating hormone"),
  "Free thyroxine": () => t("Free thyroxine"),
  Thyroxine: () => t("Thyroxine"),
  Transferrin: () => t("Transferrin"),
  Lipase: () => t("Lipase"),
  "Free triiodothyronine": () => t("Free triiodothyronine"),
  Triiodothyronine: () => t("Triiodothyronine"),
  Urea: () => t("Urea"),
  "Activated partial thromboplastin time": () => t("Activated partial thromboplastin time"),
  Fibrinogen: () => t("Fibrinogen"),
  Insulin: () => t("Insulin"),
  "Erythrocyte sedimentation rate": () => t("Erythrocyte sedimentation rate"),
  "Prothrombin time": () => t("Prothrombin time"),
  "International normalized ratio": () => t("International normalized ratio"),
  "Cardiac troponin I": () => t("Cardiac troponin I"),
  Triglycerides: () => t("Triglycerides"),
  Creatinine: () => t("Creatinine"),
  Glucose: () => t("Glucose"),
  "Lactate dehydrogenase": () => t("Lactate dehydrogenase"),
  Hemoglobin: () => t("Hemoglobin"),
  "High-sensitivity C-reactive protein": () => t("High-sensitivity C-reactive protein"),
  Hematocrit: () => t("Hematocrit"),
  "N-terminal pro-B-type natriuretic peptide": () => t("N-terminal pro-B-type natriuretic peptide"),
  "Cystatin C": () => t("Cystatin C"),
  "D-dimer": () => t("D-dimer"),
};

const siblingName = (en: string): string | undefined => {
  for (const [code, term] of Object.entries(LAB_TERMS)) if (term[1] === en && Object.hasOwn(NAMES, code)) return NAMES[code]?.();
  return undefined;
};

const englishOf = (name: string): string => {
  const cut = name.indexOf(" [");
  return cut > 0 ? name.slice(0, cut) : name;
};

const same = (a: string, b: string): boolean => a.localeCompare(b, "en", { sensitivity: "base" }) === 0;

export function metricTerm(code: string, name: string): MetricTerm {
  const known = Object.hasOwn(LAB_TERMS, code) ? LAB_TERMS[code] : undefined;
  const loinc = code.startsWith("loinc:") ? code.slice(6) : null;
  const en = known ? known[1] : loinc ? englishOf(name) : null;
  const abbr = known ? known[0] : null;
  const local =
    known && !Object.hasOwn(NAMES, code) ? (siblingName(known[1]) ?? LAB_NAMES[known[1]]?.() ?? known[1]) : metricName(code, name);
  return { local: withoutAbbr(local, abbr, en), abbr, en, loinc };
}

const SEP = /\s*[，,、;；]\s*|\s+/u;

export function withoutAbbr(local: string, abbr: string | null, en: string | null = null): string {
  if (!abbr) return local;
  let left = local.trim();
  for (const [open, close] of [
    ["(", ")"],
    ["（", "）"],
  ] as const) {
    const tail = `${open}${abbr}${close}`;
    if (left.toLowerCase().endsWith(tail.toLowerCase())) left = left.slice(0, -tail.length).trim();
  }
  left = left
    .replace(/(\s*)([（(])([^()（）]*)([)）])/gu, (all, space: string, open: string, inner: string, close: string) => {
      const parts = inner.split(SEP).filter(Boolean);
      const kept = parts.filter((x) => !same(x, abbr));
      if (kept.length === parts.length) return all;
      return kept.length ? `${space}${open}${kept.join(open === "(" ? ", " : "，")}${close}` : "";
    })
    .trim();
  if (!abbr.includes("/"))
    left = left
      .split("/")
      .filter((x, _, all) => all.length === 1 || !same(x.trim(), abbr))
      .join("/")
      .trim();
  return !left || same(left, abbr) ? (en ?? abbr) : left;
}

export function termTag(m: MetricTerm): string | null {
  return m.abbr;
}

export function standardName(m: MetricTerm): string | null {
  const parts = [m.abbr, m.en].filter((p, i, all): p is string => !!p && !same(p, m.local) && !(i && all[0] && same(p, all[0])));
  return parts.length ? parts.join(" · ") : null;
}

export function termLine(m: MetricTerm): string {
  const parts: string[] = [];
  for (const p of [m.local, m.abbr, m.en]) if (p && !parts.some((q) => same(q, p))) parts.push(p);
  return parts.join(" · ");
}

export function codesNamed(q: string): string[] {
  const k = q.trim().toLowerCase();
  if (!k) return [];
  return Object.keys(NAMES).filter((code) => (NAMES[code] as () => string)().toLowerCase().includes(k));
}

const RESULTS: Record<string, () => string> = {
  positive: () => t("Positive"),
  pos: () => t("Positive"),
  negative: () => t("Negative"),
  neg: () => t("Negative"),
  "weakly positive": () => t("Weakly positive"),
  reactive: () => t("Positive"),
  "non-reactive": () => t("Negative"),
  nonreactive: () => t("Negative"),
  normal: () => t("Normal"),
  abnormal: () => t("Abnormal"),
  trace: () => t("Trace"),
  detected: () => t("Detected"),
  "not detected": () => t("Not detected"),
  absent: () => t("None seen"),
  present: () => t("Present"),
  none: () => t("None seen"),
  nil: () => t("None seen"),
  few: () => t("Few"),
  rare: () => t("Occasional"),
  occasional: () => t("Occasional"),
  moderate: () => t("Moderate"),
  many: () => t("Many"),
  numerous: () => t("Many"),
  clear: () => t("Clear"),
  hazy: () => t("Slightly cloudy"),
  cloudy: () => t("Cloudy"),
  turbid: () => t("Cloudy"),
  "slightly turbid": () => t("Slightly cloudy"),
  yellow: () => t("Yellow"),
  "pale yellow": () => t("Pale yellow"),
  "light yellow": () => t("Pale yellow"),
  "dark yellow": () => t("Dark yellow"),
  straw: () => t("Pale yellow"),
  amber: () => t("Amber"),
  colorless: () => t("Colorless"),
  colourless: () => t("Colorless"),
  orange: () => t("Orange"),
  red: () => t("Red"),
  brown: () => t("Brown"),
};

export function resultText(text: string): string {
  const k = text.trim().toLowerCase().replace(/\s+/g, " ");
  const f = Object.hasOwn(RESULTS, k) ? RESULTS[k] : undefined;
  return f ? f() : text;
}

export function lineCode(code: string): string | null {
  return code.startsWith("loinc:") ? null : code;
}

export function sourceName(connector: string): string {
  switch (connector) {
    case "manual":
      return t("Manual");
    case "ocr":
      return t("Lab report photo");
    case "apple_health":
      return t("Apple Health");
    case "whoop":
      return "WHOOP";
    case "oura":
      return "Oura";
    case "withings":
      return "Withings";
    case "polar":
      return "Polar";
    case "wahoo":
      return "Wahoo";
    case "healthyliving":
      return "Healthy Living";
    case "lab":
      return t("Testing room");
    case "staff":
      return t("Manual entry");
    case "room":
      return t("Sleep Room");
    case "survey":
      return t("Self-reported");
    default:
      return t("Other source");
  }
}
