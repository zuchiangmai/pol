// Stands in for the preview as it answers from outside (see sudo, beside it):
// nginx in front of the live release, with the rules of
// deploy/polis.exe.xyz/nginx.conf that the release smoke check asks about, and
// the host behind /.well-known/. It serves <machine root>/srv/pol/site,
// following the link at each request, so it answers from whichever release is
// live at that moment.
//
//   node scripts/preview-machine/site.ts <machine root> <port file> [<host url>]
//       listens on a free port of 127.0.0.1 and writes the port to <port file>.
//       With <host url>, /.well-known/ is handed to that host, and a host that
//       is not listening is a 502, as it is behind nginx. Without, a host that
//       serves a city answers there, and that city's DID document is at
//       /directory/<did>: http://127.0.0.1:<port>/directory is its directory.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";

/** What answers below /.well-known/: the host, or what stands for it. */
export type Host = (req: IncomingMessage, res: ServerResponse) => void;

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".json": "application/json",
  ".css": "text/css",
};

function send(res: ServerResponse, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, headers).end(body);
}

/** The city a stand-in host serves, and its document in the stand-in directory. */
export const CITY = "did:zu:the-stand-in-city";

/** A host that serves its city, and the directory that resolves it (under /directory/). */
export const healthy: Host = (req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/.well-known/zu-svc") return send(res, 200, "{}", { "content-type": "application/json" });
  if (path === "/.well-known/pol-city") {
    return send(res, 200, JSON.stringify({ did: CITY, name: "stand-in" }), { "content-type": "application/json" });
  }
  send(res, 404, "not found");
};

/** A real host at `url`, as nginx hands requests to it. */
export function proxied(url: string): Host {
  return (req, res) => {
    fetch(`${url}${req.url ?? "/"}`, { method: req.method ?? "GET", signal: AbortSignal.timeout(30_000) }).then(
      async (answer) => {
        const body = Buffer.from(await answer.arrayBuffer());
        send(res, answer.status, body, { "content-type": answer.headers.get("content-type") ?? "application/octet-stream" });
      },
      () => send(res, 502, "bad gateway"),
    );
  };
}

/** The site of the machine at `root`, with `host` behind /.well-known/. Not listening yet. */
export function site(root: string, host: Host): Server {
  return createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
    if (path.startsWith("/.well-known/")) return host(req, res);
    if (path.startsWith("/directory/")) {
      const did = path.slice("/directory/".length);
      if (did !== CITY) return send(res, 404, "not found");
      return send(res, 200, JSON.stringify({ id: did, service: [{ id: "#pol", type: "city" }] }), { "content-type": "application/json" });
    }
    const dir = join(root, "srv/pol/site");
    const file = join(dir, normalize(path));
    const isFile = file.startsWith(dir) && existsSync(file) && statSync(file).isFile();
    const type = (name: string) => ({ "content-type": TYPES[extname(name)] ?? "application/octet-stream" });
    // location /assets/: a missing file is a 404, never the page; a file there is kept for good.
    if (path.startsWith("/assets/")) {
      if (!isFile) return send(res, 404, "not found");
      return send(res, 200, readFileSync(file), { ...type(file), "cache-control": "public, max-age=31536000, immutable" });
    }
    // location = /version.json: a release built without one answers 404, not the page.
    if (path === "/version.json" && !isFile) return send(res, 404, "not found", { "cache-control": "no-cache" });
    // location /: every other path is the file, or the page.
    const answer = isFile ? file : join(dir, "index.html");
    if (!existsSync(answer)) return send(res, 404, "not found");
    send(res, 200, readFileSync(answer), { ...type(answer), "cache-control": "no-cache" });
  });
}

/** Listens on a free port of 127.0.0.1; the origin it answers at. */
export function listening(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("the stand-in site is not listening on a port");
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

/**
 * This file started as a process of its own, for the machine at `root`, with
 * the host that serves a city; returns once it listens. For a proof that runs
 * install.sh with spawnSync and so cannot answer from its own process.
 */
export function started(root: string, portFile: string): { readonly origin: string; stop(): void } {
  const child = spawn(process.execPath, [import.meta.filename, root, portFile], { stdio: "ignore" });
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let waited = 0; !existsSync(portFile); waited += 10) {
    if (waited > 20_000) {
      child.kill();
      throw new Error("the stand-in site did not start");
    }
    Atomics.wait(pause, 0, 0, 10);
  }
  return { origin: `http://127.0.0.1:${readFileSync(portFile, "utf8")}`, stop: () => void child.kill() };
}

if (import.meta.main) {
  const [root, portFile, hostUrl] = process.argv.slice(2);
  if (root === undefined || portFile === undefined) {
    console.error("usage: site.ts <machine root> <port file> [<host url>]");
    process.exit(2);
  }
  const origin = await listening(site(root, hostUrl === undefined ? healthy : proxied(hostUrl.replace(/\/$/, ""))));
  // Written beside, then renamed: whoever waits for the file reads a whole port.
  writeFileSync(`${portFile}.part`, new URL(origin).port);
  renameSync(`${portFile}.part`, portFile);
}
