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
