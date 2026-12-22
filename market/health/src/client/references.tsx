import { domain } from "@pol/locale/words";
import { TopBar } from "./parts.tsx";

const t = domain("health");

export function References({ back }: { back: () => void }) {
  const sections: [string, string, Array<[string, string]>][] = [
    [
      t("Sleep"),
      t("Sleep duration, regularity, social jetlag and night heart rate measures on the sleep page are based on these studies."),
      [
        [
          t("Recommended sleep duration by age"),
          "Hirshkowitz M, et al. National Sleep Foundation’s sleep time duration recommendations: methodology and results summary. Sleep Health. 2015;1(1):40–43.",
        ],
        [
          t("Sleep regularity index"),
          "Phillips AJK, et al. Irregular sleep/wake patterns are associated with poorer academic performance and delayed circadian and sleep/wake timing. Sci Rep. 2017;7:3216.",
        ],
        [
          t("Measuring sleep regularity"),
          "Fischer D, Klerman EB, Phillips AJK. Measuring sleep regularity: theoretical properties and practical usage of existing metrics. Sleep. 2021;44(10):zsab103.",
        ],
        [t("Social jetlag"), "Roenneberg T, et al. Chronotype and social jetlag: a (self-) critical review. Biology. 2019;8(3):54."],
        [
          t("Heart rate variability (RMSSD, SDNN)"),
          "Shaffer F, Ginsberg JP. An overview of heart rate variability metrics and norms. Front Public Health. 2017;5:258.",
        ],
      ],
    ],
    [
      t("Sleep Room"),
      t("The night report in the Sleep Room takes its comfortable ranges and notes from these studies and guidelines."),
      [
        [
          t("Bedroom air, temperature and sleep efficiency"),
          "Basner M, et al. Associations of bedroom PM2.5, CO2, temperature, humidity, and noise with sleep: an observational actigraphy study. Sleep Health. 2023;9(3):253–263.",
        ],
        [
          t("CO₂ and sleep"),
          "Kang M, et al. Ventilation causing an average CO2 concentration of 1,000 ppm has negative impacts on sleep: a field-lab study on healthy youth. Build Environ. 2024;249:111118.",
        ],
        [
          t("Night temperature and sleep"),
          "Baniassadi A, et al. Nighttime ambient temperature and sleep in community-dwelling older adults. Sci Total Environ. 2023;899:165623.",
        ],
        [
          t("Fine dust guideline"),
          "World Health Organization. WHO global air quality guidelines: particulate matter (PM2.5 and PM10), ozone, nitrogen dioxide, sulfur dioxide and carbon monoxide. 2021.",
        ],
      ],
    ],
    [
      t("VO2 max estimate"),
      t("The estimate from the power bike turns steady power into oxygen use, then uses heart rate to work out the maximum."),
      [
        [
          t("Oxygen use at a given power"),
          "American College of Sports Medicine. ACSM’s guidelines for exercise testing and prescription: leg cycling equation.",
        ],
        [
          t("Maximum heart rate by age"),
          "Tanaka H, Monahan KD, Seals DR. Age-predicted maximal heart rate revisited. J Am Coll Cardiol. 2001;37(1):153–156.",
        ],
        [
          t("Heart rate and oxygen use"),
          "Swain DP, Leutholtz BC. Heart rate reserve is equivalent to %VO2 reserve, not to %VO2max. Med Sci Sports Exerc. 1997;29(3):410–414.",
        ],
        [
          t("Estimating from one steady stage"),
          "Swain DP, et al. Validation of a new method for estimating VO2max based on VO2 reserve. Med Sci Sports Exerc. 2004;36(8):1421–1426.",
        ],
        [
          t("Estimating without a resting heart rate"),
          "Swain DP, Abernathy KS, Smith CS, Lee SJ, Bunn SA. Target heart rates for the development of cardiorespiratory fitness. Med Sci Sports Exerc. 1994;26(1):112–116.",
        ],
      ],
    ],
    [
      t("Cardiovascular risk"),
      t("The cardiovascular risk card chooses its model, risk levels and lab lines from these studies and guidelines."),
      [
        [
          t("China-PAR model"),
          "Yang X, et al. Predicting the 10-year risks of atherosclerotic cardiovascular disease in Chinese population: the China-PAR project. Circulation. 2016;134(19):1430–1440.",
        ],
        [
          t("Chinese guideline on cardiovascular risk assessment"),
          "Chinese Society of Cardiology, et al. Guideline on the assessment and management of cardiovascular risk in China. Chin J Prev Med. 2019;53(1):13–35.",
        ],
        [
          t("Chinese lipid guideline"),
          "Joint Committee on the Chinese Guidelines for Lipid Management. Chinese guidelines for lipid management (2023). Chin Circ J. 2023;38(3):237–271.",
        ],
        [
          t("SCORE2 model"),
          "SCORE2 working group and ESC Cardiovascular risk collaboration. SCORE2 risk prediction algorithms. Eur Heart J. 2021;42(25):2439–2454.",
        ],
        [
          t("SCORE2-OP model"),
          "SCORE2-OP working group and ESC Cardiovascular risk collaboration. SCORE2-OP risk prediction algorithms. Eur Heart J. 2021;42(25):2455–2467.",
        ],
        [
          t("ESC prevention guideline and risk regions"),
          "Visseren FLJ, et al. 2021 ESC Guidelines on cardiovascular disease prevention in clinical practice. Eur Heart J. 2021;42(34):3227–3337.",
        ],
        [
          t("PREVENT model"),
          "Khan SS, et al. Development and validation of the American Heart Association’s PREVENT equations. Circulation. 2024;149(6):430–449.",
        ],
        [
          t("eGFR from creatinine"),
          "Inker LA, et al. New creatinine- and cystatin C-based equations to estimate GFR without race. N Engl J Med. 2021;385(19):1737–1749.",
        ],
        [
          t("Lipoprotein(a)"),
          "Kronenberg F, et al. Lipoprotein(a) in atherosclerotic cardiovascular disease and aortic stenosis: a European Atherosclerosis Society consensus statement. Eur Heart J. 2022;43(39):3925–3946.",
        ],
        [
          t("Lipid risk enhancers"),
          "Grundy SM, et al. 2018 AHA/ACC guideline on the management of blood cholesterol. Circulation. 2019;139(25):e1082–e1143.",
        ],
        [
          t("Home blood pressure"),
          "Stergiou GS, et al. 2021 European Society of Hypertension practice guidelines for office and out-of-office blood pressure measurement. J Hypertens. 2021;39(7):1293–1302.",
        ],
        [
          t("HbA1c ranges"),
          "American Diabetes Association Professional Practice Committee. Diagnosis and classification of diabetes: Standards of Care in Diabetes—2026. Diabetes Care. 2026;49(Suppl 1).",
        ],
      ],
    ],
  ];
  return (
    <div className="h-page h-priv">
      <TopBar title={t("References")} back="page" onBack={back} />
      {sections.map(([title, about, refs]) => (
        <section key={title} aria-label={title}>
          <h2 className="h-sect">{title}</h2>
          <p className="h-refs-ab">{about}</p>
          <ul className="h-rows">
            {refs.map(([what, ref]) => (
              <li key={ref}>
                <p>
                  <b>{what}</b>
                  <br />
                  <span className="h-refs-c">{ref}</span>
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
