export interface BoxApi {
  seal(value: unknown): Promise<string>;
  open(sealed: string): Promise<any>;
  sealFile(bytes: Uint8Array): Promise<Uint8Array>;
  openFile(bytes: Uint8Array): Promise<Uint8Array>;
}

export interface OsHandle {
  me(): { id: string; name: string };
  box?: BoxApi;
  detach?(type: string, body?: any): Promise<{ jws: string }>;
  scratch: { get(k: string): Promise<any>; set(k: string, v: any): Promise<unknown> } | null;
}
