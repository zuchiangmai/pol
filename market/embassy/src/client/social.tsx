import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import type { ReactNode } from "react";
import type { Embassy, EmbassySocialAccount, EmbassySocialEntity, SocialPlatform } from "../model.ts";
import type { Desk, T } from "./face.ts";
import { Card, Face, Head, Ico, SOCIAL_NAMES, SOCIAL_ORDER } from "./parts.tsx";

const NO_ACCOUNTS: NonNullable<Embassy["socialAccounts"]> = [];
const NO_GRANTS: NonNullable<Embassy["socialGrants"]> = [];
const NO_ENTITIES: NonNullable<Embassy["socialEntities"]> = [];
const NO_PLATFORMS: NonNullable<Embassy["socialRead"]> = [];

const EntityMark = ({ entity, size = 28 }: { readonly entity: Pick<EmbassySocialEntity, "key">; readonly size?: number }): ReactNode => (
  <Face id={`entity:${entity.key}`} size={size} />
);

const sameAccount = (a: { readonly platform: string; readonly account: string }, b: EmbassySocialAccount): boolean =>
  a.platform === b.platform && a.account === b.id;

/** 社交账号: which city accounts each entity posts from, and who may post as each. Nothing about what was posted. */
export function SocialPage({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, open, props, closed } = desk;
  const accounts = props.useEmbassy((s) => s.socialAccounts ?? NO_ACCOUNTS);
  const read = props.useEmbassy((s) => s.socialRead ?? NO_PLATFORMS);
  const entities = props.useEmbassy((s) => s.socialEntities ?? NO_ENTITIES);
  const loose = accounts.filter((a) => !entities.some((e) => e.accounts.some((x) => sameAccount(x, a))));
  return (
    <>
      <Head
        title={t("Social Accounts", {
          $ctx: "Embassy section: which entity the city's social accounts belong to and who may post as that entity",
        })}
        sub={t("Two things here: bind accounts to entities, and decide who can post as each.")}
      >
        {closed ? null : (
          <>
            <button type="button" className="em-b ghost" data-social-add="" onClick={() => open({ kind: "socialConnect" })}>
              <Ico name="plus" size={18} />
              {t("Connect Account")}
            </button>
            <button type="button" className="em-b primary" data-entity-new="" onClick={() => open({ kind: "socialEntity" })}>
              <Ico name="plus" size={18} />
              {t("New entity", { $ctx: "Button: create a new publishing entity, such as a project or brand" })}
            </button>
          </>
        )}
      </Head>
      <div className="em-stack">
        <Card title={t("Bound accounts")}>
          {entities.length > 0 || loose.length > 0 ? (
            <div className="em-matrix-wrap">
              <table className="em-matrix" data-social-matrix="">
                <thead>
                  <tr>
                    <th scope="col">{t("Entity", { $ctx: "Table header: publishing entity, such as a project or brand" })}</th>
                    {SOCIAL_ORDER.map((p) => (
                      <th key={p} scope="col">
                        {SOCIAL_NAMES[p]}
                      </th>
                    ))}
                    {closed ? null : (
                      <th scope="col">
                        <span className="em-vh">{t("Actions")}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {entities.map((e) => (
                    <tr key={e.key} data-entity={e.key}>
                      <th scope="row">
                        <span className="em-matrix-name">
                          <EntityMark entity={e} />
                          <b>{e.name}</b>
                          <Unsent pending={e.pending} />
                        </span>
                      </th>
                      {SOCIAL_ORDER.map((p) => {
                        const ref = e.accounts.find((a) => a.platform === p);
                        const account = ref ? accounts.find((a) => sameAccount(ref, a)) : undefined;
                        return (
                          <td key={p}>
                            {account ? (
                              <AccountCell t={t} account={account} closed={closed} open={() => open({ kind: "socialAccount", account })} />
                            ) : ref && !read.includes(p) ? (
                              <span className="em-matrix-none" data-social-loading="">
                                {t("Loading…")}
                              </span>
                            ) : ref ? (
                              <span className="em-matrix-none">
                                {t("No longer bound", { $ctx: "The entity remembers an account that this city has unbound" })}
                              </span>
                            ) : (
                              <span className="em-matrix-none" role="img" aria-label={t("Not bound")}>
                                —
                              </span>
                            )}
                          </td>
                        );
                      })}
                      {closed ? null : (
                        <td>
                          <button
                            type="button"
                            className="em-b sm ghost"
                            data-entity-edit={e.key}
                            onClick={() => open({ kind: "socialEntity", key: e.key })}
                          >
                            {t("Edit name and accounts")}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {loose.length > 0 ? (
                    <tr data-entity="">
                      <th scope="row">
                        <span className="em-matrix-name em-matrix-loose">{t("Not in an entity")}</span>
                      </th>
                      {SOCIAL_ORDER.map((p) => (
                        <td key={p}>
                          {loose
                            .filter((a) => a.platform === p)
                            .map((a) => (
                              <AccountCell
                                key={a.id}
                                t={t}
                                account={a}
                                closed={closed}
                                open={() => open({ kind: "socialAccount", account: a })}
                              />
                            ))}
                        </td>
                      ))}
                      {closed ? null : <td />}
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="em-quiet">
              {t("No accounts bound yet. Bind the city's accounts first, then create an entity and put the accounts in it.")}
            </p>
          )}
        </Card>
        {entities.length > 0 ? (
          <section aria-labelledby="em-who-posts">
            <h3 id="em-who-posts" className="em-sec-h">
              {t("Who can post", { $ctx: "Embassy social accounts section: who can post as each entity" })}
            </h3>
            <div className="em-entity-grants">
              {entities.map((e) => (
                <EntityAccessCard key={e.key} desk={desk} entity={e} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </>
  );
}

function AccountCell({
  t,
  account,
  closed,
  open,
}: {
  readonly t: T;
  readonly account: EmbassySocialAccount;
  readonly closed: boolean;
  readonly open: () => void;
}): ReactNode {
  const label = `@${account.handle || account.name}`;
  const body = (
    <>
      <span className="em-matrix-handle">{label}</span>
      {account.broken ? <span className="em-tag seal">{t("Reconnect needed")}</span> : null}
    </>
  );
  return closed ? (
    <span className="em-matrix-acct">{body}</span>
  ) : (
    <button type="button" className="em-matrix-acct" data-social-account={`${account.platform}:${account.id}`} onClick={open}>
      {body}
    </button>
  );
}

function EntityAccessCard({ desk, entity }: { readonly desk: Desk; readonly entity: EmbassySocialEntity }): ReactNode {
  const { t, names, open, props, closed } = desk;
  const accounts = props.useEmbassy((s) => s.socialAccounts ?? NO_ACCOUNTS);
  const read = props.useEmbassy((s) => s.socialRead ?? NO_PLATFORMS);
  const grants = props.useEmbassy((s) => s.socialGrants ?? NO_GRANTS);
  const rows = SOCIAL_ORDER.flatMap((platform) => {
    const ref = entity.accounts.find((a) => a.platform === platform);
    return ref ? [{ ref, account: accounts.find((a) => sameAccount(ref, a)) }] : [];
  });
  return (
    <div data-entity-grant={entity.key}>
      <Card
        title={
          <span className="em-matrix-name">
            <EntityMark entity={entity} />
            {entity.name}
          </span>
        }
      >
        {rows.length > 0 ? (
          <ul className="em-rows em-keys">
            {rows.map(({ ref, account }) => {
              const grant = grants.find((g) => g.platform === ref.platform && g.account === ref.account);
              const sharedTo = grant
                ? [...(grant.roles.includes("curator") ? [t("Curator")] : []), ...grant.members.map((d) => names.of(d))]
                : [];
              const id = `${ref.platform}:${ref.account}`;
              return (
                <li key={id} data-account-grant={id}>
                  <span className="grow">
                    <b>
                      {`${SOCIAL_NAMES[ref.platform]} · `}
                      {account
                        ? `@${account.handle || account.name}`
                        : read.includes(ref.platform)
                          ? t("No longer bound", { $ctx: "The entity remembers an account that this city has unbound" })
                          : t("Loading…")}
                    </b>
                    <span className="m em-key-facts">
                      {sharedTo.length ? t("Coordinators and {who} can publish", { who: fmt.list(sharedTo) }) : t("Coordinators only")}
                      {grant ? (
                        <>
                          {" "}
                          <Unsent pending={grant.pending} />
                        </>
                      ) : null}
                    </span>
                  </span>
                  {closed || !account ? null : (
                    <button type="button" className="em-b sm" data-social-grant={id} onClick={() => open({ kind: "socialGrant", account })}>
                      {t("Edit permissions")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="em-quiet">{t("Bind accounts to this entity first, then decide who can post as it.")}</p>
        )}
      </Card>
    </div>
  );
}

/** The city accounts an entity may take on `platform`: its own, and those no other entity holds. */
export function freeAccounts(
  platform: SocialPlatform,
  accounts: readonly EmbassySocialAccount[],
  entities: readonly EmbassySocialEntity[],
  key: string | undefined,
): readonly { readonly account: EmbassySocialAccount; readonly heldBy?: EmbassySocialEntity }[] {
  return accounts
    .filter((a) => a.platform === platform)
    .map((account) => {
      const heldBy = entities.find((e) => e.key !== key && e.accounts.some((x) => sameAccount(x, account)));
      return heldBy ? { account, heldBy } : { account };
    });
}
