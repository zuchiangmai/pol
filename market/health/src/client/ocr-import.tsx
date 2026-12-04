import { domain } from "@pol/locale/words";
import { failLabel } from "./ai-trust.tsx";
import type { AiFailCode } from "./lib/ai/protocol.ts";
import type { Failure } from "./ocr-flow.ts";

const t = domain("health");

const SAID: ReadonlySet<AiFailCode> = new Set(["auth", "quota", "rate", "shared", "network"]);

export const failText = (code: Failure, ai?: AiFailCode): string => {
  if (code === "ai_failed" && ai && SAID.has(ai))
    return t("AI reading didn't finish; the report was not saved: {why}", { why: failLabel(ai) });
  switch (code) {
    case "cancelled":
      return "";
    case "dup":
      return t("This lab report has already been imported.");
    case "too_big":
      return t("This file is too large. Files can be up to 40 MB.");
    case "unsupported":
      return t("Only images and PDFs are supported.");
    case "unreadable":
      return t("This file can’t be read.");
    case "password":
      return t("This PDF has a password. Remove the password and choose the file again.");
    case "load":
      return t("The file reader couldn’t load. Refresh the page and try again.");
    case "empty":
      return t("No test items found. Retake the photo with the page flat and in focus.");
    case "unconfigured":
      return t("Reading reports needs private AI set up first");
    case "save":
      return t("Couldn’t save. Try again, and reload the page if it keeps failing.");
    case "ai_failed":
      return t("AI reading didn't finish; the report was not saved");
    default:
      return t("Couldn’t read the file. Try again.");
  }
};

/** Why the model could not name a saved report's rows, which then wait for the person on the review page. */
export const unnamedText = (ai: AiFailCode): string =>
  t("AI couldn't match the results to indicators; confirm them on the review page: {why}", { why: failLabel(ai) });
