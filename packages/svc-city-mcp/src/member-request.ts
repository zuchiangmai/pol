import { checkStatement, originOf, readAuthorization, type StatementContext } from "@pol/zu";

export interface StatementKeys {
  readonly keys: { isCurrentKey(by: string, pub: string): boolean | Promise<boolean> };
  readonly nonces: StatementContext["nonces"];
  readonly dev: boolean;
}

export async function memberOf(
  req: Request,
  { keys, nonces, dev }: StatementKeys,
  origins: readonly string[],
  isMember: (did: string) => boolean,
): Promise<string | undefined> {
  const statement = readAuthorization(req.headers.get("authorization"));
  if (!statement || statement.cap !== undefined) return undefined;
  const check = await checkStatement(statement, {
    origins: [originOf(req.url), ...origins],
    isCurrentKey: (by, pub) => keys.isCurrentKey(by, pub),
    nonces,
    ...(dev ? { dev: true } : {}),
  });
  return check.ok && isMember(check.by) ? check.by : undefined;
}
