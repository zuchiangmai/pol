import { pathToFileURL } from "node:url";
import { ExeAPIError, exedev, VM } from "@exedev/sdk";

const MAX_BUSY_ATTEMPTS = 8;
const MIN_BUSY_WAIT_SECONDS = 2;
const MAX_BUSY_WAIT_SECONDS = 65;
const DEFAULT_BUSY_WAIT_SECONDS = 10;

function errorDiagnosticText(err) {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const body = err && typeof err === "object" && typeof err.details === "function" ? err.details()?.body : undefined;
  return typeof body === "string" && body ? `${message}\n${body}` : message;
}

function isHostBusyError(err) {
  if (!err || typeof err !== "object") return false;
  const text = errorDiagnosticText(err);
  if (!/host is busy/i.test(text)) return false;
  if (err instanceof ExeAPIError) return err.status === 422;
  if ("status" in err && typeof err.status === "number") return err.status === 422;
  return /\b422\b/.test(text);
}

function parseBusyWaitSeconds(err) {
  const match = /try again in (\d+)s/i.exec(errorDiagnosticText(err));
  const seconds = match ? Number(match[1]) + 2 : DEFAULT_BUSY_WAIT_SECONDS;
  return Math.min(Math.max(seconds, MIN_BUSY_WAIT_SECONDS), MAX_BUSY_WAIT_SECONDS);
}

function waitMs(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createRetryingVm(vm, options = {}) {
  const maxAttempts = options.maxAttempts ?? MAX_BUSY_ATTEMPTS;
  const sleep = options.sleep ?? waitMs;
  const log = options.log ?? ((line) => console.error(line));
  return {
    name: vm.name,
    async ssh(command, sshOptions) {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          return await vm.ssh(command, sshOptions);
        } catch (err) {
          if (!isHostBusyError(err) || attempt >= maxAttempts) throw err;
          const waitSec = parseBusyWaitSeconds(err);
          log(`exe.dev host busy for ${vm.name}; retrying in ${waitSec}s (attempt ${attempt}/${maxAttempts - 1})`);
          await sleep(waitSec * 1000, sshOptions?.signal);
        }
      }
      throw new Error(`exe.dev ssh retry loop exhausted for ${vm.name}`);
    },
    upload(localFile, remoteFile, uploadOptions) {
      return VM.prototype.upload.call(this, localFile, remoteFile, uploadOptions);
    },
  };
}

export async function uploadBundle(options) {
  const { localFile, remoteFile } = options;
  if (!localFile || !remoteFile) {
    throw new Error("Usage: node upload-bundle.mjs <vm-name> <local-file> <remote-file>");
  }
  let baseVm = options.vm;
  if (!baseVm) {
    const token = options.token ?? process.env.EXE_TOKEN;
    if (!token) throw new Error("set EXE_TOKEN to an exe.dev API token");
    if (!options.vmName) throw new Error("missing VM name");
    baseVm = exedev({ token, baseURL: options.baseURL, fetch: options.fetch }).vm(options.vmName);
  }
  const retryingVm = createRetryingVm(baseVm, {
    maxAttempts: options.maxAttempts,
    sleep: options.sleep,
    log: options.log,
  });
  await VM.prototype.upload.call(retryingVm, localFile, remoteFile, {
    signal: options.signal,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [vmName, localFile, remoteFile, extra] = process.argv.slice(2);
  if (!vmName || !localFile || !remoteFile || extra !== undefined) {
    console.error("Usage: node upload-bundle.mjs <vm-name> <local-file> <remote-file>");
    process.exit(2);
  }
  const token = process.env.EXE_TOKEN;
  if (!token) {
    console.error("set EXE_TOKEN to an exe.dev API token");
    process.exit(1);
  }
  await uploadBundle({ token, vmName, localFile, remoteFile });
}
