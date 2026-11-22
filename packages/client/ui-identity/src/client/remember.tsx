// The name the recovery key is filed under in a password manager. The person
// files it themselves (keeping.tsx: 复制密钥, then the site, this username and
// the key as the password): a browser's own 「保存密码？」 is not counted on,
// as it is not there in a private window, nor once it was dismissed a few
// times on the site, nor when the same entry is there already (Chrome's
// IsSavingAndFillingEnabled, ManagePasswordsUIController GetSavingPromptStatus;
// owner 2026-11-22: 「假设保存密钥管理器的不可靠性」).

import type { Person } from "../model.ts";

/**
 * The username the key is filed under: the person's handle in this city (or their name), then their DID —
 * 「logan.zuchiangmai.com · did:zu:…」. Read at a glance; and the DID in it still finds them after a new name
 * (recover.ts accountOf), as V0.2 filed 「名字 · 账号」 (lib/pm.js entryUser). The DID alone when they have neither yet.
 */
export function username(person: Pick<Person, "did" | "name" | "handle">): string {
  const shown = person.handle ?? person.name;
  return shown ? `${shown} · ${person.did}` : person.did;
}
