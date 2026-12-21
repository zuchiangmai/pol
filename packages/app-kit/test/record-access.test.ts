import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  ARCHIVE_PRIVATE_RECORD_TYPES,
  canReadRecordAccess,
  RECORD_ACCESS,
  RECORD_ACCESS_POLICIES,
  resolveRecordAccess,
} from "../src/kinds/record-access.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD = "did:zu:dddddddddddddddddddddddd";
const isCoord = (did: string) => did === COORD;

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("record access policies", () => {
  test("enforces three-layer privacy for Archive records", () => {
    for (const type of ARCHIVE_PRIVATE_RECORD_TYPES) {
      const pub = resolveRecordAccess({ by: ALICE, type, body: { title: "Public doc" } });
      expect(pub.level).toBe(RECORD_ACCESS.PUBLIC);
      expect(pub.readers).toBe("public");
      expect(canReadRecordAccess(pub, BOB, isCoord)).toBe(true);

      const personalPrivate = resolveRecordAccess({ by: ALICE, type, city: CITY, body: { title: "Secret", private: true } });
      expect(personalPrivate.level).toBe(RECORD_ACCESS.PRIVATE);
      expect(personalPrivate.coordinatorAccess).toBe(false);
      expect(canReadRecordAccess(personalPrivate, ALICE, isCoord)).toBe(true);
      expect(canReadRecordAccess(personalPrivate, COORD, isCoord)).toBe(false);
      expect(canReadRecordAccess(personalPrivate, BOB, isCoord)).toBe(false);

      const eventPrivate = resolveRecordAccess({
        by: ALICE,
        type,
        city: CITY,
        body: { title: "Event transcript", private: true, event: `${COORD}~ev1` },
      });
      expect(eventPrivate.level).toBe(RECORD_ACCESS.COORDINATORS);
      expect(eventPrivate.coordinatorAccess).toBe(true);
      expect(canReadRecordAccess(eventPrivate, ALICE, isCoord)).toBe(true);
      expect(canReadRecordAccess(eventPrivate, COORD, isCoord)).toBe(true);
      expect(canReadRecordAccess(eventPrivate, BOB, isCoord)).toBe(false);

      const channelPrivate = resolveRecordAccess({
        by: ALICE,
        type,
        city: CITY,
        body: { title: "City collection draft", private: true },
        inSharedChannel: true,
      });
      expect(channelPrivate.level).toBe(RECORD_ACCESS.COORDINATORS);
      expect(canReadRecordAccess(channelPrivate, COORD, isCoord)).toBe(true);
      expect(canReadRecordAccess(channelPrivate, BOB, isCoord)).toBe(false);
    }
  });

  test("registers every non-public reach record type declared across market apps", () => {
    const marketDir = join(REPO_ROOT, "market");
    const nonPublicTypes: string[] = [];
    for (const app of readdirSync(marketDir)) {
      const typesPath = join(marketDir, app, "src/types.ts");
      let source: string;
      try {
        source = readFileSync(typesPath, "utf8");
      } catch {
        continue;
      }
      for (const match of source.matchAll(/type:\s*"([^"]+)"[^}]*reach:\s*"(self|device)"/gu)) {
        const recordType = match[1];
        if (recordType) nonPublicTypes.push(recordType);
      }
    }

    expect(nonPublicTypes.length).toBeGreaterThan(0);
    for (const recordType of nonPublicTypes) {
      expect(RECORD_ACCESS_POLICIES.has(recordType), `missing RECORD_ACCESS_POLICIES entry for ${recordType}`).toBe(true);
      const scope = resolveRecordAccess({ by: ALICE, type: recordType, body: {} });
      expect(scope.level, `${recordType} must not default to public`).toBe(RECORD_ACCESS.PRIVATE);
      expect(canReadRecordAccess(scope, ALICE, isCoord)).toBe(true);
      expect(canReadRecordAccess(scope, COORD, isCoord)).toBe(false);
      expect(canReadRecordAccess(scope, BOB, isCoord)).toBe(false);
    }
  });

  test("registers every app-kit record schema that defines a private boolean field", () => {
    const kindsDir = join(REPO_ROOT, "packages/app-kit/src/kinds");
    const privateSchemas: string[] = [];
    for (const file of readdirSync(kindsDir)) {
      if (!file.endsWith(".ts")) continue;
      const source = readFileSync(join(kindsDir, file), "utf8");
      const bodiesWithPrivate = new Set<string>();
      for (const match of source.matchAll(/const\s+(\w+)\s*=\s*s\.object\(\{\r?\n[\s\S]*?\r?\n\}\);/gu)) {
        const name = match[1];
        const block = match[0];
        if (name && /\bprivate:\s*s\.optional\(s\.boolean\(\)\)/u.test(block)) {
          bodiesWithPrivate.add(name);
        }
      }
      for (const match of source.matchAll(/record\(\s*"([^"]+)"\s*,\s*[^)]*\b(\w+)\b/gu)) {
        const recType = match[1];
        const schemaName = match[2];
        if (recType && schemaName && bodiesWithPrivate.has(schemaName)) {
          privateSchemas.push(recType);
        }
      }
    }

    expect(privateSchemas.sort()).toEqual([...ARCHIVE_PRIVATE_RECORD_TYPES].sort());
    for (const recType of privateSchemas) {
      expect(RECORD_ACCESS_POLICIES.has(recType)).toBe(true);
    }
  });
});
