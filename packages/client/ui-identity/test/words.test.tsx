// @vitest-environment happy-dom

import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { bootL10n } from "../../../locale/src/locale/l10n/load.ts";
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
const { LoginPage } = await import("../src/client/login.tsx");
const { CityLoginPage } = await import("../src/client/city.tsx");
const { CreatePage } = await import("../src/client/create.tsx");
const { MeSheet } = await import("../src/client/me.tsx");
const { IdentitySection } = await import("../src/client/section.tsx");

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
  expect(card).toContain("Save Recovery Key");
  expect(card).not.toMatch(/\p{Script=Han}/u);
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
  expect(verifying).toContain("Not Now");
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
  expect(recover).toContain("Get your recovery key");
  expect(recover).toContain("Password manager");
  expect(recover).toContain("Recovery key");
  expect(recover).toContain("Handle or Identity ID");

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

  const loginAsked = await draw(
    <LoginPage
      {...standardKit()}
      {...chrome}
      sub=""
      useAsked={hookOf({
        step: "asked" as const,
        city: { did: "did:zu:cityacityacityacityacity", origin: "https://other.test", site: "other.test", name: "Chiang Mai" },
        accounts: [{ did: person.did, name: person.name, handle: "lin.city.test", recovery: "kept", current: true }],
        selectedDid: person.did,
        signedOut: false,
        giving: false,
      })}
      select={() => {}}
      give={() => {}}
      refuse={() => {}}
      t={t}
    />,
  );
  const loginRefused = await draw(
    <LoginPage
      {...standardKit()}
      {...chrome}
      sub=""
      useAsked={hookOf({ step: "refused" as const, origin: "https://evil.test", why: "unverified" as const })}
      select={() => {}}
      give={() => {}}
      refuse={() => {}}
      t={t}
    />,
  );
  const cityEnter = await draw(
    <CityLoginPage
      {...standardKit()}
      {...chrome}
      sub=""
      useSame={hookOf({ step: "enter" as const, busy: false })}
      useSaid={hookOf("")}
      find={async () => {}}
      open={() => {}}
      backToEnter={() => {}}
      t={t}
    />,
  );
  const cityReady = await draw(
    <CityLoginPage
      {...standardKit()}
      {...chrome}
      sub=""
      useSame={hookOf({
        step: "ready" as const,
        city: { did: "did:zu:cityacityacityacityacity", origin: "https://other.test", site: "other.test", name: "Chiang Mai" },
        loginUrl: "https://other.test/login",
        expectedDid: person.did,
        accountLabel: "lin.other.test",
      })}
      useSaid={hookOf("")}
      find={async () => {}}
      open={() => {}}
      backToEnter={() => {}}
      t={t}
    />,
  );

  const section = await draw(
    <IdentitySection
      {...standardKit({
        useFile: () => "blob:avatar",
      })}
      section="me"
      place="pane"
      sub=""
      home="/settings/hall"
      usePerson={hookOf({
        ...person,
        nickname: "Lin",
        avatar: { file: { hash: "bafkreilin", mime: "image/png", size: 99 } },
      })}
      useRegistration={hookOf({ state: "registered" as const })}
      need={() => {}}
      recoveryKey={() => "p256:key"}
      confirm={async () => "saved"}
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
      saveNickname={async () => {}}
      saveAvatar={async () => {}}
      clearAvatar={async () => {}}
      checkHandle={async () => "free"}
      saveHandle={async () => {}}
      signOut={async () => undefined}
      removeAccount={async () => undefined}
      words={words}
      t={t}
    />,
  );
  expect(section).toContain("Display Name");
  expect(section).toContain("Handle");
  expect(section).toContain("Reset");
  expect(section).toContain("Change");

  const createOffline = await (async () => {
    const box = document.createElement("div");
    document.body.append(box);
    const root = createRoot(box);
    await act(async () =>
      root.render(
        <CreatePage
          {...standardKit({ useLink: hookOf("down" as const) })}
          {...chrome}
          sub=""
          usePerson={hookOf(undefined)}
          useReady={hookOf(true)}
          useReserved={hookOf("")}
          useReservedCard={hookOf("")}
          isHandle={() => true}
          check={async () => "unknown"}
          make={async () => "/new/key"}
          t={t}
        />,
      ),
    );
    const input = box.querySelector("input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "vis01");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const text = `${box.textContent ?? ""} ${input.placeholder}`;
    act(() => root.unmount());
    return text;
  })();
  expect(createOffline).toContain("Cannot reach this city right now; will check automatically once back online");

  for (const text of [card, recover, give, loginAsked, loginRefused, cityEnter, cityReady, me, section, createOffline])
    expect(text.replace(/did:zu:\w+/g, "")).not.toMatch(/\p{Script=Han}/u);
  expect(document.documentElement.lang).toBe("en");
});
