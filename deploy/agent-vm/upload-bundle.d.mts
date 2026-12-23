import type { SSHOptions, SSHResult } from "@exedev/sdk";

export interface FileVM {
  readonly name: string;
  ssh(command: string, options?: SSHOptions): Promise<SSHResult>;
}

export interface RetryOptions {
  readonly maxAttempts?: number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly log?: (line: string) => void;
}

export interface RetryingVM extends FileVM {
  upload(local: string, remote: string, options?: { readonly signal?: AbortSignal }): Promise<void>;
}

export interface UploadBundleOptions extends RetryOptions {
  readonly vm?: FileVM;
  readonly token?: string;
  readonly vmName?: string;
  readonly localFile: string;
  readonly remoteFile: string;
  readonly baseURL?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
}

export function createRetryingVm(vm: FileVM, options?: RetryOptions): RetryingVM;
export function uploadBundle(options: UploadBundleOptions): Promise<void>;
