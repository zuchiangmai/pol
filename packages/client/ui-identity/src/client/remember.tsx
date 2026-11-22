// 存到密码管理器: how a button asks the browser to keep the recovery key in
// its password manager, the same on every page that offers it (owner
// 2026-11-21: 「chrome、safari都解决」). Before, the button sent a form that
// went nowhere (its submit was cancelled) and Chrome and Safari both stayed
// silent; only 设置's page asked Chrome.
//
// - Chrome, Edge and the others with the Credential Management API: the page
//   asks it outright (navigator.credentials.store), and the browser shows its
//   「保存密码？」.
// - Safari and Firefox have no such question: they offer to save a password
//   when a form holding one is really sent. The form is sent, by the person's
//   own press, to about:blank in a hidden frame of its own: the page stays,
//   and nothing leaves the device (no request is made for about:blank).
//
// Nothing on the page can tell whether the person then pressed 保存, so
// nothing says it was saved; filling it back is what shows it (person.ts
// confirm). The username is the person's handle and their DID (username,
// below), which the fields that fill the key back carry too.

import type { FormEvent, ReactNode } from "react";
import type { Person } from "../model.ts";

/**
 * The username the key is filed under in the password manager: the person's handle in this city (or their name),
 * then their DID — 「logan.zuchiangmai.com · did:zu:…」. Read at a glance; and the DID in it still finds them after a
 * new name (recover.ts accountOf), as V0.2 filed 「名字 · 账号」 (lib/pm.js entryUser). The DID alone when they have
 * neither yet.
 */
export function username(person: Pick<Person, "did" | "name" | "handle">): string {
  const shown = person.handle ?? person.name;
  return shown ? `${shown} · ${person.did}` : person.did;
}

/**
 * The person as this site names them, to read: their handle (logan.zuchiangmai.com), else their name's address on
 * this site (zuchiangmai.com/@logan), else the DID.
 */
export function readable(person: Pick<Person, "did" | "name" | "handle">, site: string): string {
  if (person.handle) return person.handle;
  return person.name ? `${site}/@${person.name}` : person.did;
}

type Store = { store(credential: unknown): Promise<unknown> };
type Ctor = new (data: { id: string; password: string; name?: string }) => unknown;

/** The browser's own question, where it has one (Chrome, Edge): undefined elsewhere (Safari, Firefox). */
function asker(): ((account: string, key: string, name: string | null) => void) | undefined {
  const Credential = (globalThis as { PasswordCredential?: Ctor }).PasswordCredential;
  const credentials = (globalThis.navigator as { credentials?: Store } | undefined)?.credentials;
  if (!Credential || !credentials) return undefined;
  return (account, key, name) => {
    const data = name ? { id: account, password: key, name } : { id: account, password: key };
    void credentials.store(new Credential(data)).catch(() => undefined);
  };
}

/** Asks the browser to keep the key where it has a way to be asked; false where only sending a form tells it. */
export function remember(account: string, key: string, name: string | null): boolean {
  const ask = asker();
  ask?.(account, key, name);
  return ask !== undefined;
}

/**
 * Said once the browser was asked, on the same screen: the page stays where it is and takes no focus, as Chrome folds
 * its 「保存密码？」 bubble away into the address bar as soon as the page moves on or a field takes focus (the person
 * then saw it only when they typed the key back, owner 2026-11-21). Chrome says nothing to the page either way
 * (CredentialManagerImpl::Store answers at once, and does nothing in a private window: IsSavingAndFillingEnabled is
 * false off the record), so the way out is said too.
 */
export const SAVE_ASKED = "请在浏览器弹出的「保存密码」里点「保存」。没有弹出？无痕窗口不能保存密码，请复制后手动存进密码管理器。";

/** Long enough for the frame to take the form in before the step after it draws. */
const SENT_MS = 300;

export interface KeyFormProps {
  readonly account: string;
  /** The recovery key the form carries. */
  readonly password: string;
  readonly name?: string | null;
  readonly className?: string;
  /** After the browser was asked: say so (SAVE_ASKED), and do not move on or take focus, which would hide its question. */
  readonly onSent?: () => void;
  readonly children: ReactNode;
}

/**
 * A form whose submit button asks the browser to keep `password` under `account`: its children hold that button.
 * The two fields a password manager reads from are out of sight, but neither display:none nor read-only, which some
 * managers skip; they are filled in, never typed, so they take no focus.
 */
export function KeyForm({ account, password, name = null, className, onSent, children }: KeyFormProps): ReactNode {
  const frame = `pol-key-${account.replace(/[^A-Za-z0-9]/g, "")}`;
  const sent = (event: FormEvent<HTMLFormElement>): void => {
    // Chrome and Edge were asked outright; the form need not go.
    if (remember(account, password, name)) {
      event.preventDefault();
      onSent?.();
      return;
    }
    // Safari, Firefox: the form goes to the hidden frame, and the browser offers to save what it carried.
    if (onSent) setTimeout(onSent, SENT_MS);
  };
  return (
    <form className={className} method="post" action="about:blank" target={frame} autoComplete="on" onSubmit={sent}>
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={account}
        onChange={() => undefined}
        tabIndex={-1}
        className="visually-hidden"
        aria-hidden="true"
      />
      <input
        type="password"
        name="password"
        autoComplete="new-password"
        value={password}
        onChange={() => undefined}
        tabIndex={-1}
        className="visually-hidden"
        aria-hidden="true"
      />
      {children}
      <iframe name={frame} title={frame} hidden tabIndex={-1} />
    </form>
  );
}
