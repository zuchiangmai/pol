import type { start } from "@pol/app-kit/testing";
import type { DemosModel } from "../src/model.ts";
export async function seedContent(device: ReturnType<typeof start>) {
  const { commands } = device.model<DemosModel>("demos");
  const saved = await commands.saveBot.run({ id: "content", name: "Content", icon: "stylus:terracotta", prompt: "", plugins: [] });
  if (!saved.ok) throw new Error(saved.error.messageKey);
  await commands.configure.run({ bot: "demos" });
}
