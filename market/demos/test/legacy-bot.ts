import type { start } from "@pol/app-kit/testing";

export function seedContent(device: ReturnType<typeof start>, me: string, city: string) {
  device.seed(me, {
    type: "demos/bot",
    key: "content",
    to: city,
    body: { id: "content", name: "Content", icon: "stylus:terracotta", role: "editor", prompt: "", plugins: [] },
  });
}
