import { kindOf as classWord } from "@pol/locale/perm";
import { appTitle } from "@pol/locale/words";
import type { LogSigner } from "../model.ts";

export function kindOf(type: string, signer: LogSigner | undefined): string {
  const word = classWord(type);
  const prefix = type.split("/")[0] ?? type;
  if (word !== prefix) return word;
  if (signer) return signer.name ? appTitle(signer.name, signer.title) : signer.title;
  return prefix;
}
