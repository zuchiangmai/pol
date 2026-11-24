// @vitest-environment happy-dom
//
// The identity pages in the person's language: for a person who reads
// English, the card that asks for the recovery key, 用恢复密钥登录, the
// question before an identity is handed over and 「我」's sheet come out in
// English, each sentence in the domain it is translated in (the row's own
// pol-identity, V0.2's kernel and the rest through `words`), with not one Han
// character left.

import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { bootL10n } from "../../../locale/src/locale/l10n/load.js";
import type { Person } from "../src/model.ts";
import { recoverModel } from "../src/recover.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const { SaveCard } = await import("../src/client/save-card.tsx");
const { VerifyCard } = await import("../src/client/verify.tsx");
const { RecoverPage } = await import("../src/client/recover.tsx");
const { GivePage } = await import("../src/client/give.tsx");
const { MeSheet } = await import("../src/client/me.tsx");

beforeAll(async () => {
  await bootL10n();
  await applyLanguages(["en"]);
});
afterEach(() => document.body.replaceChildren());

const t = domain("pol-identity");
const words = {
  kernel: domain("kernel"),
  identity: domain("identity"),
  hall: domain("hall"),
  kiln: domain("kiln"),
  health: domain("health"),
  "pol-shell": domain("pol-shell"),
};
const person: Person = {
  did: "did:zu:bc57kuynij5us2z5llvflxqm",
  name: "lin",
  publicKey: "z6Mk",
  recovery: "unsaved",
  due: false,
  handle: null,
  snooze: true,
  checked: null,
};
const at = { app: null, rest: "", missing: null, path: "/", search: "", hash: "", from: undefined, move: 1, moved: true, y: 0 };
const chrome = { back: () => {}, words, need: () => {}, useRegistration: hookOf({ state: "registered" as const }) };

async function draw(node: ReactNode): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  const text = `${box.textContent ?? ""} ${document.querySelector(".ui-sheet")?.textContent ?? ""} ${[...box.querySelectorAll("input")].map((i) => i.placeholder).join(" ")}`;
  act(() => root.unmount());
  return text;
}

test("a person who reads English gets the identity pages in English", async () => {
  const card = await draw(
    <SaveCard
      {...standardKit({ usePanelInfo: hookOf({ ...at, activePanelId: "shell.home" }) })}
      usePerson={hookOf(person)}
      save={() => {}}
      words={words}
      t={t}
    />,
  );
  expect(card).toContain("Save your recovery key");
  expect(card).not.toMatch(/\p{Script=Han}/u);
  // Saved and kept here, and due: 验证你的恢复密钥, then its sheet.
  const verifying = await draw(
    <VerifyCard
      {...standardKit({ usePanelInfo: hookOf({ ...at, activePanelId: "shell.home" }) })}
      usePerson={hookOf({ ...person, recovery: "kept" as const, due: true })}
      recoveryKey={() => "p256:key"}
      confirm={async () => "no-match"}
      later={async () => {}}
      copy={async () => true}
      paste={async () => undefined}
      sheet={{
        site: "city.test",
        make: async () => new Blob([]),
        fileName: () => "x.png",
        canShare: () => false,
        share: async () => {},
        read: async () => undefined,
      }}
      site="city.test"
      words={words}
      t={t}
    />,
  );
  expect(verifying).toContain("Verify your recovery key");
  expect(verifying).toContain("Not now");
  expect(verifying).not.toMatch(/\p{Script=Han}/u);

  const model = recoverModel({ log: async () => [], submit: async () => {}, resolveName: async () => undefined, keep: async () => {} });
  const recover = await draw(
    <RecoverPage
      {...standardKit()}
      {...chrome}
      sub=""
      check={model.check}
      find={model.find}
      recover={async () => {}}
      readSheet={async () => undefined}
      t={t}
    />,
  );
  expect(recover).toContain("Bring back your recovery key");
  expect(recover).toContain("Password manager");
  expect(recover).toContain("Recovery key");
  expect(recover).toContain("Handle or identity number");

  const give = await draw(
    <GivePage
      {...standardKit()}
      {...chrome}
      sub=""
      useGiving={hookOf({ step: "confirm" as const, name: "lin", city: "Zuzalu", site: "city.test", sending: false })}
      useSaid={hookOf("")}
      useReady={hookOf(true)}
      take={() => true}
      allow={async () => {}}
      cancel={() => {}}
      lens={() => () => {}}
      appName={() => undefined}
      t={t}
    />,
  );
  const me = await draw(
    <MeSheet
      {...standardKit()}
      usePerson={hookOf(person)}
      useAccounts={hookOf([
        { did: person.did, name: person.name, handle: person.handle, recovery: person.recovery, current: true },
        { did: "did:zu:otherotherotherotherot", name: "kai", handle: null, recovery: "kept", current: false },
      ])}
      useOpen={hookOf(true)}
      useRegistration={hookOf({ state: "unregistered" as const })}
      switchAccount={async () => true}
      signOut={async () => undefined}
      close={() => {}}
      words={words}
      t={t}
    />,
  );

  for (const text of [card, recover, give, me]) expect(text.replace(/did:zu:\w+/g, "")).not.toMatch(/\p{Script=Han}/u);
  expect(document.documentElement.lang).toBe("en");
});
