/* makeTx：COMMIT / RELEASE 失败（磁盘满、OPFS 配额）以后，连接还能接着用。 */
import { describe, expect, it } from "vitest";
import { makeTx } from "../../../src/views/health/lib/health/db/engine.ts";

function rig(failOn: (sql: string, n: number) => boolean) {
  const log: string[] = [];
  let n = 0;
  const tx = makeTx((sql) => {
    n++;
    if (failOn(sql, n)) throw new Error(`disk full on ${sql}`);
    log.push(sql);
  });
  return { tx, log };
}

describe("makeTx", () => {
  it("commits and rolls back as before", () => {
    const { tx, log } = rig(() => false);
    tx(() => tx(() => 1));
    expect(log).toEqual(["BEGIN IMMEDIATE", "SAVEPOINT health_tx_1", "RELEASE health_tx_1", "COMMIT"]);
    expect(() =>
      tx(() =>
        tx(() => {
          throw new Error("x");
        }),
      ),
    ).toThrowError("x");
    expect(log.slice(4)).toEqual(["BEGIN IMMEDIATE", "SAVEPOINT health_tx_1", "ROLLBACK TO health_tx_1; RELEASE health_tx_1", "ROLLBACK"]);
  });

  it("a failing COMMIT rolls back, and the next transaction starts cleanly", () => {
    let failed = false;
    const { tx, log } = rig((sql) => {
      if (sql === "COMMIT" && !failed) {
        failed = true;
        return true;
      }
      return false;
    });
    expect(() => tx(() => 1)).toThrowError(/disk full/);
    expect(log).toEqual(["BEGIN IMMEDIATE", "ROLLBACK"]);
    expect(tx(() => 2)).toBe(2);
    expect(log.slice(2)).toEqual(["BEGIN IMMEDIATE", "COMMIT"]);
    expect(log.join("\n")).not.toContain("health_tx_-1");
  });

  it("a failing RELEASE of an inner savepoint is rolled back and the outer transaction can still finish", () => {
    let failed = false;
    const { tx, log } = rig((sql) => {
      if (sql.startsWith("RELEASE") && !failed) {
        failed = true;
        return true;
      }
      return false;
    });
    expect(() => tx(() => tx(() => 1))).toThrowError(/disk full/);
    expect(tx(() => 3)).toBe(3);
    expect(log.join("\n")).not.toContain("health_tx_-1");
    expect(log.at(-1)).toBe("COMMIT");
  });
});
