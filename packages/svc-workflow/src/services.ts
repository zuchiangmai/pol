import {
  type BoardAction,
  type BoardService,
  type BoardTask,
  CITY_FEED_AGENT,
  CITY_RECAP_AGENT,
  type ServiceReceipt,
  type ServiceRequest,
} from "@pol/contract/svc/workflow";
import type { CityRoster, CityWorkReceipt, CityWorkService } from "@pol/svc-city-mcp";
import { SvcFailure } from "@pol/svc-kit";
import { check, clean, cleanRequestId, hash, parseRequestId, required } from "./rules.ts";
import type { RegistryStore } from "./store.ts";

function isDedicatedEditorialAgent(id: string) {
  return id === CITY_RECAP_AGENT || id === CITY_FEED_AGENT;
}

interface Material {
  href: string;
  lang: string;
  title: string;
  version: string;
  complete: boolean;
}

type Step =
  | { kind: "done"; spentMicros?: number }
  | { kind: "progress"; summary?: string; spentMicros?: number }
  | { kind: "blocked"; spentMicros?: number }
  | { kind: "next"; prompt: string };

export interface ServiceDriver {
  id: string;
  name: string;
  request(href: string, language: string): Promise<Material | undefined>;
  enable(): void;
  refresh?(): void;
  current?(item: Material): boolean;
  manage(offer: (item: Material) => boolean): () => void;
  step(item: Material, answers: readonly string[], allowed: () => boolean, budgetMicros?: number): Promise<Step>;
}
interface Ports {
  city: string;
  store: RegistryStore;
  agents: CityWorkService;
  roster: CityRoster;
  services?: readonly ServiceDriver[];
  coordinators: () => string[];
  cityOpen?: () => boolean;
  now: () => number;
}

export interface Subscription {
  owner: string;
  job: string;
  ticket: string;
  task: string;
  fingerprint: string;
  language: string;
  withdrawn: boolean;
}
export interface Policy {
  service: BoardService;
  owner: string;
  managed: boolean;
}
export interface ServiceWork {
  task: BoardTask;
  item: Material;
  attempt?: string;
  revokedBeforeAdmission?: boolean;
  accepted: number;
  chargedMonth: number;
}

function month(at: number) {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

function current(id: string, name: string): Policy {
  return {
    owner: "",
    managed: false,
    service: { id, name, revision: 0, status: "unconfigured", agentId: "", budgetMicros: 0, monthlyMicros: 0, spent: 0, held: 0 },
  };
}

function matches(record: CityWorkReceipt, requestId: string, agent: string, city: string) {
  return (
    record.requestId === requestId &&
    record.agentId === agent &&
    record.city === city &&
    record.owner === city &&
    record.payer === city &&
    !record.bot
  );
}

export class CityServices {
  private readonly db: RegistryStore;
  private readonly drivers = new Map<string, ServiceDriver>();
  private readonly detach: (() => void)[] = [];
  private closed = false;

  private readonly ports: Ports;
  constructor(ports: Ports) {
    this.ports = ports;
    this.db = ports.store;
    for (const driver of ports.services ?? []) {
      this.drivers.set(driver.id, driver);
      if (this.policy(driver).managed) driver.enable();
      this.detach.push(
        driver.manage((item) => {
          if (this.closed) return true;
          const policy = this.policy(driver);
          if (!policy.managed) return false;
          if (!item.complete && this.active(policy)) return !!this.route(policy, item);
          return true;
        }),
      );
    }
  }

  private policy(driver: ServiceDriver) {
    return this.db.get("service", driver.id) ?? current(driver.id, driver.name);
  }
  private active(policy: Policy, settling = false) {
    return (
      !this.closed &&
      this.ports.cityOpen?.() !== false &&
      (policy.service.status === "active" || (settling && policy.service.status === "paused")) &&
      this.ports.coordinators().includes(policy.owner) &&
      !isDedicatedEditorialAgent(policy.service.agentId) &&
      this.ports.roster.get(policy.service.agentId)?.status === "active"
    );
  }

  snapshot() {
    return [...this.drivers.values()].map((driver) => {
      const policy = this.policy(driver);
      return { ...policy.service, ...this.db.serviceCost(driver.id, month(this.ports.now())) };
    });
  }

  directory() {
    return [...this.drivers.values()].flatMap((driver) => {
      const policy = this.policy(driver);
      if (!this.active(policy)) return [];
      return [{ id: driver.id, name: driver.name, agent: required(this.ports.roster.get(policy.service.agentId)).name }];
    });
  }

  change(me: string, input: BoardAction) {
    const { action, id, confirmed } = input;
    if (action === "cancelServiceTask") {
      const work = required(this.db.get("serviceWork", clean(id)));
      check(confirmed && Number(input.revision) === work.task.revision && ["queued", "running"].includes(work.task.status));
      this.terminate(work);
      return true;
    }
    if (!["saveService", "enableService", "pauseService", "resumeService", "revokeService"].includes(action)) return false;
    const driver = required(this.drivers.get(clean(id)));
    const policy = this.policy(driver);
    const s = policy.service;
    check(Number(input.revision) === s.revision, "Check the latest service settings.");
    if (action === "saveService") {
      check(["unconfigured", "draft", "revoked"].includes(s.status));
      const data = required(input.service);
      const budgetMicros = Number(data.budgetMicros),
        monthlyMicros = Number(data.monthlyMicros);
      check(
        Number.isSafeInteger(budgetMicros) && budgetMicros > 0 && Number.isSafeInteger(monthlyMicros) && monthlyMicros >= budgetMicros,
        "Check both spending limits.",
      );
      check(!isDedicatedEditorialAgent(data.agentId) && this.ports.roster.get(data.agentId)?.status === "active", "Choose an active Bot.");
      Object.assign(s, { agentId: data.agentId, budgetMicros, monthlyMicros, status: "draft" });
    } else if (action === "pauseService") {
      check(s.status === "active");
      s.status = "paused";
    } else if (action === "revokeService") {
      check(confirmed && ["paused", "active", "draft"].includes(s.status));
      s.status = "revoked";
      for (const work of this.db.serviceQueue(s.id)) {
        if (!work.attempt && !work.task.charges.length) work.revokedBeforeAdmission = true;
        this.terminate(work);
      }
    } else {
      check(confirmed && s.status === (action === "resumeService" ? "paused" : "draft"));
      check(this.ports.roster.get(s.agentId)?.status === "active");
      policy.owner = me;
      policy.managed = true;
      s.status = "active";
    }
    s.revision = Number(s.revision) + 1;
    this.db.put("service", s.id, policy);
    if (s.status === "active") driver.enable();
    return true;
  }

  private route(policy: Policy, item: Material) {
    const service = policy.service;
    const key = hash("service", this.ports.city, service.id, item.version, item.lang);
    let id = this.db.get("serviceRoute", key) ?? key;
    const found = this.db.get("serviceWork", id);
    if (found && !found.revokedBeforeAdmission) {
      if (item.complete && !found.attempt && !["completed", "terminated"].includes(found.task.status))
        this.save(found, "completed", "Already available");
      if (!item.complete && found.task.status === "completed")
        this.save(found, "needs_attention", "Check the missing delivery before requesting work again.");
      return id;
    }
    if (!item.complete && this.db.serviceFull(service.id)) return;
    if (found) id = hash(key, service.revision);
    const now = this.ports.now();
    const task: BoardTask = {
      id,
      ruleId: service.id,
      version: service.revision,
      revision: 1,
      title: item.title.slice(0, 180),
      status: item.complete ? "completed" : "queued",
      stage: item.lang,
      agentId: service.agentId,
      owner: policy.owner,
      materialId: item.version,
      summary: item.complete ? "Already available" : "Queued",
      href: item.href,
      roomId: "",
      createdAt: now,
      updatedAt: now,
      spent: 0,
      held: 0,
      pending: 0,
      charges: [],
      history: [],
      canReturn: false,
      canRetry: false,
    };
    this.db.put("serviceWork", id, { item, task, accepted: 0, chargedMonth: month(now) });
    if (found) this.db.put("serviceRoute", key, id);
    return id;
  }

  async commission(owner: string, input: ServiceRequest, job = "", live: () => boolean = () => true): Promise<ServiceReceipt> {
    const id = cleanRequestId(input.requestId);
    if (this.db.get("receipt", hash(owner, id)) !== undefined) {
      throw new SvcFailure("conflict", "The requestId was already used for another operation.");
    }
    const ticket = hash("receipt", this.ports.city, owner, id);
    const fingerprint = hash(input.service, input.href, input.language, job);
    const prior = this.db.get("subscription", ticket);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new SvcFailure("conflict", "The requestId was already used with different arguments.");
      }
      return this.receipt(prior);
    }
    const driver = required(this.drivers.get(input.service));
    const initial = this.policy(driver);
    check(this.active(initial), "This city service is unavailable.");
    const item = required(
      await driver.request(clean(input.href, 256), clean(input.language, 32)),
      "Choose a supported language and a public Replay.",
    );
    check(!this.closed && live());
    return this.db.atomic(() => {
      if (this.db.get("receipt", hash(owner, id)) !== undefined) {
        throw new SvcFailure("conflict", "The requestId was already used for another operation.");
      }
      const policy = this.policy(driver);
      check(initial.service.revision === policy.service.revision && this.active(policy));
      const existing = this.db.get("subscription", ticket);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new SvcFailure("conflict", "The requestId was already used with different arguments.");
        }
        return this.receipt(existing);
      }
      const task = required(this.route(policy, item), "The city work queue is full.");
      const sub = { owner, job, ticket, task, fingerprint, language: input.language, withdrawn: false };
      this.db.put("subscription", ticket, sub);
      return this.receipt(sub);
    });
  }
  findReceipt(owner: string, requestId: string): ServiceReceipt | undefined {
    const id = parseRequestId(requestId);
    if (!id) return undefined;
    const ticket = hash("receipt", this.ports.city, owner, id);
    const sub = this.db.get("subscription", ticket);
    if (!sub || sub.owner !== owner) return undefined;
    return this.receipt(sub);
  }

  private receipt(sub: Subscription): ServiceReceipt {
    const { task, item } = required(this.db.get("serviceWork", sub.task));
    const driver = this.drivers.get(task.ruleId);
    const visible = driver && driver.current?.(item) !== false;
    return {
      id: sub.ticket,
      service: task.ruleId,
      language: sub.language,
      job: sub.job,
      status: sub.withdrawn ? "withdrawn" : visible ? task.status : "unavailable",
      href: visible && !sub.withdrawn && task.status === "completed" ? task.href : "",
      updatedAt: task.updatedAt,
    };
  }
  progress(owner: string, filter: { id?: string; job?: string }) {
    if (filter.id !== undefined) {
      const sub = this.db.get("subscription", filter.id);
      return sub?.owner === owner && (filter.job === undefined || sub.job === filter.job) ? [this.receipt(sub)] : [];
    }
    return this.db.subscriptions(owner, filter.job).map((sub) => this.receipt(sub));
  }
  withdraw(owner: string, id: string) {
    const sub = this.db.get("subscription", id);
    if (!sub || sub.owner !== owner) throw new SvcFailure("deny");
    sub.withdrawn = true;
    this.db.put("subscription", id, sub);
    return this.receipt(sub);
  }

  private save(work: ServiceWork, status: string, message: string) {
    const t = work.task;
    if (t.summary !== message) t.history = [...t.history.slice(-19), message];
    t.summary = message;
    t.status = status;
    t.updatedAt = this.ports.now();
    t.revision = Number(t.revision) + 1;
    this.db.put("serviceWork", t.id, work);
  }
  private terminate(work: ServiceWork) {
    if (work.attempt) this.ports.agents.stop(work.attempt);
    this.save(work, "terminated", "Cancelled by a coordinator");
  }
  close() {
    this.closed = true;
    for (const off of this.detach) off();
  }

  private collect(work: ServiceWork) {
    const { task: t, attempt: id } = work;
    if (!id) return true;
    const r = this.ports.agents.get(id);
    if (!r || !matches(r, id, t.agentId, this.ports.city)) {
      if (t.status !== "needs_attention" && t.status !== "terminated" && t.status !== "completed")
        this.save(work, "needs_attention", "Check the missing receipt before continuing.");
      return false;
    }
    const charge = { agentId: t.agentId, job: r.job, spent: r.spent, held: r.held, pending: r.pending, tokens: r.tokens };
    const previous = t.charges[work.accepted];
    if (previous && previous.job !== charge.job) {
      if (t.status !== "needs_attention" && t.status !== "terminated" && t.status !== "completed")
        this.save(work, "needs_attention", "Check the original job.");
      return false;
    }
    const delta = r.spent - Number(previous?.spent ?? 0);
    const inFlight = ["queued", "running"].includes(r.state);
    const uncertain = !!(r.held || r.pending || r.unresolved);
    if (
      (inFlight || uncertain) &&
      previous &&
      JSON.stringify(previous) === JSON.stringify(charge) &&
      (inFlight || t.status === "needs_attention" || t.status === "terminated" || t.status === "completed")
    )
      return false;
    t.spent = Number(t.spent) + delta;
    t.held = r.held;
    t.pending = r.pending;
    t.charges[work.accepted] = charge;
    const paid = !inFlight && !uncertain;
    if (paid) delete work.attempt;
    this.db.atomic(() => {
      this.db.addCost(t.ruleId, work.chargedMonth, delta);
      if (t.status === "terminated" || t.status === "completed") this.save(work, t.status, t.summary);
      else if (inFlight) this.save(work, "running", "Waiting for the assigned Bot");
      else if (!paid || r.state !== "done" || !r.text.trim()) this.save(work, "needs_attention", "Check the result and billing receipt.");
      else {
        work.accepted++;
        this.save(work, "running", `Received batch ${work.accepted}`);
      }
    });
    return paid && (t.status === "running" || t.status === "completed");
  }

  private async advance(driver: ServiceDriver, policy: Policy, work: ServiceWork) {
    const { task: t, item } = work;
    const allowed = () => {
      if (this.closed) return false;
      const current = this.policy(driver);
      return (
        current.service.revision === policy.service.revision &&
        current.service.agentId === t.agentId &&
        this.active(current) &&
        this.db.get("serviceWork", t.id)?.task.revision === t.revision
      );
    };
    if (!allowed()) return;
    const answers: string[] = [];
    for (let i = 0; i < work.accepted; i++) {
      const requestId = hash(t.id, i);
      const receipt = this.ports.agents.get(requestId);
      if (
        !receipt ||
        !matches(receipt, requestId, t.agentId, this.ports.city) ||
        receipt.job !== t.charges[i]?.job ||
        receipt.state !== "done" ||
        receipt.held ||
        receipt.pending ||
        receipt.unresolved ||
        !receipt.text
      ) {
        this.save(work, "needs_attention", "Check the previous batch.");
        return;
      }
      answers.push(receipt.text);
    }
    const service = policy.service;
    const period = month(this.ports.now());
    const { spent, held } = this.db.serviceCost(service.id, period);
    const budgetMicros = Math.min(Number(service.budgetMicros) - Number(t.spent), Number(service.monthlyMicros) - spent - held);
    const step = await driver.step(item, answers, allowed, budgetMicros);
    if (!allowed()) return;
    const directSpent = "spentMicros" in step ? Math.max(0, Math.trunc(Number(step.spentMicros ?? 0))) : 0;
    const record = (status: string, message: string) => {
      if (directSpent > 0) {
        t.spent = Number(t.spent) + directSpent;
        this.db.atomic(() => {
          this.db.addCost(t.ruleId, period, directSpent);
          this.save(work, status, message);
        });
      } else {
        this.save(work, status, message);
      }
    };
    if (step.kind === "blocked") {
      record("needs_attention", "Check the material, result and billing history.");
      return;
    }
    if (step.kind === "progress") {
      record("running", step.summary || "Working");
      return;
    }
    if (step.kind === "done") {
      record("completed", "Verified delivery");
      const sourceIds = answers.map((_, i) => hash(t.id, i));
      for (const id of sourceIds) this.ports.agents.acceptPractice?.(id);
      const remainingBudget = budgetMicros - directSpent;
      if (remainingBudget <= 0 || !sourceIds.length || !this.ports.agents.reviewPractice) return;
      const requestId = hash(t.id, "review");
      const review = this.ports.agents.reviewPractice({
        requestId,
        agentId: t.agentId,
        sourceIds,
        budgetMicros: remainingBudget,
        authorized: () => {
          if (this.closed) return false;
          const current = this.policy(driver);
          return (
            driver.current?.(item) !== false &&
            this.active(current) &&
            current.service.revision === policy.service.revision &&
            current.service.agentId === t.agentId &&
            this.db.get("serviceWork", t.id)?.task.status === "completed"
          );
        },
      });
      if (review) {
        work.attempt = requestId;
        work.chargedMonth = period;
        this.db.put("serviceWork", t.id, work);
        await this.ports.agents.persist();
      }
      return;
    }
    if (budgetMicros <= 0 || work.accepted >= 512) {
      this.save(work, "needs_attention", "Check the work and spending limits.");
      return;
    }
    const requestId = hash(t.id, work.accepted);
    work.attempt = requestId;
    work.chargedMonth = period;
    this.save(work, "running", `Working on batch ${work.accepted + 1}`);
    try {
      this.ports.agents.submit({
        requestId,
        agentId: t.agentId,
        prompt: step.prompt,
        budgetMicros,
        practice: "record",
        authorized: () => {
          if (this.closed) return false;
          const current = this.policy(driver);
          const row = this.db.get("serviceWork", t.id);
          return (
            driver.current?.(item) !== false &&
            this.active(current, true) &&
            current.service.agentId === t.agentId &&
            this.ports.coordinators().includes(policy.owner) &&
            row?.attempt === requestId &&
            row.task.status === "running"
          );
        },
      });
    } catch (err) {
      if (!(err instanceof SvcFailure) || this.ports.agents.get(requestId)) throw err;
      delete work.attempt;
      if (err.word === "busy") this.save(work, "queued", "Waiting for capacity");
      else this.save(work, "needs_attention", "Check the rejected request before continuing.");
      return;
    }
    await this.ports.agents.persist();
    if (!this.closed) {
      const updated = this.db.get("serviceWork", t.id);
      if (updated?.attempt === requestId) this.collect(updated);
    }
  }

  async tick() {
    for (const driver of this.drivers.values()) {
      if (this.closed) return;
      const pending = this.db.inFlight(driver.id);
      if (pending && !this.collect(pending)) continue;
      const policy = this.policy(driver);
      if (!this.active(policy)) continue;
      if (!this.db.serviceFull(driver.id)) driver.refresh?.();
      const work = this.db.serviceQueue(driver.id, 1)[0];
      if (!work) continue;
      try {
        await this.advance(driver, policy, work);
      } catch {
        if (this.closed) return;
        const live = this.db.get("serviceWork", work.task.id);
        if (live?.task.revision === work.task.revision && ["running", "queued"].includes(live.task.status))
          this.save(live, "needs_attention", "Check execution before continuing.");
      }
    }
  }
}
