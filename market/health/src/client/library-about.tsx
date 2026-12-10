import { domain } from "@pol/locale/words";
import { TopBar } from "./parts.tsx";

const t = domain("health");

export function LibraryAbout({ notices, back }: { notices: readonly string[]; back: () => void }) {
  return (
    <div className="h-page h-lib">
      <TopBar title={t("About the Library")} back="page" onBack={back} />
      <section className="h-card h-lib-about">
        <h2 className="h-sect">{t("Privacy")}</h2>
        <ul>
          <li>
            {t(
              "Libraries are stored on this device in plain text, outside your encrypted health data. Which diseases you chose is stored here too. Files you import yourself go into your encrypted backup; library content does not, and is downloaded again after a restore.",
            )}
          </li>
          <li>
            {t(
              "The library catalog is downloaded whole, so finding a library happens on this device and your search words are never sent.",
            )}
          </li>
          <li>
            {t(
              "The library service keeps no record of downloads. The network provider (Cloudflare) can see your IP address and which library you download while it is in transit. When a library updates, PhysiMind downloads the new version automatically, and the provider can see that too.",
            )}
          </li>
          <li>{t("Public disease libraries are downloaded whole, so a download does not show which diseases you chose.")}</li>
          <li>
            {t(
              "When the Health Assistant answers, it sends the relevant passages, your question and the health data it needs, encrypted, to an AI model in a verified confidential computing environment. Neither PhysiMind nor the cloud provider can see them.",
            )}
          </li>
          <li>
            {t(
              "Public libraries show whether they were reviewed and by whom. Expert libraries are the expert's own opinion and are not reviewed; the publisher states the expert's identity and qualifications. No library replaces a doctor's diagnosis or treatment advice.",
            )}
          </li>
        </ul>
      </section>
      {notices.length ? (
        <section className="h-card h-lib-about">
          <h2 className="h-sect">{t("Notices")}</h2>
          {notices.map((n) => (
            <p key={n} className="h-lic-notice">
              {n}
            </p>
          ))}
        </section>
      ) : null}
    </div>
  );
}
