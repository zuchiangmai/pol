// The upgrade's page in the shell (main.ts): the shell draws nothing of it
// itself. It has the two addresses, asks the React layer for the view the
// upgrade row shows (packages/upgrade), and leads there from the welcome and
// from 登录, only while that row shows its page. main.ts starts the whole page
// when it is loaded, so this reads its source; the addresses are read from the
// table the shell registers with the layout (shell/own-pages.ts).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RESERVED_NAMES } from "@pol/device";
import { pageFor } from "@pol/ui-layout/routes";
import { GUIDE } from "@pol/upgrade/device";
import { expect, test } from "vitest";
import { ownPages } from "../src/shell/own-pages.ts";

const root = join(import.meta.dirname, "../../..");
const main = readFileSync(join(root, "apps/web/src/main.ts"), "utf8");
/** The source of one of main.ts's functions, up to the next one at the top level. */
const fn = (name: string): string => new RegExp(`^async function ${name}\\(.*?^}`, "ms").exec(main)?.[0] ?? "";

test("/upgrade and /upgrade/key are routes of their own, drawn by one function, and no app can be published under the name", () => {
  // Each page's addresses as it registers them, and the function main.ts draws its key with.
  const draws = Object.fromEntries([...main.matchAll(/^ {2}"?([a-z-]+)"?: (\w+),$/gm)].map((m) => [m[1] ?? "", m[2] ?? ""]));
  const routes = Object.fromEntries(ownPages(() => []).flatMap((p) => (p.exact ?? []).map((a) => [a, draws[p.key] ?? ""])));
  expect(routes["/upgrade"]).toBe("upgradePage");
  expect(routes["/upgrade/key"]).toBe("upgradePage");
  // Exact routes: an address under them that is not one of the two is not the upgrade's.
  expect(pageFor("/upgrade/", routes, [], "none")).toBe("upgradePage");
  expect(pageFor("/upgrade/key", routes, [], "none")).toBe("upgradePage");
  expect(pageFor("/upgrade/else", routes, [], "none")).toBe("none");
  expect(RESERVED_NAMES.has("upgrade")).toBe(true);
});

test("the page is the upgrade row's view, asked of the React layer by the name the row shows it under; with no such view the address leads nowhere", () => {
  const page = fn("upgradePage");
  expect(GUIDE).toBe("upgrade");
  expect(page).toContain(`ui?.surface("${GUIDE}", { path: here().slice("/upgrade/".length)`);
  expect(page).toContain("if (!surface) return missing(kit, here())(token);");
  // The shell puts the React layer's box on the page and draws nothing else there.
  expect(page).toContain("show(token, surface);");
  expect(page).not.toMatch(/\bh\(/);
});

test("the welcome leads to the page for someone V0.2 left an identity, 登录 has the old recovery key as a third way, both only while the row shows its page", () => {
  const welcome = fn("welcome");
  expect(welcome).toContain('device.ctx.get("ui")?.has("upgrade")');
  expect(welcome).toContain('layout.go("/upgrade", { replace: true })');
  // Coming back from the page is not led there again: the plain welcome has the other ways in.
  expect(welcome).toContain('at().from !== "/upgrade"');
  expect(main).not.toContain("continue-page");
  expect(main).not.toContain("continuePage");

  const receive = fn("receive");
  expect(receive).toContain(
    'device.ctx.get("ui")?.has("upgrade") && choice(tId("我有旧版的恢复密钥"), tId("从旧版迁移身份"), "/upgrade/key", false)',
  );
  expect(receive.indexOf('"/recover"')).toBeLessThan(receive.indexOf('"/upgrade/key"'));
});

test("the recovery key's screens, opened by the upgrade's page for a did:zu made there, come back to it", () => {
  const page = fn("keyPage");
  expect(page).toContain('const after = at().from === "/upgrade" ? "/upgrade" : "/";');
  // Whether the key is saved there or was saved already.
  expect(page).toContain("done: () => go(after),");
  expect(page).toContain('if (!held || person.recovery() !== "unsaved") return go(after);');
});
