import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { toHex, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import * as r2App from "../src/index.ts";
import type { PodcastR2Model, R2Transport } from "../src/model.ts";
import {
  decryptVaultBytes,
  decryptVaultSingleChunk,
  encryptVaultBytes,
  pingPodcastIndex,
  putR2Object,
  signS3PutRequest,
} from "../src/s3-crypto.ts";

const NOW = Date.UTC(2026, 10, 25, 9, 30, 0);

test("podcast-r2 model persists encrypted device-local config, validates https URLs, and rotates vault keys", async () => {
  const dev = start(r2App, {
    me: "did:zu:ada",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<PodcastR2Model>("podcast-r2");
  await dev.settle();

  const initial = model.sources.config.getSnapshot();
  expect(initial.vaultKeyHex).toHaveLength(64);
  expect(initial.encryptVault).toBe(true);

  await expect(
    unwrapOutcome(
      model.commands.configure.run({
        endpoint: "ftp://bad.example.com",
        region: "auto",
        bucket: "pod",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        publicBaseUrl: "https://pod.example.com",
        encryptVault: true,
      }),
    ),
  ).rejects.toThrow("Enter an endpoint URL that starts with https://.");

  await unwrapOutcome(
    model.commands.configure.run({
      endpoint: "https://acct.r2.cloudflarestorage.com/",
      region: "auto",
      bucket: "my-podcast",
      accessKeyId: "R2ACCESSKEY",
      secretAccessKey: "R2SECRETKEY",
      publicBaseUrl: "https://pod.example.com/",
      encryptVault: true,
    }),
  );
  const saved = model.sources.config.getSnapshot();
  expect(saved.endpoint).toBe("https://acct.r2.cloudflarestorage.com");
  expect(saved.publicBaseUrl).toBe("https://pod.example.com");
  expect(saved.vaultKeyHex).toBe(initial.vaultKeyHex);

  await unwrapOutcome(model.commands.markSynced.run({}));
  expect(model.sources.config.getSnapshot().lastSyncedAt).toBe(NOW);

  const rotated = (await unwrapOutcome(model.commands.rotateVaultKey.run({}))).vaultKeyHex;
  expect(rotated).toHaveLength(64);
  expect(rotated).not.toBe(initial.vaultKeyHex);
});

test("opens locally under a hung dead host (hangHost: true), persists config, rotates keys, and disposes cleanly", async () => {
  const dev = start(r2App, {
    me: "did:zu:ada",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PodcastR2Model>("podcast-r2");
  await dev.settle();

  const initial = model.sources.config.getSnapshot();
  expect(initial.vaultKeyHex).toHaveLength(64);

  const saved = await unwrapOutcome(
    model.commands.configure.run({
      endpoint: "https://acct.r2.cloudflarestorage.com",
      region: "auto",
      bucket: "offline-pod",
      accessKeyId: "AKIAOFFLINE",
      secretAccessKey: "SECRETOFFLINE",
      publicBaseUrl: "https://pod.offline.example",
      encryptVault: true,
    }),
  );
  expect(saved.bucket).toBe("offline-pod");
  expect(model.sources.config.getSnapshot().publicBaseUrl).toBe("https://pod.offline.example");

  const nextKey = (await unwrapOutcome(model.commands.rotateVaultKey.run({}))).vaultKeyHex;
  expect(nextKey).toHaveLength(64);
  expect(nextKey).not.toBe(initial.vaultKeyHex);

  await dev.dispose();
});

test("chunked AES-256-GCM vault encrypts across multiple chunks, supports O(1) single-chunk read, and rejects tampering", async () => {
  const keyHex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const chunkSize = 1024;
  const plain = new Uint8Array(3500);
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 31 + 7) & 0xff;

  const rng = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
  const encrypted = await encryptVaultBytes(plain, keyHex, chunkSize, rng);
  expect(encrypted.byteLength).toBe(24 + 3 * (12 + 1024 + 16) + (12 + 428 + 16));

  const webKey = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(keyHex.match(/../g)?.map((h) => Number.parseInt(h, 16)) ?? []),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const fileId = encrypted.subarray(8, 24);
  const aad0 = new Uint8Array(25);
  aad0.set(fileId, 0);
  const chunk0Iv = encrypted.slice(24, 24 + 12);
  const chunk0Body = encrypted.slice(24 + 12, 24 + 12 + chunkSize + 16);
  const webPlain0 = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: chunk0Iv, additionalData: aad0, tagLength: 128 }, webKey, chunk0Body),
  );
  expect(toHex(webPlain0)).toBe(toHex(plain.subarray(0, chunkSize)));

  const chunk2 = await decryptVaultSingleChunk(encrypted, keyHex, 2, chunkSize);
  expect(toHex(chunk2)).toBe(toHex(plain.subarray(2048, 3072)));

  const full = await decryptVaultBytes(encrypted, keyHex, chunkSize);
  expect(toHex(full)).toBe(toHex(plain));

  const truncated = encrypted.subarray(0, 24 + 3 * (12 + 1024 + 16));
  await expect(decryptVaultBytes(truncated, keyHex, chunkSize)).rejects.toThrow();

  const swapped = new Uint8Array(encrypted);
  const stride = 12 + chunkSize + 16;
  const c0 = encrypted.slice(24, 24 + stride);
  const c1 = encrypted.slice(24 + stride, 24 + 2 * stride);
  swapped.set(c1, 24);
  swapped.set(c0, 24 + stride);
  await expect(decryptVaultSingleChunk(swapped, keyHex, 0, chunkSize)).rejects.toThrow();
});

test("signS3PutRequest produces deterministic AWS SigV4 headers and putR2Object + pingPodcastIndex invoke fetch", async () => {
  const cfg = {
    endpoint: "https://acct123.r2.cloudflarestorage.com",
    region: "auto",
    bucket: "valley-pod",
    accessKeyId: "AKIAEXAMPLE123",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    publicBaseUrl: "https://pod.valley.org",
    encryptVault: true,
    vaultKeyHex: "aa".repeat(32),
  };
  const body = utf8('<rss version="2.0"></rss>');

  const s1 = await signS3PutRequest({
    config: cfg,
    objectKey: "feed.xml",
    contentType: "application/rss+xml; charset=utf-8",
    body,
    nowMs: Date.UTC(2026, 10, 25, 12, 0, 0),
  });
  const s2 = await signS3PutRequest({
    config: cfg,
    objectKey: "feed.xml",
    contentType: "application/rss+xml; charset=utf-8",
    body,
    nowMs: Date.UTC(2026, 10, 25, 12, 0, 0),
  });

  expect(s1.url).toBe("https://acct123.r2.cloudflarestorage.com/valley-pod/feed.xml");
  expect(s1.headers["x-amz-date"]).toBe("20261125T120000Z");
  expect(s1.headers.authorization).toContain("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123/20261125/auto/s3/aws4_request");
  expect(s1.headers.authorization).toBe(s2.headers.authorization);

  const calls: { url: string; method: string }[] = [];
  const fakeFetch: R2Transport = async (input, init) => {
    calls.push({ url: input, method: init?.method ?? "GET" });
    return { ok: true, status: 200 };
  };

  await putR2Object({
    config: cfg,
    objectKey: "feed.xml",
    contentType: "application/rss+xml",
    body,
    nowMs: Date.UTC(2026, 10, 25, 12, 0, 0),
    fetcher: fakeFetch,
  });
  const pingOk = await pingPodcastIndex("https://pod.valley.org/feed.xml", fakeFetch);
  expect(pingOk).toBe(true);
  expect(calls.map((c) => [c.method, c.url])).toEqual([
    ["PUT", "https://acct123.r2.cloudflarestorage.com/valley-pod/feed.xml"],
    ["GET", "https://api.podcastindex.org/api/1.0/hub/pubnotify?url=https%3A%2F%2Fpod.valley.org%2Ffeed.xml"],
  ]);
});
