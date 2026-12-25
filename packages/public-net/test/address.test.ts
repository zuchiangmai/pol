import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { checkUrl, isPublicAddress, PublicNetError, requestPinned, resolvePublicAddress } from "../src/index.ts";

const closing: (() => void)[] = [];

afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function localServer(answer: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

describe("public addresses", () => {
  it("leaves out private, loopback, link-local, shared, reserved and multicast ones", () => {
    const inside = ["0.0.0.0", "10.0.0.1", "100.100.1.1", "127.0.0.2", "169.254.169.254", "169.254.170.2", "172.16.0.1", "192.168.1.1"];
    const reserved = ["192.0.2.1", "198.18.0.1", "203.0.113.9", "224.0.0.1", "255.255.255.255"];
    const v6 = ["::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "fc00::1", "fe80::1", "2001:db8::1", "2002:7f00:1::"];
    for (const ip of [...inside, ...reserved, ...v6, "not an address"]) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"]) expect(isPublicAddress(ip), ip).toBe(true);
  });

  it("takes only http and https URLs", () => {
    expect(checkUrl("https://example.org/a")?.hostname).toBe("example.org");
    for (const text of ["ftp://example.org", "file:///etc/hosts", "example.org", ""]) expect(checkUrl(text), text).toBeUndefined();
  });

  it("refuses a host with any address inside, a local name, and one that does not resolve", async () => {
    const lookup = (addresses: readonly string[]) => async () => addresses.map((address) => ({ address, family: 4 }));
    await expect(resolvePublicAddress("example.org", lookup(["1.1.1.1"]))).resolves.toEqual({ address: "1.1.1.1", family: 4 });
    const refused = async (host: string, addresses: readonly string[] = ["1.1.1.1"]) =>
      await resolvePublicAddress(host, lookup(addresses)).then(
        () => "taken",
        (error: unknown) => (error instanceof PublicNetError ? error.reason : "other"),
      );
    expect(await refused("example.org", ["1.1.1.1", "10.0.0.1"])).toBe("blocked");
    expect(await refused("example.org", [])).toBe("blocked");
    for (const host of ["localhost", "localhost.", "a.localhost", "db.internal", "printer.local", "[::1]", "127.1.2.3"]) {
      expect(await refused(host), host).toBe("blocked");
    }
    await expect(resolvePublicAddress("example.org", () => Promise.reject(new Error("ENOTFOUND")))).rejects.toMatchObject({
      reason: "unresolved",
    });
  });
});

describe("a pinned request", () => {
  it("connects to the checked address, whatever the name resolves to, and does not follow a redirect", async () => {
    const seen: string[] = [];
    const port = await localServer((req, res) => {
      seen.push(`${req.method} ${req.headers.host} ${req.url}`);
      res.writeHead(302, { location: "http://127.0.0.1/inside" }).end("moved");
    });
    const answer = await requestPinned(
      new URL(`http://example.invalid:${port}/a`),
      { address: "127.0.0.1", family: 4 },
      { headers: {}, maxBytes: 1_000, timeoutMs: 5_000 },
    );
    expect(answer).toMatchObject({ status: 302, location: "http://127.0.0.1/inside" });
    expect(seen).toEqual([`GET example.invalid:${port} /a`]);
  });

  it("sends the method, headers and body, and cuts a long answer", async () => {
    const port = await localServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => res.end(`${req.method} ${req.headers["x-key"]} ${body} ${"x".repeat(5_000)}`));
    });
    const answer = await requestPinned(
      new URL(`http://example.invalid:${port}/`),
      { address: "127.0.0.1", family: 4 },
      { method: "POST", headers: { "x-key": "k" }, body: "hello", maxBytes: 20, timeoutMs: 5_000 },
    );
    expect(new TextDecoder().decode(answer.bytes)).toBe("POST k hello xxxxxxx");
  });

  it("ends at the total deadline, also while the answer trickles in", async () => {
    const port = await localServer((_req, res) => {
      const timer = setInterval(() => res.write("."), 20);
      res.on("close", () => clearInterval(timer));
    });
    await expect(
      requestPinned(
        new URL(`http://example.invalid:${port}/`),
        { address: "127.0.0.1", family: 4 },
        { headers: {}, maxBytes: 1_000_000, timeoutMs: 5_000, signal: AbortSignal.timeout(300) },
      ),
    ).rejects.toThrow();
  });
});
