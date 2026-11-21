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
// confirm). The username is the identity number, the one name of the person
// that never changes, which the fields that fill the key back carry too.

import type { FormEvent, ReactNode } from "react";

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

/** Long enough for the frame to take the form in before the step after it draws. */
const SENT_MS = 300;

export interface KeyFormProps {
  readonly account: string;
  /** The recovery key the form carries. */
  readonly password: string;
  readonly name?: string | null;
  readonly className?: string;
  /** After the browser was asked: the next step. */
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
