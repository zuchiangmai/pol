import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { dirname, join, posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { FileError } from "@earendil-works/pi-durable/env";
import { packagedDaemon, type Transport, type TransportEvents } from "@earendil-works/pi-env";
import { ExeAPIError, type ExedevClient, exedev, quote as shellQuote, type VM } from "@exedev/sdk";
import type { DemosConnection } from "./connection.ts";

type StoreDatabase = DatabaseSync | DemosConnection;

const IDLE_MS = 5 * 60_000;
const PI_ENV_GATE_PORT = 19442;
const TOKEN_RENEW_MARGIN_MS = 24 * 60 * 60 * 1000;
export const COMPUTER_READY_MARKER = "/var/lib/demos-computer-ready";
const USER_READY_MARKER_REL = ".local/state/demos-computer-ready";
export const EGRESS_SCRIPT_REMOTE_PATH = "/usr/local/bin/restrict-computer-egress.sh";
const WS_ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const MAKE_WORKSPACE =
  "(test -w /workspace || (mkdir -p /workspace 2>/dev/null && test -w /workspace) || { sudo -n mkdir -p /workspace && sudo -n chown $(id -u):$(id -g) /workspace; }) && printf '/workspace\\n'";

const TOOLCHAIN_PROBE_CMD = [
  `if [ -f ${shellQuote(COMPUTER_READY_MARKER)} ] || [ -f "$HOME/${USER_READY_MARKER_REL}" ]; then`,
  "  echo ready",
  'elif command -v pdftoppm >/dev/null 2>&1 && command -v pdftotext >/dev/null 2>&1 && python3 -c "import fitz" >/dev/null 2>&1; then',
  "  echo present",
  "else",
  "  echo missing",
  "fi",
].join("\n");

const MARK_TOOLCHAIN_READY_CMD =
  `(sudo -n mkdir -p /var/lib && printf 'ready\\n' | sudo -n tee ${shellQuote(COMPUTER_READY_MARKER)} >/dev/null) 2>/dev/null || ` +
  `(mkdir -p "$(dirname ${shellQuote(COMPUTER_READY_MARKER)})" && printf 'ready\\n' > ${shellQuote(COMPUTER_READY_MARKER)}) 2>/dev/null || ` +
  `(mkdir -p "$HOME/.local/state" && printf 'ready\\n' > "$HOME/${USER_READY_MARKER_REL}")`;

const INSTALL_TOOLCHAIN_CMD = [
  "set -e",
  "if ! command -v pdftoppm >/dev/null 2>&1 || ! command -v pdftotext >/dev/null 2>&1; then",
  "  sudo -n env DEBIAN_FRONTEND=noninteractive apt-get update -q",
  "  sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends poppler-utils",
  "fi",
  'if ! python3 -c "import fitz" >/dev/null 2>&1; then',
  "  if ! command -v pip3 >/dev/null 2>&1; then",
  "    sudo -n env DEBIAN_FRONTEND=noninteractive apt-get update -q",
  "    sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends python3-pip",
  "  fi",
  "  pip3 install --no-cache-dir --break-system-packages pymupdf || pip3 install --no-cache-dir pymupdf",
  "fi",
  'command -v pdftoppm >/dev/null 2>&1 && command -v pdftotext >/dev/null 2>&1 && python3 -c "import fitz" >/dev/null 2>&1',
  MARK_TOOLCHAIN_READY_CMD,
].join("\n");

export const PI_ENV_GATEWAY_PY = `import asyncio, base64, hashlib, hmac, os, signal, socket, struct, subprocess, sys, tempfile, time, urllib.parse

SECRET = os.environ["PI_ENV_GATE_SECRET"]
DAEMON = os.environ["PI_ENV_DAEMON_BIN"]
HOST = os.environ.get("PI_ENV_GATE_HOST") or None
PORT = int(os.environ.get("PI_ENV_GATE_PORT", "19442"))
PID_FILE = os.environ.get("PI_ENV_GATE_PID", "/tmp/pi-env-gate.pid")
MAX_FILE_BYTES = 128 * 1024 * 1024
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

def encode_frame(opcode, payload):
    n = len(payload)
    head = bytearray([0x80 | opcode])
    if n < 126:
        head.append(n)
    elif n < 65536:
        head.append(126)
        head.extend(struct.pack("!H", n))
    else:
        head.append(127)
        head.extend(struct.pack("!Q", n))
    return bytes(head) + payload

async def read_exact(reader, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = await reader.read(n - len(buf))
        if not chunk:
            raise EOFError()
        buf.extend(chunk)
    return bytes(buf)

async def read_ws_frame(reader):
    b1, b2 = await read_exact(reader, 2)
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack("!H", await read_exact(reader, 2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await read_exact(reader, 8))[0]
    mask = await read_exact(reader, 4) if masked else b""
    payload = bytearray(await read_exact(reader, length))
    if masked:
        for i in range(length):
            payload[i] ^= mask[i & 3]
    return opcode, bytes(payload)

class PreReader:
    def __init__(self, pre, r):
        self.pre = bytearray(pre)
        self.r = r
    async def read(self, n):
        if self.pre:
            out = bytes(self.pre[:n])
            del self.pre[:n]
            return out
        return await self.r.read(n)

def is_within(root, target):
    return target == root or target.startswith(root + os.sep)

def real_ancestor(path):
    cur = path
    while True:
        if os.path.lexists(cur):
            return os.path.realpath(cur)
        parent = os.path.dirname(cur)
        if parent == cur:
            return cur
        cur = parent

def send_http(writer, status, body, content_type="text/plain"):
    if isinstance(body, str):
        body = body.encode("utf-8")
    head = (
        f"HTTP/1.1 {status}\\r\\n"
        f"Content-Type: {content_type}\\r\\n"
        f"Content-Length: {len(body)}\\r\\n"
        f"Connection: close\\r\\n\\r\\n"
    ).encode("latin1")
    writer.write(head + body)

def resolve_confined_file(root_raw, target_raw, allow_missing):
    if not root_raw or not os.path.isabs(root_raw) or "\\x00" in root_raw or not target_raw or "\\x00" in target_raw:
        return None, "invalid"
    norm_root = os.path.normpath(root_raw)
    real_root = os.path.realpath(norm_root)
    if os.path.isabs(target_raw):
        norm_target = os.path.normpath(target_raw)
        if is_within(norm_root, norm_target):
            rel = os.path.relpath(norm_target, norm_root)
            full = real_root if rel == "." else os.path.normpath(os.path.join(real_root, rel))
        else:
            full = norm_target
    else:
        full = os.path.normpath(os.path.join(real_root, target_raw))
    if not is_within(real_root, full):
        return None, "forbidden"
    if os.path.lexists(full):
        real_full = os.path.realpath(full)
        if not is_within(real_root, real_full):
            return None, "forbidden"
        return real_full, "ok"
    if not allow_missing:
        return None, "not_found"
    anc = real_ancestor(full)
    if not is_within(real_root, anc):
        return None, "forbidden"
    return full, "ok"

async def handle_file_request(method, qs, headers, preader, writer):
    root_raw = (qs.get("root") or [""])[0]
    target_raw = (qs.get("path") or [""])[0]
    if method == "GET":
        resolved, status = resolve_confined_file(root_raw, target_raw, False)
        if status == "invalid":
            send_http(writer, "400 Bad Request", "Invalid workspace path")
        elif status == "forbidden":
            send_http(writer, "403 Forbidden", "Outside this Bot's workspace")
        elif status == "not_found":
            send_http(writer, "404 Not Found", "Workspace file not found")
        elif os.path.isdir(resolved):
            send_http(writer, "400 Bad Request", "Workspace path is a directory")
        else:
            try:
                with open(resolved, "rb") as f:
                    data = f.read()
                send_http(writer, "200 OK", data, "application/octet-stream")
            except FileNotFoundError:
                send_http(writer, "404 Not Found", "Workspace file not found")
            except PermissionError:
                send_http(writer, "403 Forbidden", "Permission denied")
            except OSError as exc:
                send_http(writer, "500 Internal Server Error", str(exc))
        await writer.drain()
        writer.close()
        return

    if method == "PUT":
        try:
            content_length = int(headers.get("content-length", "0"))
        except ValueError:
            send_http(writer, "400 Bad Request", "Invalid Content-Length")
            await writer.drain()
            writer.close()
            return
        if content_length < 0 or content_length > MAX_FILE_BYTES:
            send_http(writer, "413 Payload Too Large", "File exceeds maximum transfer size")
            await writer.drain()
            writer.close()
            return
        resolved, status = resolve_confined_file(root_raw, target_raw, True)
        if status == "invalid":
            send_http(writer, "400 Bad Request", "Invalid workspace path")
            await writer.drain()
            writer.close()
            return
        if status == "forbidden":
            send_http(writer, "403 Forbidden", "Outside this Bot's workspace")
            await writer.drain()
            writer.close()
            return
        body = await read_exact(preader, content_length) if content_length > 0 else b""
        real_root = os.path.realpath(root_raw)
        parent = os.path.dirname(resolved)
        tmp_path = None
        try:
            os.makedirs(parent, exist_ok=True)
            real_parent = os.path.realpath(parent)
            if not is_within(real_root, real_parent):
                send_http(writer, "403 Forbidden", "Outside this Bot's workspace")
            else:
                fd, tmp_path = tempfile.mkstemp(prefix=".demos-put-", dir=real_parent)
                try:
                    os.write(fd, body)
                finally:
                    os.close(fd)
                os.replace(tmp_path, resolved)
                tmp_path = None
                send_http(writer, "200 OK", "ok")
        except OSError as exc:
            send_http(writer, "500 Internal Server Error", str(exc))
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
        await writer.drain()
        writer.close()
        return

    send_http(writer, "405 Method Not Allowed", "Method Not Allowed")
    await writer.drain()
    writer.close()

async def handle_client(reader, writer):
    proc = None
    try:
        raw_head = b""
        while b"\\r\\n\\r\\n" not in raw_head:
            chunk = await reader.read(4096)
            if not chunk:
                writer.close()
                return
            raw_head += chunk
            if len(raw_head) > 32768:
                writer.close()
                return
        head_bytes, leftover = raw_head.split(b"\\r\\n\\r\\n", 1)
        lines = head_bytes.decode("latin1").split("\\r\\n")
        req_line = lines[0].split(" ")
        method = req_line[0].upper() if len(req_line) > 0 else "GET"
        raw_target = req_line[1] if len(req_line) > 1 else "/"
        split = urllib.parse.urlsplit(raw_target)
        path = split.path
        qs = urllib.parse.parse_qs(split.query, keep_blank_values=True)
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        auth = headers.get("x-pi-env-auth", "")
        if path == "/healthz":
            if not hmac.compare_digest(auth, SECRET):
                send_http(writer, "403 Forbidden", "Forbidden")
            else:
                tag = hashlib.sha256(SECRET.encode()).hexdigest()[:16]
                send_http(writer, "200 OK", tag)
            await writer.drain()
            writer.close()
            return
        if path == "/__demos_file":
            if not hmac.compare_digest(auth, SECRET):
                send_http(writer, "403 Forbidden", "Forbidden")
                await writer.drain()
                writer.close()
                return
            await handle_file_request(method, qs, headers, PreReader(leftover, reader), writer)
            return
        if not hmac.compare_digest(auth, SECRET) or "sec-websocket-key" not in headers:
            send_http(writer, "403 Forbidden", "Forbidden")
            await writer.drain()
            writer.close()
            return
        token = headers.get("x-pi-env-token", "")
        if not token or not all(c in "0123456789abcdef" for c in token):
            send_http(writer, "400 Bad Request", "Bad Request")
            await writer.drain()
            writer.close()
            return
        accept = base64.b64encode(hashlib.sha1((headers["sec-websocket-key"] + GUID).encode()).digest()).decode()
        writer.write(
            f"HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: {accept}\\r\\n\\r\\n".encode()
        )
        await writer.drain()

        proc = await asyncio.create_subprocess_exec(
            DAEMON, "serve", "--token", token,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )

        async def terminate_proc():
            if not proc:
                return
            try:
                if proc.stdin and not proc.stdin.is_closing():
                    proc.stdin.close()
            except Exception:
                pass
            if proc.returncode is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=1.2)
                except asyncio.TimeoutError:
                    pass
                except Exception:
                    pass
            if proc.returncode is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=1.0)
                except Exception:
                    pass

        async def pump_stdout():
            try:
                while True:
                    data = await proc.stdout.read(65536)
                    if not data:
                        break
                    writer.write(encode_frame(0x2, data))
                    await writer.drain()
            except Exception:
                pass
            try:
                writer.write(encode_frame(0x8, b""))
                await writer.drain()
            except Exception:
                pass

        async def pump_stderr():
            try:
                while True:
                    data = await proc.stderr.read(16384)
                    if not data:
                        break
                    writer.write(encode_frame(0x1, data))
                    await writer.drain()
            except Exception:
                pass

        preader = PreReader(leftover, reader)
        t_out = asyncio.create_task(pump_stdout())
        t_err = asyncio.create_task(pump_stderr())
        try:
            while True:
                opcode, payload = await read_ws_frame(preader)
                if opcode == 0x2:
                    proc.stdin.write(payload)
                    await proc.stdin.drain()
                elif opcode == 0x9:
                    writer.write(encode_frame(0xA, payload))
                    await writer.drain()
                elif opcode == 0x8:
                    break
        except Exception:
            pass
        await terminate_proc()
        for task in (t_out, t_err):
            if not task.done():
                task.cancel()
        await asyncio.gather(t_out, t_err, return_exceptions=True)
    finally:
        if proc and proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=1.0)
            except Exception:
                pass
        try:
            writer.close()
        except Exception:
            pass

async def main():
    srv = await asyncio.start_server(handle_client, HOST, PORT, reuse_address=True)
    async with srv:
        await srv.serve_forever()

def stop_previous():
    me = os.getpid()
    pids = set()
    try:
        if os.path.exists(PID_FILE):
            p = int(open(PID_FILE).read().strip() or "0")
            if p > 1 and p != me:
                pids.add(p)
    except Exception:
        pass
    try:
        out = subprocess.check_output(["ps", "-eo", "pid=,args="], text=True)
        for line in out.splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) == 2 and "pi-env-gate.py" in parts[1]:
                p = int(parts[0])
                if p > 1 and p != me:
                    pids.add(p)
    except Exception:
        pass
    for p in pids:
        try:
            os.kill(p, signal.SIGTERM)
        except Exception:
            pass
    for _ in range(25):
        try:
            s = socket.create_connection(("127.0.0.1", PORT), timeout=0.1)
            s.close()
            time.sleep(0.05)
        except Exception:
            return
    for p in pids:
        try:
            os.kill(p, signal.SIGKILL)
        except Exception:
            pass
    time.sleep(0.1)

if "--daemon" in sys.argv:
    stop_previous()
    child = os.fork()
    if child > 0:
        for _ in range(40):
            try:
                s = socket.create_connection(("127.0.0.1", PORT), timeout=0.1)
                s.close()
                os._exit(0)
            except Exception:
                time.sleep(0.05)
        os._exit(1)
    os.setsid()
    devnull = os.open("/dev/null", os.O_RDONLY)
    logfd = os.open("/tmp/pi-env-gate.log", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.dup2(devnull, 0)
    os.dup2(logfd, 1)
    os.dup2(logfd, 2)
    if devnull > 2:
        os.close(devnull)
    if logfd > 2:
        os.close(logfd)
    try:
        with open(PID_FILE, "w") as f:
            f.write(str(os.getpid()))
    except Exception:
        pass

asyncio.run(main())
`;

const SYNC_HTTP_WORKER_JS = `
const http = require("node:http");
const https = require("node:https");
const { parentPort } = require("node:worker_threads");

function isLoopback(host) {
  const clean = String(host || "").replace(/^\\[|\\]$/g, "").toLowerCase();
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1";
}

function sendRequest(reqSpec) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqSpec.url);
    const useHttps = url.protocol === "https:";
    if (!useHttps && !(url.protocol === "http:" && isLoopback(url.hostname))) {
      reject(new Error("Refusing insecure non-loopback gateway URL: " + reqSpec.url));
      return;
    }
    const body = reqSpec.body ? Buffer.from(reqSpec.body) : undefined;
    const headers = Object.assign({ Connection: "close" }, reqSpec.headers || {});
    if (body !== undefined) {
      headers["Content-Length"] = String(body.byteLength);
    }
    const requester = useHttps ? https.request : http.request;
    const req = requester(
      {
        hostname: url.hostname,
        port: url.port ? Number(url.port) : useHttps ? 443 : 80,
        path: url.pathname + url.search,
        method: reqSpec.method,
        headers,
        timeout: reqSpec.timeoutMs || 30000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("Remote workspace file request timed out"));
    });
    req.on("error", reject);
    if (body !== undefined && body.byteLength > 0) {
      req.write(body);
    }
    req.end();
  });
}

parentPort.on("message", async ({ signal, replyPort, request }) => {
  try {
    const res = await sendRequest(request);
    const bytes = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength);
    replyPort.postMessage({ ok: true, status: res.status, bytes });
  } catch (error) {
    replyPort.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    replyPort.close();
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
});
`;

const SYNC_FILE_TIMEOUT_MS = 30_000;

interface SyncGatewayReply {
  readonly ok: boolean;
  readonly status?: number;
  readonly bytes?: Uint8Array;
  readonly message?: string;
}

export class SyncGatewayFileClient {
  #worker: Worker | undefined;

  #ensureWorker(): Worker {
    if (this.#worker) return this.#worker;
    const worker = new Worker(SYNC_HTTP_WORKER_JS, { eval: true });
    worker.unref();
    worker.on("exit", () => {
      if (this.#worker === worker) this.#worker = undefined;
    });
    this.#worker = worker;
    return worker;
  }

  #request(opts: {
    readonly method: "GET" | "PUT";
    readonly endpoint: Pick<CloudGatewayEndpoint, "baseUrl" | "vmToken" | "gateSecret">;
    readonly remoteRoot: string;
    readonly remotePath: string;
    readonly body?: Uint8Array;
  }): { readonly status: number; readonly bytes: Uint8Array } {
    const target = new URL("/__demos_file", opts.endpoint.baseUrl);
    target.searchParams.set("root", opts.remoteRoot);
    target.searchParams.set("path", opts.remotePath);
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    const worker = this.#ensureWorker();
    worker.postMessage(
      {
        signal,
        replyPort: port2,
        request: {
          method: opts.method,
          url: target.toString(),
          headers: {
            Authorization: `Bearer ${opts.endpoint.vmToken}`,
            "X-Pi-Env-Auth": opts.endpoint.gateSecret,
          },
          ...(opts.body !== undefined ? { body: opts.body } : {}),
          timeoutMs: SYNC_FILE_TIMEOUT_MS,
        },
      },
      [port2],
    );
    const waited = Atomics.wait(signal, 0, 0, SYNC_FILE_TIMEOUT_MS + 5_000);
    const received = receiveMessageOnPort(port1)?.message as SyncGatewayReply | undefined;
    port1.close();
    if (waited === "timed-out" || !received) {
      throw new Error(`Timed out waiting for remote workspace ${opts.method} on ${opts.remotePath}`);
    }
    if (!received.ok) {
      throw new Error(received.message || `Remote workspace ${opts.method} failed for ${opts.remotePath}`);
    }
    return {
      status: received.status ?? 0,
      bytes: received.bytes ? new Uint8Array(received.bytes) : new Uint8Array(0),
    };
  }

  readFile(
    endpoint: Pick<CloudGatewayEndpoint, "baseUrl" | "vmToken" | "gateSecret">,
    remoteRoot: string,
    remotePath: string,
    displayPath: string,
  ): Uint8Array {
    const res = this.#request({ method: "GET", endpoint, remoteRoot, remotePath });
    if (res.status === 200) return res.bytes;
    const text = Buffer.from(res.bytes).toString("utf8").trim();
    if (res.status === 404) {
      throw new FileError("not_found", text || `Workspace file not found: ${displayPath}`, displayPath);
    }
    if (res.status === 403) {
      throw new FileError("permission_denied", text || `Outside this Bot's workspace: ${displayPath}`, displayPath);
    }
    if (res.status === 400) {
      throw new FileError("invalid", text || `Invalid workspace path: ${displayPath}`, displayPath);
    }
    throw new Error(`Remote workspace read failed (${res.status}) for ${displayPath}: ${text || "gateway error"}`);
  }

  writeFile(
    endpoint: Pick<CloudGatewayEndpoint, "baseUrl" | "vmToken" | "gateSecret">,
    remoteRoot: string,
    remotePath: string,
    displayPath: string,
    bytes: Uint8Array,
  ): void {
    const res = this.#request({ method: "PUT", endpoint, remoteRoot, remotePath, body: bytes });
    if (res.status === 200) return;
    const text = Buffer.from(res.bytes).toString("utf8").trim();
    if (res.status === 403) {
      throw new FileError("permission_denied", text || `Outside this Bot's workspace: ${displayPath}`, displayPath);
    }
    if (res.status === 400) {
      throw new FileError("invalid", text || `Invalid workspace path: ${displayPath}`, displayPath);
    }
    throw new Error(`Remote workspace write failed (${res.status}) for ${displayPath}: ${text || "gateway error"}`);
  }

  async close(): Promise<void> {
    const worker = this.#worker;
    this.#worker = undefined;
    if (worker) await worker.terminate();
  }
}

const packagedDaemonCache = new Map<string, { readonly binSha: string; readonly binPath: string; gz?: Buffer }>();

function getPackagedLinuxDaemon(arch: "x64" | "arm64"): { readonly binSha: string; readonly binPath: string; gzipped(): Buffer } {
  const binPath = packagedDaemon({ platform: "linux", arch });
  let cached = packagedDaemonCache.get(binPath);
  if (!cached) {
    const binBytes = readFileSync(binPath);
    const binSha = createHash("sha256").update(binBytes).digest("hex");
    cached = { binSha, binPath };
    packagedDaemonCache.set(binPath, cached);
  }
  const entry = cached;
  return {
    binSha: entry.binSha,
    binPath: entry.binPath,
    gzipped() {
      entry.gz ??= gzipSync(readFileSync(entry.binPath));
      return entry.gz;
    },
  };
}

function resolveLocalEgressScript(): string {
  let cur = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const candidate = join(cur, "infra", "restrict-computer-egress.sh");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error("Could not locate infra/restrict-computer-egress.sh.");
}

function encodeClientWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const mask = randomBytes(4);
  const len = payload.byteLength;
  let offset = 2;
  if (len >= 65536) offset += 8;
  else if (len >= 126) offset += 2;
  const out = Buffer.allocUnsafe(offset + 4 + len);
  out[0] = 0x80 | opcode;
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len < 65536) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  mask.copy(out, offset);
  for (let i = 0; i < len; i++) {
    out[offset + 4 + i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
  }
  return out;
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1";
}

export interface ManagedGatewayTransport {
  readonly transport: Transport;
  readonly hasUnansweredCancel: (sinceMs: number) => boolean;
  drop(reason: string): void;
}

export function openPiEnvWebSocketTransport(opts: {
  readonly baseUrl: string;
  readonly vmToken: string;
  readonly gateSecret: string;
  readonly token: string;
  readonly events: TransportEvents;
  readonly signal: AbortSignal;
  readonly onEnded?: (reason: string) => void;
}): Promise<ManagedGatewayTransport> {
  const target = new URL("/__demos_pi_env", opts.baseUrl);
  const useHttps = target.protocol === "https:";
  if (!useHttps && !(target.protocol === "http:" && isLoopbackHost(target.hostname))) {
    return Promise.reject(new Error(`Refusing insecure non-loopback pi-env gateway URL: ${opts.baseUrl}`));
  }

  return new Promise((resolve, reject) => {
    const wsKey = randomBytes(16).toString("base64");
    const expectedAccept = createHash("sha1")
      .update(wsKey + WS_ACCEPT_GUID)
      .digest("base64");
    const requester = useHttps ? https.request : http.request;
    const req = requester({
      hostname: target.hostname,
      port: target.port ? Number(target.port) : useHttps ? 443 : 80,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${opts.vmToken}`,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": wsKey,
        "X-Pi-Env-Auth": opts.gateSecret,
        "X-Pi-Env-Token": opts.token,
      },
      signal: opts.signal,
    });

    let upgraded = false;
    let ended = false;
    const notifyEnd = (reason: string) => {
      if (ended) return;
      ended = true;
      opts.events.end(reason);
      opts.onEnded?.(reason);
    };

    req.on("response", (res) => {
      const code = res.statusCode ?? 0;
      res.resume();
      reject(new Error(`Unexpected HTTP status ${code} from remote pi-env gateway`));
    });
    req.on("error", (error) => {
      if (!upgraded) reject(error);
      else notifyEnd(error.message);
    });
    req.on("upgrade", (res, socket, head) => {
      const accept = String(res.headers["sec-websocket-accept"] ?? "");
      if (accept !== expectedAccept) {
        socket.destroy();
        reject(new Error("Invalid Sec-WebSocket-Accept from remote pi-env gateway"));
        return;
      }
      upgraded = true;
      const pendingCancels = new Map<number, number>();
      const syncMarker = Buffer.from(`PI-ENV ${opts.token}\n`, "utf8");
      let inSynced = false;
      let inSyncBuf: Buffer = Buffer.alloc(0);
      let inHeader: Buffer = Buffer.alloc(0);
      let inSkipBytes = 0;
      const trackIncomingPiEnv = (chunk: Buffer) => {
        let data = chunk;
        if (!inSynced) {
          inSyncBuf = inSyncBuf.byteLength === 0 ? data : Buffer.concat([inSyncBuf, data]);
          const idx = inSyncBuf.indexOf(syncMarker);
          if (idx === -1) {
            if (inSyncBuf.byteLength > syncMarker.byteLength * 2) {
              inSyncBuf = inSyncBuf.subarray(inSyncBuf.byteLength - syncMarker.byteLength);
            }
            return;
          }
          data = inSyncBuf.subarray(idx + syncMarker.byteLength);
          inSyncBuf = Buffer.alloc(0);
          inSynced = true;
        }
        let offset = 0;
        while (offset < data.byteLength) {
          if (inSkipBytes > 0) {
            const take = Math.min(inSkipBytes, data.byteLength - offset);
            inSkipBytes -= take;
            offset += take;
            continue;
          }
          const need = 13 - inHeader.byteLength;
          const take = Math.min(need, data.byteLength - offset);
          inHeader =
            inHeader.byteLength === 0
              ? data.subarray(offset, offset + take)
              : Buffer.concat([inHeader, data.subarray(offset, offset + take)]);
          offset += take;
          if (inHeader.byteLength < 13) break;
          const frameLen = inHeader.readUInt32BE(0);
          const frameType = inHeader.readUInt8(4);
          const frameId = inHeader.readUInt32BE(5);
          inHeader = Buffer.alloc(0);
          if (frameLen < 9 || frameLen > 16 * 1024 * 1024) break;
          if (frameType === 2 || frameType === 3) {
            pendingCancels.delete(frameId);
          }
          inSkipBytes = frameLen - 9;
        }
      };

      let outHeader: Buffer = Buffer.alloc(0);
      let outSkipBytes = 0;
      const trackOutgoingPiEnv = (data: Uint8Array) => {
        let offset = 0;
        const bufData = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        while (offset < bufData.byteLength) {
          if (outSkipBytes > 0) {
            const take = Math.min(outSkipBytes, bufData.byteLength - offset);
            outSkipBytes -= take;
            offset += take;
            continue;
          }
          const need = 13 - outHeader.byteLength;
          const take = Math.min(need, bufData.byteLength - offset);
          outHeader =
            outHeader.byteLength === 0
              ? bufData.subarray(offset, offset + take)
              : Buffer.concat([outHeader, bufData.subarray(offset, offset + take)]);
          offset += take;
          if (outHeader.byteLength < 13) break;
          const frameLen = outHeader.readUInt32BE(0);
          const frameType = outHeader.readUInt8(4);
          const frameId = outHeader.readUInt32BE(5);
          outHeader = Buffer.alloc(0);
          if (frameLen < 9 || frameLen > 16 * 1024 * 1024) break;
          if (frameType === 5) {
            pendingCancels.set(frameId, Date.now());
          }
          outSkipBytes = frameLen - 9;
        }
      };

      socket.setNoDelay(true);
      let buf: Buffer = head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0);
      let fragOpcode = 0;
      let frags: Buffer[] = [];

      const parseFrames = () => {
        while (!ended && buf.byteLength >= 2) {
          const b1 = buf[0] ?? 0;
          const b2 = buf[1] ?? 0;
          const fin = (b1 & 0x80) !== 0;
          const opcode = b1 & 0x0f;
          const masked = (b2 & 0x80) !== 0;
          let len = b2 & 0x7f;
          let pos = 2;
          if (len === 126) {
            if (buf.byteLength < 4) return;
            len = buf.readUInt16BE(2);
            pos = 4;
          } else if (len === 127) {
            if (buf.byteLength < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            pos = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.byteLength < pos + maskLen + len) return;
          const payload = Buffer.from(buf.subarray(pos + maskLen, pos + maskLen + len));
          if (masked) {
            for (let i = 0; i < len; i++) {
              payload[i] = (payload[i] ?? 0) ^ (buf[pos + (i & 3)] ?? 0);
            }
          }
          buf = buf.subarray(pos + maskLen + len);

          if (opcode === 0x8) {
            socket.end();
            notifyEnd("pi-env websocket closed");
            return;
          }
          if (opcode === 0x9) {
            if (!socket.destroyed) socket.write(encodeClientWsFrame(0x0a, payload));
            continue;
          }
          if (opcode === 0x0a) continue;

          if (opcode !== 0) {
            fragOpcode = opcode;
            frags = [payload];
          } else {
            frags.push(payload);
          }
          if (fin) {
            const full = frags.length === 1 ? (frags[0] ?? Buffer.alloc(0)) : Buffer.concat(frags);
            frags = [];
            if (fragOpcode === 0x2) {
              trackIncomingPiEnv(full);
              opts.events.data(full);
            } else if (fragOpcode === 0x1) {
              opts.events.log(full.toString("utf8"));
            }
          }
        }
      };

      socket.on("data", (chunk: Buffer) => {
        buf = buf.byteLength === 0 ? chunk : Buffer.concat([buf, chunk]);
        parseFrames();
      });
      socket.on("error", (error) => notifyEnd(error.message));
      socket.on("close", () => notifyEnd("pi-env socket closed"));
      if (buf.byteLength > 0) parseFrames();

      const closeSocket = () =>
        new Promise<void>((done) => {
          if (socket.destroyed) {
            done();
            return;
          }
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            done();
          };
          const timer = setTimeout(() => {
            socket.destroy();
            finish();
          }, 400);
          timer.unref();
          socket.once("close", finish);
          try {
            socket.write(encodeClientWsFrame(0x8, new Uint8Array(0)));
            socket.end();
          } catch {
            socket.destroy();
            finish();
          }
        });

      resolve({
        transport: {
          write(data: Uint8Array) {
            if (!socket.destroyed && !ended) {
              trackOutgoingPiEnv(data);
              socket.write(encodeClientWsFrame(0x2, data));
            }
          },
          close: closeSocket,
        },
        hasUnansweredCancel: (sinceMs: number) => {
          for (const sentAt of pendingCancels.values()) {
            if (sentAt >= sinceMs - 50) return true;
          }
          return false;
        },
        drop(reason: string) {
          notifyEnd(reason);
          void closeSocket();
        },
      });
    });
    req.end();
  });
}

type CloudEgressMode = "restricted" | "open";

interface CloudComputersOptions {
  readonly token: string;
  readonly pool: string;
  readonly baseVm?: string | undefined;
  readonly egressMode?: CloudEgressMode | undefined;
}

export interface CloudGatewayEndpoint {
  readonly ownerId: string;
  readonly vm: VM;
  readonly vmName: string;
  readonly baseUrl: string;
  readonly workspaceRoot: string;
  readonly vmToken: string;
  readonly gateSecret: string;
  readonly fresh: boolean;
  readonly reclaimed: boolean;
}

interface PersistedWorkspaceState {
  readonly ownerId: string;
  readonly botId: string;
  readonly vmName: string | null;
  readonly skillsSig: string;
  readonly restorePending: boolean;
  readonly snapshotAt: number | null;
}

interface PersistedAuthRow {
  readonly vm_name: string;
  readonly gate_secret: string;
  readonly vm_token: string | null;
  readonly vm_token_label: string | null;
  readonly vm_token_expires_at: number | null;
}

interface Computer {
  uses: number;
  name?: string;
  workspaceRoot?: string;
  endpoint?: Promise<CloudGatewayEndpoint>;
  activeEndpoint?: CloudGatewayEndpoint;
  idle?: NodeJS.Timeout;
  pausing?: Promise<void>;
}

type BeforePauseHook = (ownerId: string, vm: VM, workspaceRoot: string) => Promise<void>;
type OnPauseHook = (ownerId: string) => void;

export class CloudComputers {
  readonly #db: StoreDatabase;
  readonly #client: ExedevClient;
  readonly #options: CloudComputersOptions;
  readonly #egressMode: CloudEgressMode;
  readonly #computers = new Map<string, Computer>();
  readonly #beforePauseHooks = new Set<BeforePauseHook>();
  readonly #onPauseHooks = new Set<OnPauseHook>();
  #closed = false;

  constructor(db: StoreDatabase, options: CloudComputersOptions) {
    this.#db = db;
    this.#options = options;
    this.#egressMode = options.egressMode ?? "restricted";
    this.#client = exedev({ token: options.token });
    db.exec(`
      CREATE TABLE IF NOT EXISTS demos_computers (
        owner_id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        awake INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_computer_auth (
        owner_id TEXT PRIMARY KEY,
        vm_name TEXT NOT NULL,
        gate_secret TEXT NOT NULL,
        vm_token TEXT,
        vm_token_label TEXT,
        vm_token_expires_at INTEGER,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_computer_workspaces (
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        vm_name TEXT,
        skills_sig TEXT NOT NULL DEFAULT '',
        restore_pending INTEGER NOT NULL DEFAULT 0,
        snapshot_at INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, bot_id)
      ) STRICT;
    `);
    for (const row of db.prepare("SELECT owner_id, name FROM demos_computers WHERE awake = 1").all()) {
      const ownerId = String(row.owner_id);
      const computer = this.#of(ownerId);
      computer.name = String(row.name);
      this.#pauseWhenIdle(ownerId, computer);
    }
  }

  get egressMode(): CloudEgressMode {
    return this.#egressMode;
  }

  registerBeforePause(hook: BeforePauseHook): () => void {
    this.#beforePauseHooks.add(hook);
    return () => this.#beforePauseHooks.delete(hook);
  }

  registerOnPause(hook: OnPauseHook): () => void {
    this.#onPauseHooks.add(hook);
    return () => this.#onPauseHooks.delete(hook);
  }

  getWorkspaceState(ownerId: string, botId: string): PersistedWorkspaceState | undefined {
    const row = this.#db
      .prepare("SELECT vm_name, skills_sig, restore_pending, snapshot_at FROM demos_computer_workspaces WHERE owner_id = ? AND bot_id = ?")
      .get(ownerId, botId) as
      | {
          vm_name: string | null;
          skills_sig: string;
          restore_pending: number;
          snapshot_at: number | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      ownerId,
      botId,
      vmName: typeof row.vm_name === "string" ? row.vm_name : null,
      skillsSig: String(row.skills_sig ?? ""),
      restorePending: Number(row.restore_pending) === 1,
      snapshotAt: typeof row.snapshot_at === "number" ? row.snapshot_at : null,
    };
  }

  saveWorkspaceState(state: {
    readonly ownerId: string;
    readonly botId: string;
    readonly vmName: string | null;
    readonly skillsSig: string;
    readonly restorePending: boolean;
    readonly snapshotAt?: number | null;
  }): void {
    if (!this.#db.isOpen) return;
    const prev = this.getWorkspaceState(state.ownerId, state.botId);
    const snapshotAt = state.snapshotAt === undefined ? (prev?.snapshotAt ?? null) : state.snapshotAt;
    this.#db
      .prepare(
        `INSERT INTO demos_computer_workspaces (owner_id, bot_id, vm_name, skills_sig, restore_pending, snapshot_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id, bot_id) DO UPDATE SET
           vm_name = excluded.vm_name,
           skills_sig = excluded.skills_sig,
           restore_pending = excluded.restore_pending,
           snapshot_at = excluded.snapshot_at,
           updated_at = excluded.updated_at`,
      )
      .run(state.ownerId, state.botId, state.vmName, state.skillsSig, state.restorePending ? 1 : 0, snapshotAt, Date.now());
  }

  markWorkspaceSkillsDirty(ownerId: string, botId: string): void {
    if (!this.#db.isOpen) return;
    this.#db
      .prepare("UPDATE demos_computer_workspaces SET skills_sig = '', updated_at = ? WHERE owner_id = ? AND bot_id = ?")
      .run(Date.now(), ownerId, botId);
  }

  listOwnerBotIds(ownerId: string): string[] {
    if (!this.#db.isOpen) return [];
    const rows = this.#db.prepare("SELECT bot_id FROM demos_computer_workspaces WHERE owner_id = ?").all(ownerId) as {
      bot_id: string;
    }[];
    return rows.map((row) => String(row.bot_id));
  }

  async trackUse<T>(ownerId: string, work: () => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error("The cloud computers are closed.");
    const computer = this.#of(ownerId);
    clearTimeout(computer.idle);
    computer.uses += 1;
    try {
      return await work();
    } finally {
      computer.uses -= 1;
      if (computer.uses === 0) this.#pauseWhenIdle(ownerId, computer);
    }
  }

  getActiveGateway(ownerId: string): CloudGatewayEndpoint | undefined {
    if (this.#closed) return undefined;
    return this.#computers.get(ownerId)?.activeEndpoint;
  }

  touchUse(ownerId: string): void {
    if (this.#closed) return;
    const computer = this.#computers.get(ownerId);
    if (!computer || computer.uses > 0) return;
    this.#pauseWhenIdle(ownerId, computer);
  }

  async openGateway(ownerId: string, options?: { readonly forceRefresh?: boolean }): Promise<CloudGatewayEndpoint> {
    if (this.#closed) throw new Error("The cloud computers are closed.");
    const computer = this.#of(ownerId);
    clearTimeout(computer.idle);
    if (options?.forceRefresh) {
      delete computer.endpoint;
      delete computer.activeEndpoint;
    }
    if (!computer.endpoint) {
      const opening = this.#open(ownerId, computer, options?.forceRefresh === true);
      computer.endpoint = opening;
      opening.catch(() => {
        if (computer.endpoint === opening) delete computer.endpoint;
      });
    }
    try {
      const resolved = await computer.endpoint;
      computer.activeEndpoint = resolved;
      return resolved;
    } finally {
      if (computer.uses === 0) this.#pauseWhenIdle(ownerId, computer);
    }
  }

  invalidate(ownerId: string): void {
    const computer = this.#computers.get(ownerId);
    if (computer) {
      delete computer.endpoint;
      delete computer.activeEndpoint;
    }
  }

  async use<T>(ownerId: string, work: (vm: VM) => Promise<T>): Promise<T> {
    return await this.trackUse(ownerId, async () => {
      const computer = this.#of(ownerId);
      const pending = computer.endpoint;
      const endpoint = await this.openGateway(ownerId);
      try {
        return await work(endpoint.vm);
      } catch (error) {
        if (computer.endpoint === pending || computer.endpoint !== undefined) {
          delete computer.endpoint;
          delete computer.activeEndpoint;
        }
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all(
      [...this.#computers].map(([ownerId, computer]) => {
        clearTimeout(computer.idle);
        return this.#pause(ownerId, computer);
      }),
    );
  }

  #of(ownerId: string): Computer {
    const known = this.#computers.get(ownerId);
    if (known) return known;
    const computer: Computer = { uses: 0 };
    this.#computers.set(ownerId, computer);
    return computer;
  }

  async #open(ownerId: string, computer: Computer, forceRefresh: boolean): Promise<CloudGatewayEndpoint> {
    await computer.pausing;
    const known = this.#db.prepare("SELECT name FROM demos_computers WHERE owner_id = ?").get(ownerId) as { name: string } | undefined;
    const name = known ? String(known.name) : `demos-${randomBytes(8).toString("hex")}`;
    this.#db
      .prepare("INSERT INTO demos_computers (owner_id, name, awake) VALUES (?, ?, 1) ON CONFLICT(owner_id) DO UPDATE SET awake = 1")
      .run(ownerId, name);
    computer.name = name;

    let vm: VM | undefined = known ? await this.#find(name) : undefined;
    let fresh = false;
    let reclaimed = false;
    if (!vm) {
      if (known) reclaimed = true;
      vm = await this.#make(name);
      fresh = true;
    }
    if (vm.info.status === "paused") {
      await vm.resume();
    }
    if (vm.info.status === "stopped") {
      await this.#client.exec(`start ${name}`);
      await vm.waitUntilReady();
    }

    const wsRes = await vm.ssh(MAKE_WORKSPACE);
    if (wsRes.exitCode !== 0) {
      throw new Error(`Failed to prepare /workspace on ${vm.name}: ${wsRes.stderr || wsRes.stdout || `exit ${wsRes.exitCode}`}`);
    }
    const rawRoot = (wsRes.stdout ?? "").trim().split(/\r?\n/).at(-1)?.trim();
    const workspaceRoot = rawRoot?.startsWith("/") ? rawRoot : "/workspace";
    computer.workspaceRoot = workspaceRoot;

    await this.#ensureToolchain(vm);
    await this.#ensureEgressGuardrail(vm);
    const { gateSecret, vmToken } = await this.#ensurePiEnvGateway(ownerId, vm, forceRefresh);

    const baseUrl = vm.httpsUrl?.trim() || `https://${vm.name}.exe.xyz`;
    return {
      ownerId,
      vm,
      vmName: vm.name,
      baseUrl,
      workspaceRoot,
      vmToken,
      gateSecret,
      fresh,
      reclaimed,
    };
  }

  async #ensureToolchain(vm: VM): Promise<void> {
    const probe = await vm.ssh(TOOLCHAIN_PROBE_CMD);
    if (probe.exitCode !== 0) {
      throw new Error(`Toolchain self-check failed on ${vm.name}: ${probe.stderr || probe.stdout || `exit ${probe.exitCode}`}`);
    }
    const state = (probe.stdout ?? "").trim().split(/\r?\n/).at(-1)?.trim();
    if (state === "ready") return;
    if (state === "present") {
      const stamped = await vm.ssh(MARK_TOOLCHAIN_READY_CMD);
      if (stamped.exitCode !== 0) {
        throw new Error(`Failed to record toolchain ready marker on ${vm.name}: ${stamped.stderr || stamped.stdout}`);
      }
      return;
    }

    const canToggleEgress = typeof vm.egress === "function";
    let openedForInstall = false;
    if (this.#egressMode === "restricted" && canToggleEgress) {
      await vm.egress("all");
      openedForInstall = true;
    }
    try {
      const installed = await vm.ssh(INSTALL_TOOLCHAIN_CMD);
      if (installed.exitCode !== 0) {
        throw new Error(
          `Failed to install required PDF/rendering toolchain on ${vm.name}: ${installed.stderr || installed.stdout || `exit ${installed.exitCode}`}`,
        );
      }
    } finally {
      if (openedForInstall && canToggleEgress) {
        await vm.egress("integrations");
      }
    }
  }

  async #ensureEgressGuardrail(vm: VM): Promise<void> {
    const check = await vm.ssh(
      `if [ -x ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)} ] && grep -q -- '--vm' ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)}; then echo present; else echo missing; fi`,
    );
    if (check.exitCode !== 0) {
      throw new Error(`Failed to inspect egress guardrail script on ${vm.name}: ${check.stderr || check.stdout}`);
    }
    if ((check.stdout ?? "").trim() !== "present") {
      const scriptSource = readFileSync(resolveLocalEgressScript(), "utf8");
      const tmpScript = `/tmp/.demos-restrict-egress-${randomBytes(6).toString("hex")}.sh`;
      await vm.writeFile(tmpScript, scriptSource, { mode: 0o755 });
      const installRes = await vm.ssh(
        `(mkdir -p /usr/local/bin 2>/dev/null && mv -f ${shellQuote(tmpScript)} ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)} && chmod 0755 ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)}) || ` +
          `(sudo -n mkdir -p /usr/local/bin && sudo -n mv -f ${shellQuote(tmpScript)} ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)} && sudo -n chmod 0755 ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)})`,
      );
      if (installRes.exitCode !== 0) {
        throw new Error(`Failed to install ${EGRESS_SCRIPT_REMOTE_PATH} on ${vm.name}: ${installRes.stderr || installRes.stdout}`);
      }
    }

    const modeFlags = this.#egressMode === "open" ? "--vm --allow-public" : "--vm";
    const applyRes = await vm.ssh(
      `if [ "$(id -u)" -eq 0 ]; then ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)} ${modeFlags}; else sudo -n ${shellQuote(EGRESS_SCRIPT_REMOTE_PATH)} ${modeFlags}; fi`,
    );
    if (applyRes.exitCode !== 0) {
      throw new Error(
        `Failed to apply egress guardrail on ${vm.name}: ${applyRes.stderr || applyRes.stdout || `exit ${applyRes.exitCode}`}`,
      );
    }

    const wantedPolicy = this.#egressMode === "open" ? "all" : "integrations";
    if (typeof vm.egress === "function" && vm.info.egressPolicy !== wantedPolicy) {
      await vm.egress(wantedPolicy);
    }
  }

  async #ensurePiEnvGateway(ownerId: string, vm: VM, forceRefresh: boolean): Promise<{ gateSecret: string; vmToken: string }> {
    const probeArch = await vm.ssh('uname -m && printf "%s\\n" "$HOME"');
    if (probeArch.exitCode !== 0) {
      throw new Error(`Failed to inspect architecture on ${vm.name}: ${probeArch.stderr || probeArch.stdout}`);
    }
    const [rawMachine = "x86_64", rawHome = "/home/exedev"] = (probeArch.stdout ?? "").trim().split(/\r?\n/);
    const arch = rawMachine.includes("aarch64") || rawMachine.includes("arm64") ? "arm64" : "x64";
    const home = rawHome.trim() || "/home/exedev";

    const daemonPkg = getPackagedLinuxDaemon(arch);
    const binSha = daemonPkg.binSha;
    const remoteTools = posix.join(home, ".local/share/pi/tools");
    const remoteBin = posix.join(remoteTools, `pi-env-${binSha.slice(0, 32)}`);

    const daemonCheck = await vm.ssh(
      `if [ -x ${shellQuote(remoteBin)} ]; then echo ${shellQuote(remoteBin)}; ` +
        `elif [ -x /usr/local/bin/pi-env ] && [ "$(sha256sum /usr/local/bin/pi-env 2>/dev/null | awk '{print $1}')" = ${shellQuote(binSha)} ]; then echo /usr/local/bin/pi-env; ` +
        `else echo missing; fi`,
    );
    if (daemonCheck.exitCode !== 0) {
      throw new Error(`Failed to verify pi-env binary on ${vm.name}: ${daemonCheck.stderr || daemonCheck.stdout}`);
    }
    let daemonPath = (daemonCheck.stdout ?? "").trim().split(/\r?\n/).at(-1)?.trim() || "missing";
    if (daemonPath === "missing") {
      const gz = daemonPkg.gzipped();
      const tmpGz = `${remoteBin}.${randomBytes(4).toString("hex")}.gz`;
      await vm.writeFile(tmpGz, gz);
      const installBin = await vm.ssh(
        `mkdir -p ${shellQuote(remoteTools)} && chmod 700 ${shellQuote(remoteTools)} && ` +
          `gunzip -c ${shellQuote(tmpGz)} > ${shellQuote(`${remoteBin}.tmp`)} && rm -f ${shellQuote(tmpGz)} && ` +
          `chmod 700 ${shellQuote(`${remoteBin}.tmp`)} && mv -f ${shellQuote(`${remoteBin}.tmp`)} ${shellQuote(remoteBin)} && ` +
          `for old in ${shellQuote(remoteTools)}/pi-env-*; do [ "$old" = ${shellQuote(remoteBin)} ] || rm -f "$old"; done`,
      );
      if (installBin.exitCode !== 0) {
        throw new Error(`Failed to deploy pi-env daemon binary on ${vm.name}: ${installBin.stderr || installBin.stdout}`);
      }
      daemonPath = remoteBin;
    }

    const persisted = this.#readAuth(ownerId);
    const sameVm = persisted?.vm_name === vm.name;
    const gateSecret = !forceRefresh && sameVm && persisted.gate_secret ? persisted.gate_secret : randomBytes(24).toString("hex");
    const gateDir = posix.join(home, ".local/share/pi");
    const gateScript = posix.join(gateDir, "pi-env-gate.py");
    const gatePidFile = posix.join(gateDir, "pi-env-gate.pid");
    const expectedHealthTag = createHash("sha256").update(gateSecret).digest("hex").slice(0, 16);

    const gateHealthy = forceRefresh
      ? { exitCode: 1, stdout: "", stderr: "" }
      : await vm.ssh(`curl -fsS -H ${shellQuote(`X-Pi-Env-Auth: ${gateSecret}`)} http://127.0.0.1:${PI_ENV_GATE_PORT}/healthz`);

    if (gateHealthy.exitCode !== 0 || (gateHealthy.stdout ?? "").trim() !== expectedHealthTag) {
      await vm.writeFile(gateScript, PI_ENV_GATEWAY_PY, { mode: 0o700 });
      const started = await vm.ssh(
        `mkdir -p ${shellQuote(gateDir)} && ` +
          `PI_ENV_GATE_SECRET=${shellQuote(gateSecret)} PI_ENV_DAEMON_BIN=${shellQuote(daemonPath)} ` +
          `PI_ENV_GATE_PORT=${PI_ENV_GATE_PORT} PI_ENV_GATE_PID=${shellQuote(gatePidFile)} ` +
          `python3 ${shellQuote(gateScript)} --daemon`,
      );
      if (started.exitCode !== 0) {
        throw new Error(`Failed to launch pi-env gateway on ${vm.name}: ${started.stderr || started.stdout || `exit ${started.exitCode}`}`);
      }
      if (typeof vm.sharePort === "function") {
        await vm.sharePort(String(PI_ENV_GATE_PORT));
      }
    }

    const now = Date.now();
    const tokenLabel = `demos-pienv-${vm.name}`;
    let vmToken =
      !forceRefresh && sameVm && persisted.vm_token && (persisted.vm_token_expires_at ?? 0) > now + TOKEN_RENEW_MARGIN_MS
        ? persisted.vm_token
        : undefined;
    let vmTokenExpiresAt = persisted?.vm_token_expires_at ?? undefined;

    if (!vmToken) {
      if (typeof this.#client.sshKeyRemove === "function") {
        try {
          await this.#client.sshKeyRemove(tokenLabel);
        } catch (error) {
          const isMissing =
            error instanceof ExeAPIError && (error.status === 404 || /not found|no such|does not exist/i.test(error.message));
          if (!isMissing) throw error;
        }
      }
      const generated = (await this.#client.sshKeyGenerateApiKey({
        vm: vm.name,
        label: tokenLabel,
        exp: "30d",
      })) as { token?: string; expires_at?: string };
      if (!generated?.token) {
        throw new Error(`Failed to mint VM-scoped API token for ${vm.name}`);
      }
      vmToken = generated.token;
      const parsedExp = generated.expires_at ? Date.parse(generated.expires_at) : Number.NaN;
      vmTokenExpiresAt = Number.isFinite(parsedExp) ? parsedExp : now + 29 * 24 * 60 * 60 * 1000;
    }

    this.#saveAuth({
      ownerId,
      vmName: vm.name,
      gateSecret,
      vmToken,
      vmTokenLabel: tokenLabel,
      vmTokenExpiresAt: vmTokenExpiresAt ?? null,
    });

    return { gateSecret, vmToken };
  }

  #readAuth(ownerId: string): PersistedAuthRow | undefined {
    if (!this.#db.isOpen) return undefined;
    return this.#db
      .prepare("SELECT vm_name, gate_secret, vm_token, vm_token_label, vm_token_expires_at FROM demos_computer_auth WHERE owner_id = ?")
      .get(ownerId) as PersistedAuthRow | undefined;
  }

  #saveAuth(row: {
    readonly ownerId: string;
    readonly vmName: string;
    readonly gateSecret: string;
    readonly vmToken: string;
    readonly vmTokenLabel: string;
    readonly vmTokenExpiresAt: number | null;
  }): void {
    if (!this.#db.isOpen) return;
    this.#db
      .prepare(
        `INSERT INTO demos_computer_auth (owner_id, vm_name, gate_secret, vm_token, vm_token_label, vm_token_expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET
           vm_name = excluded.vm_name,
           gate_secret = excluded.gate_secret,
           vm_token = excluded.vm_token,
           vm_token_label = excluded.vm_token_label,
           vm_token_expires_at = excluded.vm_token_expires_at,
           updated_at = excluded.updated_at`,
      )
      .run(row.ownerId, row.vmName, row.gateSecret, row.vmToken, row.vmTokenLabel, row.vmTokenExpiresAt, Date.now());
  }

  #make(name: string): Promise<VM> {
    const { pool, baseVm } = this.#options;
    const place = { name, pool, egress: this.#egressMode === "open" ? "all" : "integrations" } as const;
    return baseVm ? this.#client.vm(baseVm).cp(place) : this.#client.new({ ...place, "no-email": true });
  }

  async #find(name: string): Promise<VM | undefined> {
    try {
      return await this.#client.vm(name).refresh();
    } catch (error) {
      if (error instanceof ExeAPIError && error.status === 404) return undefined;
      throw error;
    }
  }

  #pauseWhenIdle(ownerId: string, computer: Computer): void {
    if (this.#closed) return;
    clearTimeout(computer.idle);
    computer.idle = setTimeout(() => {
      computer.pausing = this.#pause(ownerId, computer).then((paused) => {
        if (!paused && computer.uses === 0) this.#pauseWhenIdle(ownerId, computer);
      });
    }, IDLE_MS);
    computer.idle.unref();
  }

  async #pause(ownerId: string, computer: Computer): Promise<boolean> {
    const { endpoint: opening, pausing } = computer;
    delete computer.endpoint;
    delete computer.activeEndpoint;
    try {
      let openedEndpoint: CloudGatewayEndpoint | undefined;
      if (opening) {
        try {
          openedEndpoint = await opening;
        } catch {
          openedEndpoint = undefined;
        }
      }
      await pausing;
      const vm = computer.name ? await this.#find(computer.name) : undefined;
      if (vm && vm.info.status === "running") {
        const workspaceRoot = openedEndpoint?.workspaceRoot ?? computer.workspaceRoot ?? "/workspace";
        for (const hook of this.#beforePauseHooks) {
          try {
            await hook(ownerId, vm, workspaceRoot);
          } catch {}
        }
        for (const hook of this.#onPauseHooks) {
          hook(ownerId);
        }
        await vm.pause();
      } else {
        for (const hook of this.#onPauseHooks) {
          hook(ownerId);
        }
      }
      if (this.#db.isOpen) this.#db.prepare("UPDATE demos_computers SET awake = 0 WHERE owner_id = ?").run(ownerId);
      return true;
    } catch {
      return false;
    }
  }
}
