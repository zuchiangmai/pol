import { field, fields, type Volatile } from "@pol/boot/config";
import { type Who, whoField } from "@pol/svc-kit";

export interface Config {
  readonly model: string | undefined;
  readonly base: string;
  readonly keyEnv: string;
  readonly exeTokenEnv: string;
  readonly exeBaseVm: string;
  readonly who: Volatile<Who>;
  readonly tokensPerDay: Volatile<number>;
  readonly cityTokensPerDay: Volatile<number>;
  readonly microsPerMillionTokens: Volatile<number>;
}

export const Config = fields<Config>({
  model: field.optional(field.string()),
  base: field.string("https://api.deepseek.com"),
  keyEnv: field.string("DEEPSEEK_API_KEY"),
  exeTokenEnv: field.string("EXE_TOKEN"),
  exeBaseVm: field.string("pol-agent-base"),
  who: field.volatile(whoField("resident")),
  tokensPerDay: field.volatile(field.integer(0, 1_000_000_000, 1_000_000)),
  cityTokensPerDay: field.volatile(field.integer(0, 10_000_000_000, 10_000_000)),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 420_000)),
});
