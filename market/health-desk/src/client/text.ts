import type { T } from "./face.ts";

/** 协议的错误码和本地码变成一句话；context 是同一个码在不同动作里的不同说法 */
export function failText(t: T, code: string, context = ""): string {
  switch (code) {
    case "network":
      return t("Couldn’t connect. Check your connection and try again.");
    case "server":
      return t("The server returned an unexpected response.");
    case "denied":
      return t("The health desk needs your permission to sign again after its update. Grant it on the health desk’s page in the workshop.");
    case "clock":
      return t("This device’s clock is wrong. Set the correct time.");
    case "auth":
      return t("You don’t have permission.");
    case "unknown":
      return t("Ask the customer to open their identity code in the app first.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "busy":
      if (context === "start") return t("Already in use, or no short codes are left.");
      if (context === "room") return t("This room is already occupied.");
      return t("The device or room is already in use.");
    case "gone":
      if (context === "claim") return t("Already claimed or expired.");
      return t("This has ended or doesn’t exist.");
    case "toobig":
      return t("This result is too large to submit.");
    case "qr":
      return t("This code isn’t valid.");
    case "unconfigured":
      return t("Not set up");
    default:
      return t("Couldn’t process this request.");
  }
}

/** 顾客的称呼：有备注用备注，没有是「顾客 ·· 后四码」 */
export const labelOf = (t: T, notes: Readonly<Record<string, string>>, uid: string): string =>
  notes[uid]?.trim() || t("Customer ·· {tail}", { tail: uid.slice(-4) });
