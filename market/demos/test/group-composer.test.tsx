// @vitest-environment happy-dom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { GroupStage } from "../src/client/group-chat.tsx";
import type { GroupChat, GroupCommand } from "../src/group-chat.ts";
import type { DemosBot } from "../src/model.ts";

function setup(status: GroupChat["status"] = "ready") {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  onTestFinished(() => {
    root.unmount();
    box.remove();
  });
  const bots = ["writer", "reviewer"].map<DemosBot>((id) => ({
    id,
    name: id,
    scope: "self",
    role: "general",
    prompt: "",
    icon: "",
    plugins: [],
    updatedAt: 0,
  }));
  const room = { id: "group", title: "Team", members: bots.map(({ id }) => ({ bot: id, since: 1 })), messages: [], status };
  const change = vi.fn<GroupCommand>().mockResolvedValue(room.id);
  const render = (locked: boolean) =>
    flushSync(() =>
      root.render(
        <GroupStage
          bots={bots}
          room={room}
          t={(key, args) => key.replace("{name}", String(args?.name ?? ""))}
          change={change}
          open={vi.fn()}
          locked={locked}
        />,
      ),
    );
  render(false);
  const input = box.querySelector("textarea");
  const stage = box.querySelector("main");
  if (!input || !stage) throw new Error("Missing group composer");
  const transfer = (type: "paste" | "drop", ...files: File[]) => {
    const data = new DataTransfer();
    if (!files.length) data.setData("text/plain", "plain");
    for (const file of files) data.items.add(file);
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, type === "paste" ? "clipboardData" : "dataTransfer", { value: data });
    flushSync(() => (type === "paste" ? input : stage).dispatchEvent(event));
    return event.defaultPrevented;
  };
  const send = () => box.querySelector<HTMLButtonElement>('button[type="submit"]');
  return { box, input, change, send, transfer, render };
}

const png = new File(["png"], "image.png", { type: "image/png" });
const note = new File(["hello"], "note.txt", { type: "text/plain" });

test("a pasted group image waits for Enter, even while the group is working", async () => {
  const { box, input, change, transfer, send } = setup("working");
  expect(transfer("paste")).toBe(false);
  expect(transfer("paste", png)).toBe(true);
  await vi.waitFor(() => expect(send()?.disabled).toBe(false));
  expect(box.querySelector(".dm-room-compose img")).not.toBeNull();
  expect(change).not.toHaveBeenCalled();
  transfer("paste", note);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Attach one file at a time.");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(change).toHaveBeenCalledWith({
    id: "group",
    type: "send",
    text: "Review the attachment.",
    file: { name: "image.png", mime: "image/png", base64: "cG5n" },
  });
  await vi.waitFor(() => expect(send()).toBeNull());
});

test("group drops respect locks, size and count, allow removal, and keep typed text", async () => {
  const { box, input, render, transfer, send, change } = setup();
  render(true);
  transfer("drop", note);
  render(false);
  expect(box.textContent).not.toContain("note.txt");
  expect(transfer("drop", note, png)).toBe(true);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Attach one file at a time.");
  transfer("drop", new File([new Uint8Array(1_000_001)], "large.bin"));
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Choose a file under 1 MB.");
  expect(send()?.disabled).toBe(true);
  transfer("drop", png);
  const remove = await vi.waitFor(() => {
    const button = box.querySelector<HTMLButtonElement>('button[aria-label="Remove"]');
    if (!button) throw new Error("Missing remove button");
    return button;
  });
  flushSync(() => remove.click());
  expect(send()?.disabled).toBe(true);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Explain");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  transfer("drop", note);
  await vi.waitFor(() => expect(box.textContent).toContain("note.txt"));
  send()?.click();
  expect(change).toHaveBeenCalledWith({
    id: "group",
    type: "send",
    text: "Explain",
    file: { name: "note.txt", mime: "text/plain", text: "hello" },
  });
});

test("a picker file stays attached after a failed send and cannot be replaced during the request", async () => {
  const { box, change, send, transfer } = setup();
  const picker = box.querySelector<HTMLInputElement>('input[type="file"]');
  if (!picker) throw new Error("Missing file picker");
  const data = new DataTransfer();
  data.items.add(note);
  Object.defineProperty(picker, "files", { value: data.files });
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(send()?.disabled).toBe(false));
  change.mockResolvedValueOnce(undefined);
  flushSync(() => send()?.click());
  expect(send()?.disabled).toBe(true);
  transfer("paste", png);
  await vi.waitFor(() => expect(send()?.disabled).toBe(false));
  expect(box.textContent).toContain("note.txt");
  expect(box.textContent).not.toContain("image.png");
  send()?.click();
  expect(change).toHaveBeenCalledTimes(2);
  expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
  await vi.waitFor(() => expect(box.textContent).not.toContain("note.txt"));
});

test("empty binary files are rejected before sending a group message", async () => {
  const { box, transfer, send } = setup();
  transfer("paste", new File([], "empty.pdf"));
  await vi.waitFor(() => expect(box.querySelector('[role="alert"]')?.textContent).toContain("empty.pdf is empty"));
  expect(send()?.disabled).toBe(true);
});

test("Telegram tokens cannot enter a group draft or replace a safe message", () => {
  const { box, input, change, send } = setup();
  const type = (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  };
  type("Review");
  const secret = `Token 123456:${"x".repeat(35)}`;
  const clipboard = new DataTransfer();
  clipboard.setData("text/plain", secret);
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: clipboard });
  flushSync(() => input.dispatchEvent(paste));
  expect(paste.defaultPrevented).toBe(true);
  type(secret);
  expect(input.value).toBe("Review");
  expect(box.querySelector('[role="alert"]')?.textContent).toContain("Connect Apps");
  expect(change).not.toHaveBeenCalled();
  send()?.click();
  expect(change).toHaveBeenCalledWith({ id: "group", type: "send", text: "Review" });
});

test("a plain text attachment with a Telegram token stays out of a group message", async () => {
  const { box, transfer, send, change } = setup();
  transfer("drop", new File([`123456:${"x".repeat(35)}`], "secret.txt", { type: "text/plain" }));
  await vi.waitFor(() => expect(box.querySelector('[role="alert"]')?.textContent).toContain("Connect Apps"));
  expect(box.textContent).not.toContain("secret.txt");
  expect(send()?.disabled).toBe(true);
  expect(change).not.toHaveBeenCalled();
});

test("group mentions filter members at the caret and send to the selected ID only after confirmation", async () => {
  const { box, input, change } = setup();
  const type = (text: string, caret = text.length) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    input.setSelectionRange(caret, caret);
    flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  };
  const press = (key: string, isComposing = false) =>
    flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, isComposing })));
  const options = () => [...box.querySelectorAll('[role="option"]')].map((el) => el.textContent);
  input.focus();
  for (const literal of ["hi@writer", "https://example.org/@writer", "`@writer", "a@b.example"]) {
    type(literal);
    expect(options()).toEqual([]);
  }
  type("@");
  expect(options()).toHaveLength(2);
  press("ArrowDown");
  expect(box.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("reviewer");
  press("Escape");
  expect(options()).toEqual([]);
  type("请＠re 看一下", 4);
  expect(options()).toHaveLength(1);
  press("Enter", true);
  expect(change).not.toHaveBeenCalled();
  press("Enter");
  expect(change).not.toHaveBeenCalled();
  expect(input.value).toBe("请@reviewer 看一下");
  expect(options()).toEqual([]);
  press("Enter");
  expect(change).toHaveBeenCalledExactlyOnceWith({ type: "send", id: "group", text: "请@reviewer 看一下", target: "reviewer" });
});

test("member buttons and typing share inline mentions with two-step deletion", () => {
  const { box, input, change } = setup();
  const buttons = box.querySelectorAll<HTMLButtonElement>(".dm-group-people button");
  const click = (i: number) => flushSync(() => buttons[i]?.click());
  const key = (key: string) => flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  click(1);
  click(0);
  expect(input.value).toBe("@reviewer @writer ");
  input.setSelectionRange(input.value.length, input.value.length);
  key("Backspace");
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("@writer ");
  key("Backspace");
  expect(input.value).toBe("@reviewer ");
  click(0);
  expect(change).not.toHaveBeenCalled();
  key("Enter");
  expect(change).toHaveBeenCalledExactlyOnceWith({ type: "send", id: "group", text: "@reviewer @writer", target: ["reviewer", "writer"] });
});
