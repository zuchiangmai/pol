import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ExeAPIError, type ExedevClient, exedev, type VM } from "@exedev/sdk";

const IDLE_MS = 5 * 60_000;
const MAKE_WORKSPACE =
  "test -w /workspace || mkdir -p /workspace 2>/dev/null && test -w /workspace || { sudo -n mkdir -p /workspace && sudo -n chown $(id -u):$(id -g) /workspace; }";

interface Computer {
  uses: number;
  name?: string;
  vm?: Promise<VM>;
  idle?: NodeJS.Timeout;
  pausing?: Promise<void>;
}

interface CloudComputersOptions {
  readonly token: string;
  readonly pool: string;
  readonly baseVm?: string | undefined;
}

export class CloudComputers {
  readonly #db: DatabaseSync;
  readonly #client: ExedevClient;
  readonly #options: CloudComputersOptions;
  readonly #computers = new Map<string, Computer>();
  #closed = false;

  constructor(db: DatabaseSync, options: CloudComputersOptions) {
    this.#db = db;
    this.#options = options;
    this.#client = exedev({ token: options.token });
    db.exec(`
      CREATE TABLE IF NOT EXISTS demos_computers (
        owner_id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        awake INTEGER NOT NULL
      ) STRICT;
    `);
    for (const row of db.prepare("SELECT owner_id, name FROM demos_computers WHERE awake = 1").all()) {
      const ownerId = String(row.owner_id);
      const computer = this.#of(ownerId);
      computer.name = String(row.name);
      this.#pauseWhenIdle(ownerId, computer);
    }
  }

  async use<T>(ownerId: string, work: (vm: VM) => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error("The cloud computers are closed.");
    const computer = this.#of(ownerId);
    clearTimeout(computer.idle);
    computer.uses += 1;
    computer.vm ??= this.#open(ownerId, computer);
    const vm = computer.vm;
    try {
      return await work(await vm);
    } catch (error) {
      if (computer.vm === vm) delete computer.vm;
      throw error;
    } finally {
      computer.uses -= 1;
      if (computer.uses === 0) this.#pauseWhenIdle(ownerId, computer);
    }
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

  async #open(ownerId: string, computer: Computer): Promise<VM> {
    await computer.pausing;
    const known = this.#db.prepare("SELECT name FROM demos_computers WHERE owner_id = ?").get(ownerId);
    const name = known ? String(known.name) : `demos-${randomBytes(8).toString("hex")}`;
    this.#db
      .prepare("INSERT INTO demos_computers (owner_id, name, awake) VALUES (?, ?, 1) ON CONFLICT(owner_id) DO UPDATE SET awake = 1")
      .run(ownerId, name);
    computer.name = name;
    const vm = (known && (await this.#find(name))) || (await this.#make(name));
    if (vm.info.status === "paused") await vm.resume();
    if (vm.info.status === "stopped") {
      await this.#client.exec(`start ${name}`);
      await vm.waitUntilReady();
    }
    await vm.ssh(MAKE_WORKSPACE);
    return vm;
  }

  #make(name: string): Promise<VM> {
    const { pool, baseVm } = this.#options;
    const place = { name, pool, egress: "all" } as const;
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
    computer.idle = setTimeout(() => {
      computer.pausing = this.#pause(ownerId, computer).then((paused) => {
        if (!paused && computer.uses === 0) this.#pauseWhenIdle(ownerId, computer);
      });
    }, IDLE_MS);
    computer.idle.unref();
  }

  async #pause(ownerId: string, computer: Computer): Promise<boolean> {
    const { vm: opening, pausing } = computer;
    delete computer.vm;
    try {
      await opening?.catch(() => undefined);
      await pausing;
      const vm = computer.name && (await this.#find(computer.name));
      if (vm && vm.info.status === "running") await vm.pause();
      if (this.#db.isOpen) this.#db.prepare("UPDATE demos_computers SET awake = 0 WHERE owner_id = ?").run(ownerId);
      return true;
    } catch {
      return false;
    }
  }
}
