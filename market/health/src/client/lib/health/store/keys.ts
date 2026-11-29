import type { Failure, PostOptions, Result } from "../proto/request.ts";

type IdentityResult = { ok: true; text: string; pk: string } | Failure;

export interface KeyStore {
  /** 已登记成功的公钥（b64url）；没有钥匙或没登记成功是 null。只读，不生成 */
  registeredPk(): Promise<string | null>;
  /** 私钥（给收件箱解密用）；没有钥匙是 null。只读，不生成 */
  secret(): Promise<Uint8Array | null>;
  /** 照协议 3.1 登记签名钥匙和加密公钥；钥匙没有就先生成。{} 才算成功 */
  register(): Promise<{ ok: true; pk: string } | Failure>;
  /** 点「身份码」：直接用 sibian 的身份（不问名字、不要求保存账号）→ 登记 → 成功才返回码的文本（qr() 在界面层） */
  identityCode(): Promise<IdentityResult>;
  /** 签名请求，收到 auth 时调 register 再试一次（协议 0.1） */
  post<T = Record<string, unknown>>(
    path: string,
    type: string,
    body: Record<string, unknown>,
    opts?: Pick<PostOptions, "retryOn" | "signed">,
  ): Promise<Result<T>>;
  cursor(pk: string): Promise<number | null>;
  setCursor(pk: string, seq: number): Promise<void>;
  resetCursor(pk: string): Promise<void>;
  drops(pk: string): Promise<number>;
  addDrop(pk: string): Promise<void>;
}
