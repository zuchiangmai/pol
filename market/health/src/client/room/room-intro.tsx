import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { BedDouble, History, ScanLine } from "lucide-react";
import type { ReactNode } from "react";
import { metricName } from "../names.ts";
import { RowButton, TopBar } from "../parts.tsx";
import { AIR_CODES } from "./room-chart.tsx";
import { ICONS } from "./room-parts.tsx";

const t = domain("health");

export const senses = (): [ReactNode, string][] => [
  [ICONS["x:room_temperature"], t("Temperature")],
  [ICONS["x:room_humidity"], t("Humidity")],
  [ICONS["x:room_co2"], "CO₂"],
  [ICONS["x:room_pm25"], "PM2.5"],
  [<BedDouble key="bed" />, t("Sleep")],
];

export function RoomIntro({
  back,
  scan,
  history,
}: {
  back: () => void;
  scan?: (() => void) | undefined;
  history?: (() => void) | undefined;
}) {
  return (
    <div className="h-page h-self h-room-page">
      <TopBar title={t("Sleep Room")} back="page" onBack={back} />
      <div className="h-room-in">
        <section className="h-room-hero">
          <span className="h-room-mark" aria-hidden="true">
            <BedDouble />
          </span>
          <h2>{t("Sleep Room")}</h2>
          <p>
            {t(
              "A Sleep Room records data such as air temperature and humidity all night. Check in and PhysiMind keeps that data, so you can see how the room shapes your sleep.",
            )}
          </p>
        </section>
        <section className="h-room-what" aria-labelledby="h-room-what-h">
          <h3 id="h-room-what-h">{t("Data a Sleep Room records")}</h3>
          <ul>
            {AIR_CODES.map((code) => (
              <li key={code}>
                <span className="h-air-i" aria-hidden="true">
                  {ICONS[code]}
                </span>
                <span>{metricName(code, code)}</span>
              </li>
            ))}
            <li>
              <span className="h-air-i" aria-hidden="true">
                <BedDouble />
              </span>
              <span>
                Eight Sleep
                <small>{t("Heart rate, HRV, breathing and sleep, once it’s turned on")}</small>
              </span>
            </li>
          </ul>
        </section>
        <section className="h-room-what h-room-how" aria-labelledby="h-room-how-h">
          <h3 id="h-room-how-h">{t("How to check in")}</h3>
          <ol className="h-steps">
            <li>{t("In the Sleep Room, scan the QR code in the room with PhysiMind.")}</li>
            <li>{t("Tap Check In.")}</li>
            <li>{t("Data from your stay shows up on the Dashboard, and the Health Assistant can analyse it.")}</li>
          </ol>
        </section>
        {scan ? (
          <div className="h-room-go">
            <Button onClick={scan}>
              <ScanLine aria-hidden="true" />
              {t("Scan the room’s code")}
            </Button>
          </div>
        ) : null}
        {history ? (
          <ul className="h-rows">
            <li>
              <RowButton icon={<History />} label={t("Stay History")} onClick={history} />
            </li>
          </ul>
        ) : null}
      </div>
    </div>
  );
}
