import type { Failure, PostOptions, Result } from "../proto/request.ts";

type IdentityResult = { ok: true; text: string; pk: string } | Failure;

export interface KeyStore {
  registeredPk(): Promise<string | null>;
  secret(): Promise<Uint8Array | null>;
  register(): Promise<{ ok: true; pk: string } | Failure>;
  identityCode(): Promise<IdentityResult>;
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
