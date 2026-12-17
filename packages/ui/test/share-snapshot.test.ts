import { cell } from "@pol/app-kit";
import { expect, test, vi } from "vitest";
import { shareSnapshot } from "../src/helpers.ts";

test("mounted views share one model read per change and release the subscription together", () => {
  const model = cell<number | undefined>(1);
  const read = vi.fn(model.getSnapshot);
  const stop = vi.fn();
  const subscribe = vi.fn((notify: () => void) => {
    const off = model.subscribe(notify);
    return () => {
      stop();
      off();
    };
  });
  const view = shareSnapshot({ getSnapshot: read, subscribe });
  expect(read).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  const values: (number | undefined)[] = [];
  const listen = () => values.push(view.getSnapshot());
  const first = view.subscribe(listen);
  const second = view.subscribe(listen);
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(view.getSnapshot()).toBe(1);
  expect(view.getSnapshot()).toBe(1);
  expect(read).toHaveBeenCalledTimes(1);
  model.set(undefined);
  expect(values).toEqual([undefined, undefined]);
  expect(view.getSnapshot()).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  first();
  first();
  expect(stop).not.toHaveBeenCalled();
  model.set(3);
  expect(values).toEqual([undefined, undefined, 3]);
  second();
  expect(stop).toHaveBeenCalledTimes(1);
  model.set(4);
  expect(read).toHaveBeenCalledTimes(3);
  expect(view.getSnapshot()).toBe(4);
  model.set(5);
  const again = view.subscribe(listen);
  expect(view.getSnapshot()).toBe(5);
  expect(subscribe).toHaveBeenCalledTimes(2);
  again();
  expect(stop).toHaveBeenCalledTimes(2);
});

test("a late signal from a previous subscription cannot invalidate the next view", () => {
  const signals: (() => void)[] = [];
  const read = vi.fn(() => signals.length);
  const view = shareSnapshot({
    getSnapshot: read,
    subscribe(notify) {
      signals.push(notify);
      notify();
      return () => {};
    },
  });
  const notify = vi.fn();
  expect(view.getSnapshot()).toBe(0);
  const stop = view.subscribe(notify);
  expect(view.getSnapshot()).toBe(1);
  stop();
  const next = view.subscribe(notify);
  expect(view.getSnapshot()).toBe(2);
  notify.mockClear();
  signals[0]?.();
  expect(notify).not.toHaveBeenCalled();
  expect(view.getSnapshot()).toBe(2);
  expect(read).toHaveBeenCalledTimes(3);
  next();
});

test("a rejected model read cannot serve the previous snapshot or poison a retry", () => {
  const model = cell("first");
  const read = vi.fn(model.getSnapshot);
  const view = shareSnapshot({ getSnapshot: read, subscribe: model.subscribe });
  const stop = view.subscribe(() => {});
  expect(view.getSnapshot()).toBe("first");
  model.set("second");
  read.mockImplementationOnce(() => {
    throw new Error("Model unavailable");
  });
  expect(() => view.getSnapshot()).toThrow("Model unavailable");
  expect(view.getSnapshot()).toBe("second");
  stop();
});
