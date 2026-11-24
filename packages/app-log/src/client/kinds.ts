// A kind of record as people say it, as 设置's 数据 says it: V0.2's word for
// its class (@pol/ui/perm), else the title of the app here that signs it in
// the person's language (@pol/ui/words appTitle), else its class. Every
// class pol signs has a word, and one that none names, an app's own class,
// is shown as itself, never as 其他.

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
