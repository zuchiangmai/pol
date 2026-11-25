// Stands in for GitHub's REST API where the deploy job is proved
// (scripts/preview-deploy.test.ts, scripts/rehearse-preview-deploy.sh; see
// sudo, beside it): the two calls scripts/preview-job.ts forget makes, on a
// list of artifacts kept in memory, each the artifact of one CI run.
//
//   GET    /repos/<owner>/<repo>/actions/runs/<run>/artifacts?name=<name>
//   DELETE /repos/<owner>/<repo>/actions/artifacts/<id>
//
// Either answers 401 without a bearer token. Every request is noted, one line
// each (`GET <path>`, `DELETE <path>`), in the log file it is given.
//
//   node scripts/preview-machine/github.ts <port file> <log file> [--refuse] <run>:<artifact name>...
//       listens on a free port of 127.0.0.1 and writes the port to <port file>.
//       With --refuse, a DELETE answers 403, as for a token without actions: write.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

interface Artifact {
  readonly id: number;
  readonly name: string;
  readonly run: string;
}

function serve(log: string, refuse: boolean, given: readonly string[]): Promise<number> {
  let next = 1000;
  const artifacts: Artifact[] = given.map((item) => {
    const [run = "", ...name] = item.split(":");
    return { id: next++, name: name.join(":"), run };
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://stand-in");
    appendFileSync(log, `${req.method} ${url.pathname}${url.search}\n`);
    const answer = (status: number, body?: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" }).end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!/^Bearer \S+$/.test(req.headers.authorization ?? "")) return answer(401, { message: "Requires authentication" });
    const listed = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/artifacts$/);
    if (req.method === "GET" && listed) {
      const name = url.searchParams.get("name");
      const found = artifacts.filter((artifact) => artifact.run === listed[1] && (name === null || artifact.name === name));
      return answer(200, {
        total_count: found.length,
        artifacts: found.map(({ id, name, run }) => ({ id, name, expired: false, workflow_run: { id: Number(run) } })),
      });
    }
    const one = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/actions\/artifacts\/(\d+)$/);
    if (req.method === "DELETE" && one) {
      if (refuse) return answer(403, { message: "Resource not accessible by integration" });
      const at = artifacts.findIndex((artifact) => artifact.id === Number(one[1]));
      if (at < 0) return answer(404, { message: "Not Found" });
      artifacts.splice(at, 1);
      return answer(204);
    }
    answer(404, { message: "Not Found" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("the stand-in GitHub is not listening on a port");
      resolve(address.port);
    });
  });
}

/** This file started as a process of its own; returns once it listens. See site.ts for why a process. */
export function started(
  portFile: string,
  log: string,
  artifacts: readonly string[],
  refuse = false,
): { readonly api: string; stop(): void } {
  const args = [import.meta.filename, portFile, log, ...(refuse ? ["--refuse"] : []), ...artifacts];
  const child = spawn(process.execPath, args, { stdio: "ignore" });
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let waited = 0; !existsSync(portFile); waited += 10) {
    if (waited > 20_000) {
      child.kill();
      throw new Error("the stand-in GitHub did not start");
    }
    Atomics.wait(pause, 0, 0, 10);
  }
  return { api: `http://127.0.0.1:${readFileSync(portFile, "utf8")}`, stop: () => void child.kill() };
}

if (import.meta.main) {
  const [portFile, log, ...rest] = process.argv.slice(2);
  if (portFile === undefined || log === undefined) {
    console.error("usage: github.ts <port file> <log file> [--refuse] <run>:<artifact name>...");
    process.exit(2);
  }
  writeFileSync(log, "", { flag: "a" });
  const port = await serve(
    log,
    rest.includes("--refuse"),
    rest.filter((item) => item !== "--refuse"),
  );
  // Written beside, then renamed: whoever waits for the file reads a whole port.
  writeFileSync(`${portFile}.part`, String(port));
  renameSync(`${portFile}.part`, portFile);
}
