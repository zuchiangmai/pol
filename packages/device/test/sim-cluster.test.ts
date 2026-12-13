import { query as hostQuery } from "@pol/host";
import { recordCid } from "@pol/zu";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSimCluster,
  disposeActiveSimClusters,
  runClusterSimulation,
  SIM_PERSONAL_TYPE,
  SIM_PUBLIC_TYPE,
  SimRng,
} from "./sim-cluster.ts";

afterEach(async () => {
  await disposeActiveSimClusters();
  vi.unstubAllGlobals();
});

describe("multi-peer deterministic sync chaos simulation", () => {
  it("replays identical operation traces, fault telemetry, and final state digests for the same seed", async () => {
    const rngA = new SimRng(2026);
    const rngB = new SimRng(2026);
    const rngC = new SimRng(2027);

    const seqA = Array.from({ length: 12 }, () => rngA.below(1_000));
    const seqB = Array.from({ length: 12 }, () => rngB.below(1_000));
    const seqC = Array.from({ length: 12 }, () => rngC.below(1_000));
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    expect(rngA.shuffle(["k1", "k2", "k3", "k4"])).toEqual(rngB.shuffle(["k1", "k2", "k3", "k4"]));

    const run1 = await runClusterSimulation({ seed: 2026, steps: 18 });
    const run2 = await runClusterSimulation({ seed: 2026, steps: 18 });

    expect(run1.cityDid).toBe(run2.cityDid);
    expect(run1.aliceDid).toBe(run2.aliceDid);
    expect(run1.bobDid).toBe(run2.bobDid);
    expect(run1.trace).toEqual(run2.trace);
    expect(run1.telemetry).toEqual(run2.telemetry);
    expect(run1.publicBoard).toEqual(run2.publicBoard);
    expect(run1.alicePersonalNotes).toEqual(run2.alicePersonalNotes);
    expect(run1.hostPublicCids).toEqual(run2.hostPublicCids);
    expect(run1.stateDigest).toBe(run2.stateDigest);
  });

  it("replays concurrent pack verification and reconciliation with four devices on the same logical clock", async () => {
    const schedule = { seed: 20678127, peerCount: 4, steps: 50 };
    const first = await runClusterSimulation(schedule);
    expect(first.telemetry.reorderedDeliveries).toBeGreaterThan(0);
    expect(first.telemetry.offlineBlocks).toBeGreaterThan(0);
    expect(first.telemetry.injected502s).toBeGreaterThan(0);
    expect(await runClusterSimulation(schedule)).toEqual(first);
  });

  it("converges cleanly across 12 distinct chaos seeds with partitions, 502 failpoints, jitter, conflicts, and tombstones", async () => {
    const startedAt = Date.now();
    let totalRequests = 0;
    let totalOfflineBlocks = 0;
    let totalInjected502s = 0;
    let totalReordered = 0;
    const digests = new Set<string>();

    for (let seed = 1; seed <= 12; seed++) {
      const report = await runClusterSimulation({ seed, steps: 22 });
      totalRequests += report.telemetry.requests;
      totalOfflineBlocks += report.telemetry.offlineBlocks;
      totalInjected502s += report.telemetry.injected502s;
      totalReordered += report.telemetry.reorderedDeliveries;
      digests.add(report.stateDigest);
      expect(report.rounds, `seed=${seed}`).toBeGreaterThanOrEqual(1);
      expect(
        report.publicBoard.every((item) => item.pending === false),
        `seed=${seed}`,
      ).toBe(true);
      expect(
        report.alicePersonalNotes.every((item) => item.pending === false),
        `seed=${seed}`,
      ).toBe(true);
    }

    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeLessThan(15_000);
    expect(digests.size).toBe(12);
    expect(totalRequests).toBeGreaterThan(0);
    expect(totalOfflineBlocks).toBeGreaterThan(0);
    expect(totalInjected502s).toBeGreaterThan(0);
    expect(totalReordered).toBeGreaterThan(0);
  }, 20_000);

  it("resolves simultaneous offline dual-device conflicts & tombstones alongside a 50%-502 third peer with zero data loss", async () => {
    const cluster = await createSimCluster({ seed: 909, peerCount: 3 });
    const [alice1, alice2, bob] = cluster.peers;
    if (!alice1 || !alice2 || !bob) {
      throw new Error("expected 3 peers");
    }

    expect(alice1.actorDid).toBe(cluster.aliceDid);
    expect(alice2.actorDid).toBe(cluster.aliceDid);
    expect(bob.actorDid).toBe(cluster.bobDid);
    expect(alice1.origin).not.toBe(alice2.origin);
    expect(alice2.origin).not.toBe(bob.origin);

    const seedPublicK2 = await alice1.putPublic("k2", "alice-initial-k2");
    const seedNoteN2 = await alice1.putPersonal("n2", "alice-initial-note-n2");
    await alice1.syncNow();
    await alice2.syncNow();
    await bob.syncNow();

    expect(alice2.publicBoard.getSnapshot().find((e) => e.path === `${cluster.aliceDid}/k2`)?.text).toBe("alice-initial-k2");
    expect(alice2.personalNotes.getSnapshot().find((e) => e.path === `${cluster.aliceDid}/n2`)?.text).toBe("alice-initial-note-n2");

    cluster.transport.setOnline(0, false);
    cluster.transport.setOnline(1, false);

    const a1K1 = await alice1.putPublic("k1", "alice-dev1-offline-k1");
    const a2K1 = await alice2.putPublic("k1", "alice-dev2-offline-k1");

    const a1K2Edit = await alice1.putPublic("k2", "alice-dev1-offline-k2-edit");
    const a2K2Tomb = await alice2.retractPublic("k2");

    const a1N1 = await alice1.putPersonal("n1", "alice-dev1-note-n1");
    const a2N1 = await alice2.putPersonal("n1", "alice-dev2-note-n1");
    const a1N2Edit = await alice1.putPersonal("n2", "alice-dev1-note-n2-edit");
    const a2N2Tomb = await alice2.retractPersonal("n2");

    expect(alice1.ctx.sync.status().pending).toBe(4);
    expect(alice2.ctx.sync.status().pending).toBe(4);

    cluster.transport.setDropRate(2, 50);
    cluster.transport.setJitterTicks(2, 3);
    cluster.transport.setJitterTicks(0, 2);

    const bobWrites = [
      await bob.putPublic("k1", "bob-flaky-k1-v1"),
      await bob.putPublic("k2", "bob-flaky-k2"),
      await bob.putPublic("k3", "bob-flaky-k3"),
      await bob.putPublic("k1", "bob-flaky-k1-v2"),
      await bob.putPersonal("b1", "bob-private-note"),
    ];

    for (let attempt = 0; attempt < 4; attempt++) {
      await Promise.all([alice1.syncNow(), bob.syncNow()]);
    }

    expect(cluster.transport.telemetry.offlineBlocks).toBeGreaterThan(0);
    expect(cluster.transport.telemetry.injected502s).toBeGreaterThan(0);

    const report = await cluster.healAndConverge();

    expect(report.publicBoard.find((e) => e.path === `${cluster.aliceDid}/k1`)?.text).toBe("alice-dev2-offline-k1");
    expect(report.publicBoard.find((e) => e.path === `${cluster.aliceDid}/k2`)).toBeUndefined();
    expect(report.publicBoard.find((e) => e.path === `${cluster.bobDid}/k1`)?.text).toBe("bob-flaky-k1-v2");
    expect(report.publicBoard.find((e) => e.path === `${cluster.bobDid}/k2`)?.text).toBe("bob-flaky-k2");
    expect(report.publicBoard.find((e) => e.path === `${cluster.bobDid}/k3`)?.text).toBe("bob-flaky-k3");

    expect(alice1.publicBoard.getSnapshot()).toEqual(report.publicBoard);
    expect(alice2.publicBoard.getSnapshot()).toEqual(report.publicBoard);
    expect(bob.publicBoard.getSnapshot()).toEqual(report.publicBoard);

    expect(report.alicePersonalNotes.find((e) => e.path === `${cluster.aliceDid}/n1`)?.text).toBe("alice-dev2-note-n1");
    expect(report.alicePersonalNotes.find((e) => e.path === `${cluster.aliceDid}/n2`)).toBeUndefined();
    expect(alice1.personalNotes.getSnapshot()).toEqual(alice2.personalNotes.getSnapshot());
    expect(bob.personalNotes.getSnapshot().map((e) => e.path)).toEqual([`${cluster.bobDid}/b1`]);

    const hostAllPublic = new Set(
      hostQuery(cluster.storage, { to: cluster.cityDid, type: SIM_PUBLIC_TYPE, all: true, n: 1_000 }, { maxN: 1_000 }).recs.map((h) =>
        recordCid(h).toString(),
      ),
    );
    for (const expectedCid of [
      seedPublicK2.cid,
      a1K1.cid,
      a2K1.cid,
      a1K2Edit.cid,
      a2K2Tomb.cid,
      ...bobWrites.filter((w) => w.type === SIM_PUBLIC_TYPE).map((w) => w.cid),
    ]) {
      expect(hostAllPublic.has(expectedCid), `missing public cid ${expectedCid}`).toBe(true);
    }

    const hostAlicePersonal = new Set(
      hostQuery(
        cluster.storage,
        { by: cluster.aliceDid, to: cluster.aliceDid, type: SIM_PERSONAL_TYPE, all: true, n: 1_000 },
        { maxN: 1_000 },
      ).recs.map((h) => recordCid(h).toString()),
    );
    for (const expectedCid of [seedNoteN2.cid, a1N1.cid, a2N1.cid, a1N2Edit.cid, a2N2Tomb.cid]) {
      expect(hostAlicePersonal.has(expectedCid), `missing personal cid ${expectedCid}`).toBe(true);
    }
  });
});
