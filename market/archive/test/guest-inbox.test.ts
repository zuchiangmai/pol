import { start } from "@pol/app-kit/testing";
import { bindUnwrappedCommands } from "@pol/ui/helpers";
import { expect, test } from "vitest";
import { guestActions } from "../src/client/guest-actions.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const event = "did:zu:host~demo";
const id = "0123456789abcdef0123456789abcdef";
const item = { id, kind: "text", title: "Session notes", body: "Private until approved" } as const;

test("a signed-out visitor sends an event submission without signing a record, even after a connection failure", async () => {
  const device = start(archive, {
    me: "",
    resident: false,
    offline: true,
    services: { eventinbox: async () => ({ id, next: 0 }) },
  });
  const { commands } = device.model<ArchiveModel>("archive");
  const guest = guestActions(bindUnwrappedCommands(commands, "archive"));
  await expect(guest.submit(event, item)).rejects.toThrow();
  device.online(true);
  await expect(guest.submit(event, item)).resolves.toBe(id);
  expect(device.calls.at(-1)).toEqual({
    service: "eventinbox",
    call: "submit",
    input: { event, id, title: item.title, kind: "text", text: item.body, size: 0, offset: 0 },
  });
  expect(device.records("arc/item")).toHaveLength(0);
  expect(device.records("arc/file")).toHaveLength(0);
  device.dispose();
});

test("guest media travels in bounded chunks without losing its event or retry ID", async () => {
  const bytes = new Uint8Array(4 * 1024 * 1024 + 7);
  bytes[bytes.length - 1] = 42;
  const device = start(archive, {
    me: "",
    resident: false,
    services: {
      eventinbox: async (_call, input) => ({
        id,
        next: Number(input.offset) + (input.bytes instanceof Uint8Array ? input.bytes.length : 0),
      }),
    },
  });
  const guest = guestActions(bindUnwrappedCommands(device.model<ArchiveModel>("archive").commands, "archive"));
  const file = new File([bytes], "clip.mp4", { type: "video/mp4" });
  await expect(guest.submit(event, { id, kind: "video", title: "Clip", file })).resolves.toBe(id);
  const calls = device.calls.filter((c) => c.call === "submit");
  expect(calls.map((c) => [c.input.event, c.input.id, c.input.offset, c.input.size])).toEqual([
    [event, id, 0, file.size],
    [event, id, file.size - 7, file.size],
  ]);
  expect(calls[1]?.input.bytes).toEqual(bytes.slice(-7));
  device.dispose();
});

test("guest submissions never report success without an acknowledgement from the city", async () => {
  const device = start(archive, { me: "", resident: false });
  const guest = guestActions(bindUnwrappedCommands(device.model<ArchiveModel>("archive").commands, "archive"));
  await expect(guest.submit(event, item)).rejects.toThrow();
  device.serve("eventinbox", async () => ({ id: "mismatch", next: 0 }));
  await expect(guest.submit(event, item)).rejects.toThrow();
  expect(device.records("arc/item")).toHaveLength(0);
  device.dispose();
});
