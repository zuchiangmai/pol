import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import type { ReactNode } from "react";
import type { Embassy, EmbassySocialAccount, EmbassySocialEntity, SocialPlatform } from "../model.ts";
import type { Desk, T } from "./face.ts";
import { Card, Face, Head, Ico, SOCIAL_NAMES, SOCIAL_ORDER } from "./parts.tsx";

const NO_ACCOUNTS: NonNullable<Embassy["socialAccounts"]> = [];
const NO_GRANTS: NonNullable<Embassy["socialGrants"]> = [];
const NO_ENTITIES: NonNullable<Embassy["socialEntities"]> = [];

const EntityMark = ({ entity, size = 28 }: { readonly entity: Pick<EmbassySocialEntity, "key">; readonly size?: number }): ReactNode => (
  <Face id={`entity:${entity.key}`} size={size} />
);

const sameAccount = (a: { readonly platform: string; readonly account: string }, b: EmbassySocialAccount): boolean =>
  a.platform === b.platform && a.account === b.id;

/** 社交账号: which city accounts each entity posts from, and who may post as each. Nothing about what was posted. */
export function SocialPage({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, open, props, closed } = desk;
  const accounts = props.useEmbassy((s) => s.socialAccounts ?? NO_ACCOUNTS);
  const entities = props.useEmbassy((s) => s.socialEntities ?? NO_ENTITIES);
  const loose = accounts.filter((a) => !entities.some((e) => e.accounts.some((x) => sameAccount(x, a))));
  return (
    <>
      <Head
        title={t("社交账号", {
          $ctx: "Embassy section: which entity the city's social accounts belong to and who may post as that entity",
        })}
        sub={t("这里管两件事：给主体绑定账号，决定谁能以它发布。")}
      >
        {closed ? null : (
          <>
            <button type="button" className="em-b ghost" data-social-add="" onClick={() => open({ kind: "socialConnect" })}>
              <Ico name="plus" size={18} />
              {t("绑定账号")}
            </button>
            <button type="button" className="em-b primary" data-entity-new="" onClick={() => open({ kind: "socialEntity" })}>
              <Ico name="plus" size={18} />
              {t("新主体", { $ctx: "Button: create a new publishing entity, such as a project or brand" })}
            </button>
          </>
        )}
      </Head>
      <div className="em-stack">
        <Card title={t("绑定的账号")}>
          {entities.length > 0 || loose.length > 0 ? (
            <div className="em-matrix-wrap">
              <table className="em-matrix" data-social-matrix="">
                <thead>
                  <tr>
                    <th scope="col">{t("主体", { $ctx: "Table header: publishing entity, such as a project or brand" })}</th>
                    {SOCIAL_ORDER.map((p) => (
                      <th key={p} scope="col">
                        {SOCIAL_NAMES[p]}
                      </th>
                    ))}
                    {closed ? null : (
                      <th scope="col">
                        <span className="em-vh">{t("操作")}</span>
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
                            ) : ref ? (
                              <span className="em-matrix-none">
                                {t("已不在本城", { $ctx: "The entity remembers an account that this city has unbound" })}
                              </span>
                            ) : (
                              <span className="em-matrix-none" role="img" aria-label={t("未绑定")}>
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
                            {t("改名称和账号")}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {loose.length > 0 ? (
                    <tr data-entity="">
                      <th scope="row">
                        <span className="em-matrix-name em-matrix-loose">{t("未归入主体")}</span>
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
            <p className="em-quiet">{t("还没有绑定账号。先绑定城的账号，再新建主体，把账号归到主体下。")}</p>
          )}
        </Card>
        {entities.length > 0 ? (
          <section aria-labelledby="em-who-posts">
            <h3 id="em-who-posts" className="em-sec-h">
              {t("谁能发布", { $ctx: "Embassy social accounts section: who can post as each entity" })}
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
      {account.broken ? <span className="em-tag seal">{t("需重连")}</span> : null}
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
                ? [...(grant.roles.includes("curator") ? [t("策展人")] : []), ...grant.members.map((d) => names.of(d))]
                : [];
              const id = `${ref.platform}:${ref.account}`;
              return (
                <li key={id} data-account-grant={id}>
                  <span className="grow">
                    <b>
                      {`${SOCIAL_NAMES[ref.platform]} · `}
                      {account
                        ? `@${account.handle || account.name}`
                        : t("已不在本城", { $ctx: "The entity remembers an account that this city has unbound" })}
                    </b>
                    <span className="m em-key-facts">
                      {sharedTo.length ? t("协调者及 {who} 可发帖", { who: fmt.list(sharedTo) }) : t("仅协调者可发帖")}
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
                      {t("改权限")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="em-quiet">{t("先给这个主体绑定账号，再决定谁能以它发布。")}</p>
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
