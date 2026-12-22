import type { T } from "./face.ts";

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
      if (context === "move") return t("Only an admin can move a stay.");
      return t("You don’t have permission.");
    case "unknown":
      return t("Ask the customer to open their identity code in the app first.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "busy":
      if (context === "start") return t("Already in use, or no short codes are left.");
      if (context === "room") return t("This room is already occupied.");
      if (context === "move") return t("Someone has stayed in that room since this stay began. Choose another room.");
      return t("The device or room is already in use.");
    case "gone":
      if (context === "release") return t("This room has changed since the page last updated. Check it again before releasing it.");
      if (context === "claim") return t("Already claimed or expired.");
      if (context === "move") return t("This stay has changed since the page last updated. Check it again before moving it.");
      if (context === "bike") return t("This bike has changed since the page last updated. Check it again.");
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

export const labelOf = (t: T, notes: Readonly<Record<string, string>>, uid: string): string =>
  notes[uid]?.trim() || t("Customer ·· {tail}", { tail: uid.slice(-4) });
