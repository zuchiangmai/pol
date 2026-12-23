import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createViteServer, type ProxyOptions } from "vite";
import { expect, test } from "vitest";
import webConfig from "../vite.config.ts";

function listenEphemeral(server: ReturnType<typeof createHttpServer>): Promise<number> {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (typeof addr === "object" && addr !== null) resolve(addr.port);
      else reject(new Error("failed to bind ephemeral port"));
    });
  });
}

test("Vite dev server serves /@vite/client, /@fs/*, and /@id/* locally while proxying /@<handle>/* to pol-garden/site", async () => {
  const proxiedPaths: string[] = [];
  const fakeHost = createHttpServer((req, res) => {
    proxiedPaths.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`garden:${req.url ?? ""}`);
  });
  const hostPort = await listenEphemeral(fakeHost);
  const hostTarget = `http://127.0.0.1:${hostPort}`;

  const rawProxy = webConfig.server?.proxy ?? {};
  const proxy: Record<string, string | ProxyOptions> = Object.fromEntries(
    Object.entries(rawProxy).map(([key, val]) => [
      key,
      typeof val === "object" && val !== null ? { ...val, target: hostTarget } : hostTarget,
    ]),
  );

  const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), "pol-vite-proxy-test-")));
  const fsProbeFile = join(tempRoot, "probe.ts");
  writeFileSync(fsProbeFile, "export const probe = 42;\n");

  let vite: Awaited<ReturnType<typeof createViteServer>> | undefined;
  try {
    vite = await createViteServer({
      configFile: false,
      root: tempRoot,
      cacheDir: join(tempRoot, ".vite"),
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true, entries: [] },
      plugins: [
        {
          name: "test-virtual-id",
          resolveId: (id) => (id === "virtual:test-id-probe" ? "\0virtual:test-id-probe" : null),
          load: (id) => (id === "\0virtual:test-id-probe" ? "export const ok = true;\n" : null),
        },
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        hmr: false,
        fs: { allow: [tempRoot] },
        proxy,
      },
    });
    await vite.listen();
    const addr = vite.httpServer?.address();
    if (typeof addr !== "object" || addr === null) throw new Error("Vite server has no address");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const viteClientRes = await fetch(`${baseUrl}/@vite/client`);
    expect(viteClientRes.status).toBe(200);
    expect(await viteClientRes.text()).toContain("createHotContext");

    const viteFsRes = await fetch(`${baseUrl}/@fs${fsProbeFile}`);
    expect(viteFsRes.status).toBe(200);
    expect(await viteFsRes.text()).toContain("probe = 42");

    const viteIdRes = await fetch(`${baseUrl}/@id/__x00__virtual:test-id-probe`);
    expect(viteIdRes.status).toBe(200);
    expect(await viteIdRes.text()).toContain("ok = true");

    expect(proxiedPaths).toEqual([]);

    const linHomeRes = await fetch(`${baseUrl}/@lin`);
    expect(linHomeRes.status).toBe(200);
    expect(await linHomeRes.text()).toBe("garden:/.well-known/pol-garden/site/lin");

    const linPostRes = await fetch(`${baseUrl}/@lin/walking-home?lang=zh-Hans`);
    expect(linPostRes.status).toBe(200);
    expect(await linPostRes.text()).toBe("garden:/.well-known/pol-garden/site/lin/walking-home?lang=zh-Hans");

    const fsPrefixHandleRes = await fetch(`${baseUrl}/@fs-notes/about`);
    expect(fsPrefixHandleRes.status).toBe(200);
    expect(await fsPrefixHandleRes.text()).toBe("garden:/.well-known/pol-garden/site/fs-notes/about");
  } finally {
    await vite?.close();
    rmSync(tempRoot, { recursive: true, force: true });
    await new Promise<void>((resolve) => fakeHost.close(() => resolve()));
  }
});
