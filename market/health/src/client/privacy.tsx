import { domain } from "@pol/locale/words";
import { aiPrivacy } from "./ai/ai-settings.tsx";
import { TopBar } from "./parts.tsx";

const t = domain("health");

export function Privacy({ back, canteen = false }: { back: () => void; canteen?: boolean }) {
  const sections: [string, string[]][] = [
    [
      t("Data Storage"),
      [
        t(
          "The health data you record and import is stored encrypted in this browser, on this device only. It isn’t uploaded to the cloud.",
        ),
        t(
          "Your data is lost if you clear browser data or switch devices or browsers. Export a backup regularly in Backup and Switching Devices.",
        ),
        t(
          "The computer and phone apps (macOS, Windows, Linux, Android, iOS) keep your data encrypted in a single file on the device, with nothing uploaded to the cloud. Its key is kept in the system’s keychain (or, on a computer, a passphrase you set) and stays on the device.",
        ),
        t(
          "On phones, your data is kept out of iCloud and Google backups and isn’t moved when you transfer to a new phone. Backups are files you export yourself, encrypted with a passphrase you set.",
        ),
      ],
    ],
    [
      t("Privacy Protection"),
      [
        t("PhysiMind takes your privacy seriously."),
        t(
          "Reading lab reports needs the Health Assistant set up first: reports are sent encrypted to verified Phala trusted hardware for reading, and PhysiMind's servers can't see them.",
        ),
        t("When you scan a code, the camera is used only to read it. No picture is kept."),
      ],
    ],
    [t("About data privacy"), aiPrivacy()],
    [
      t("Apple Health and Health Connect"),
      [
        t("On the phone apps only, and only if you turn it on."),
        t(
          "Data is read only after you connect it on one of your devices. What’s read is kept with your other data, encrypted the same way.",
        ),
        t(
          "Body composition measured in the testing room is written back: weight, height, BMI, body fat percentage, lean body mass and waist circumference (Health Connect has no BMI or waist circumference).",
        ),
        t(
          "After you disconnect, no more data is read or written. Data already read in or written out stays. To revoke access, go to the system’s Settings.",
        ),
        t("This data is never used for advertising or sold, and is shared only as described on this page."),
      ],
    ],
    [
      t("External Assistants (MCP)"),
      [
        t(
          "The computer apps offer an MCP service: AI assistants can read health data only within what you allow, and every read is recorded.",
        ),
        t(
          "Data from Apple Health or Health Connect, and results worked out from it, stay hidden from AI assistants unless you choose to include them when you grant access.",
        ),
      ],
    ],
    [
      t("Between Devices"),
      [
        t("To connect a new device, you hand your account over to it by scanning a code."),
        t(
          "Devices on the same local network sync directly and encrypted. The server only passes along encrypted connection signals it can’t open.",
        ),
      ],
    ],
    [
      t("What Passes Through the Server"),
      [
        t(
          "The first time your identity code is shown, the server registers your account’s receiving public key, the key your test results are encrypted with.",
        ),
        t(
          "Testing room results are sent encrypted, and only your device can open them. Some PDF files aren’t encrypted, but random file names keep others from getting them. The testing room records the devices you used and the dates, for staff to see.",
        ),
        t(
          "When you test on VALD ForceDecks, VALD’s cloud receives your birth month (as the 1st of that month), your sex and a random number, but not your name. During the test, the screen shows a name made of the time the profile was created and 4 random characters, like 20261124200002 K7Q2.",
        ),
        t(
          "When you test on the SECA mBCA, seca’s cloud receives your birth month, your sex, your ethnicity and the measurement, including your waist if you enter it on the device, but not your name.",
        ),
        t(
          "After you connect WHOOP, Oura, Withings or Polar, synced data passes through the server and isn’t kept. Wahoo data comes straight to this device. On a phone, after you sign in, a page on this site takes you back to the app.",
        ),
        ...(canteen
          ? [
              t(
                "After you connect Healthy Living, your meals come straight from it to this device. A summary goes to Health Assistant only when you ask it to analyze your meals.",
              ),
            ]
          : []),
        t(
          "The Android app asks GitHub for the latest version when you tap Check for Updates, and the app download page asks for it when it opens. Neither sends anything about you.",
        ),
        t(
          "During a bike or DynaMo test, the live values on screen pass through the server without end-to-end encryption. They don’t include your name.",
        ),
        t("Apart from the anonymous usage count below, nothing else is sent."),
      ],
    ],
    [
      t("Anonymous Usage Count"),
      [
        t(
          "So we know how many people use PhysiMind, each device sends one count on each day it’s used. It’s on unless you turn it off in More → Privacy and Statistics, or your browser sends Global Privacy Control.",
        ),
        t(
          "The count holds only the date, whether it’s this device’s first count or first this month, how long since its first count (in bands such as 1 to 7 days), a coarse platform (iPhone, Android or computer; app or browser) and the PhysiMind version.",
        ),
        t(
          "It holds no health data, no account, no device ID and nothing that identifies you. The server doesn’t record your IP address for it and keeps only daily totals, so a count can’t be traced back to you or deleted afterwards.",
        ),
        t(
          "This device keeps the dates it counted for up to 31 days, and days it couldn’t send yet for up to 30 days, only to avoid counting a day twice. Clearing data deletes them. You can see the last count sent in More → Privacy and Statistics.",
        ),
      ],
    ],
  ];
  return (
    <div className="h-page h-priv">
      <TopBar title={t("Privacy")} back="page" onBack={back} />
      {sections.map(([title, lines]) => (
        <section key={title} aria-label={title}>
          <h2 className="h-sect">{title}</h2>
          <ul className="h-rows">
            {lines.map((line) => (
              <li key={line}>
                <p>{line}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
