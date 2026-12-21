import { randomUUID } from "node:crypto";
import {
  type ActionOutcome,
  type CommandEnv,
  type CommandMeta,
  commandDescriptorOf,
  commandToolsJsonSchema,
  isCommandSpec,
} from "@pol/contract/outcome";
import { AI_SUB_CAPABILITIES, type AiSubCapability, WHO, type Who } from "@pol/svc-kit";
import { descriptionProblem, fromJson, isServiceName, isValue, isValueMap, toJson, valueProblem } from "@pol/zu";
import { AgentInterruption, serviceInterruption } from "./interruption.ts";
import type { AgentTool, ToolRunContext } from "./tools.ts";
import { personalChat } from "./turn-context.ts";

export interface AgentCommandEnv extends CommandEnv {
  readonly personalJob?: string;
  readonly ownsPersonalJob?: (id: string) => boolean;
  readonly city: string;
  readonly asker: string;
  readonly signal: AbortSignal;
}

export interface AgentToolRegistration {
  readonly publicRead?: boolean;
  readonly personal?: boolean;
  readonly plugin: string;
  readonly name: string;
  readonly who: Who;
  readonly capability: AiSubCapability;
  readonly command: CommandMeta & {
    run(input: Record<string, unknown>, env: AgentCommandEnv): Promise<ActionOutcome<unknown>>;
  };
}

export type AgentToolAccess = Pick<ToolRunContext, "city" | "asker" | "owner" | "is" | "allowedPlugins" | "allowedTools"> & {
  readonly isCoordinator?: boolean;
};

export class PluginAgentTool implements AgentTool {
  readonly publicRead: boolean;
  private readonly personal: boolean;
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly needsApproval: boolean;
  readonly deferred: boolean;
  readonly capability: AiSubCapability;
  readonly plugin: string;
  private readonly city: string;
  private readonly who: Who;
  private readonly command: AgentToolRegistration["command"];
  private readonly lifetime = new AbortController();
  private readonly instance = randomUUID();

  constructor(city: string, spec: AgentToolRegistration) {
    const { name, plugin, command, capability, who } = spec;
    if (
      !isServiceName(plugin) ||
      name.length > 60 ||
      !/^[a-z0-9]+$/.test(name.slice(plugin.length + 1)) ||
      !name.startsWith(`${plugin.replaceAll("-", "_")}_`)
    ) {
      throw new Error("Agent tool names must be the plugin name, an underscore and one word of lowercase letters and digits.");
    }
    if (!WHO.includes(who) || !AI_SUB_CAPABILITIES.includes(capability)) throw new Error("Missing agent tool access policy.");
    if (!isCommandSpec(command) || !command.doc.trim()) throw new Error("A documented command is required.");
    const problem = descriptionProblem({ $type: "svc", v: 1, name: plugin, calls: { run: { args: command.args, ret: command.ret } } });
    if (problem) throw new Error(problem);
    this.command = { ...commandDescriptorOf(command), run: command.run.bind(command) };
    const [schema] = commandToolsJsonSchema(plugin, { [name]: this.command });
    if (!schema) throw new Error("Missing agent tool schema.");
    this.city = city;
    this.name = name;
    this.plugin = plugin;
    this.capability = capability;
    this.who = who;
    this.description = schema.description;
    this.parameters = schema.inputSchema;
    this.deferred = Buffer.byteLength(JSON.stringify(schema.inputSchema)) > 1024;
    this.needsApproval = schema.effect === "write" || schema.confirm === true;
    this.personal = spec.personal === true;
    this.publicRead = spec.publicRead === true;
    if (this.publicRead && (this.needsApproval || capability !== "records")) throw new Error("Public commands must be read-only.");
  }

  get commandName() {
    return `${this.plugin}.${this.name.slice(this.plugin.length + 1)}`;
  }

  allows(access: AgentToolAccess): boolean {
    const ownerOk =
      access.owner === access.asker ||
      (access.owner === this.city && (access.isCoordinator === true || access.is?.(access.asker, "coordinator") === true));
    return (
      !this.lifetime.signal.aborted &&
      access.city === this.city &&
      ownerOk &&
      access.allowedPlugins?.includes(this.plugin) === true &&
      access.allowedTools?.has(this.publicRead ? "call" : this.name) === true &&
      access.is?.(access.asker, this.who) === true
    );
  }

  approvalId(): string {
    return `${this.instance}.${randomUUID()}`;
  }

  accepts(callId: string): boolean {
    return callId.startsWith(`${this.instance}.`);
  }

  dispose(): void {
    this.lifetime.abort();
  }

  parseArguments(input: unknown) {
    const args = fromJson(input);
    if (!isValueMap(args)) throw new Error("Command arguments must be an object.");
    if (this.publicRead && Object.keys(args).some((k) => !Object.hasOwn(this.command.args.fields ?? {}, k)))
      throw new Error("Unsupported public query field.");
    const problem = valueProblem(this.command.args, args);
    if (problem) throw new Error(problem);
    return args;
  }

  async execute(input: Record<string, unknown>, ctx: ToolRunContext): Promise<unknown> {
    if (!this.allows(ctx)) throw new Error("This agent tool is no longer available.");
    if (this.needsApproval && (ctx.publication?.kind !== "approved" || !this.accepts(ctx.publication.callId))) {
      throw new Error("The owner must approve this command.");
    }
    const ownsPersonalJob = (id: string) => {
      const job = ctx.store?.getOwnedJob(ctx.city, ctx.asker, id);
      return (
        !!job &&
        personalChat(job, ctx.city, ctx.asker, ctx.bot) &&
        job.payer === ctx.asker &&
        !ctx.store?.hasBackgroundOrigin(job.id) &&
        !ctx.store?.im.getJobRoute(job.id)
      );
    };
    if (this.personal && !ownsPersonalJob(ctx.jobId)) throw new Error("Use your own assistant in a private chat.");
    const args = this.parseArguments(input);
    const signal = AbortSignal.any([ctx.signal, this.lifetime.signal]);
    signal.throwIfAborted();
    let outcome: ActionOutcome<unknown>;
    try {
      outcome = await this.command.run(args, {
        app: this.plugin,
        city: this.city,
        asker: ctx.asker,
        signal,
        ...(this.personal ? { personalJob: ctx.jobId, ownsPersonalJob } : {}),
      });
    } catch (err) {
      throw serviceInterruption(err) ?? new AgentInterruption("tool");
    }
    signal.throwIfAborted();
    if (!outcome.ok) return { ...outcome.error, error: outcome.error.messageKey };
    const result = outcome.data ?? null;
    if (!isValue(result) || (this.command.ret && valueProblem(this.command.ret, result))) throw new Error("Invalid command output.");
    return toJson(result);
  }
}
