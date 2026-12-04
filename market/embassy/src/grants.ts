import type { SocialEntityAccount, SocialGrantRole } from "@pol/contract/svc/social";

/** Who may post as an entity now: everyone any of its accounts' grants names, and the roles all of them open to. */
export function entityGrantOf(
  accounts: readonly SocialEntityAccount[],
  grants: readonly {
    readonly platform: string;
    readonly account: string;
    readonly members: readonly string[];
    readonly roles: readonly SocialGrantRole[];
  }[],
): { readonly members: readonly string[]; readonly roles: readonly SocialGrantRole[]; readonly mixed: boolean } {
  const members: string[] = [];
  let roles: readonly SocialGrantRole[] | undefined;
  const shapes = new Set<string>();
  for (const a of accounts) {
    const g = grants.find((x) => x.platform === a.platform && x.account === a.account);
    const gm = g?.members ?? [];
    const gr = g?.roles ?? [];
    shapes.add(`${[...gm].sort().join(",")}|${[...gr].sort().join(",")}`);
    for (const m of gm) if (!members.includes(m)) members.push(m);
    roles = roles === undefined ? [...gr] : roles.filter((r) => gr.includes(r));
  }
  return { members, roles: roles ?? [], mixed: shapes.size > 1 };
}
