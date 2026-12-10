import { domain } from "@pol/locale/words";
import { TopBar } from "../parts.tsx";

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
              "Libraries are stored on this device in plain text, and searching them happens on this device too, so your search words never reveal anything about you.",
            )}
          </li>
          <li>
            {t(
              "The library service keeps no record of downloads. But the network provider (such as Cloudflare) can see your IP address and which library you download while it is in transit.",
            )}
          </li>
          <li>{t("Public disease libraries are downloaded whole, so a download does not show which diseases you chose.")}</li>
          <li>
            {t(
              "When the Health Assistant answers, it sends the relevant passages, your question and the health data it needs, encrypted, to an AI model in a verified confidential computing environment. Neither PhysiMind nor the cloud provider can see them.",
            )}
          </li>
          <li>{t("Note: no library replaces a doctor's diagnosis or treatment advice.")}</li>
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
