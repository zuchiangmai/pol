// service(): a description that keeps its literal shape, so that each call's input and output are types (svc.ts
// "types from a description"). The type assertions are checked by `npm run typecheck`; the tests run them too.

import { describe, expect, expectTypeOf, test } from "vitest";
import {
  type Args,
  type BlobRef,
  type CallName,
  type CallShape,
  type Cid,
  descriptionProblem,
  type ErrWord,
  type Ret,
  type ServiceClient,
  service,
  type Value,
} from "../src/index.ts";

const STATE = {
  ret: { type: "map", req: ["key"], fields: { key: { type: "string" }, at: { type: "integer" } } },
} as const satisfies CallShape;

const geo = service({
  $type: "svc",
  v: 1,
  name: "geo",
  calls: {
    find: {
      args: { type: "map", req: ["q"], fields: { q: { type: "string" }, lang: { type: "string" } } },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: { type: "list", items: { type: "map", req: ["label"], fields: { label: { type: "string" }, near: { type: "boolean" } } } },
        },
      },
      errs: { far: "The place is too far." },
    },
    file: {
      args: { type: "map", req: ["ref", "blob"], fields: { ref: { type: "link" }, blob: { type: "blob" }, raw: { type: "bytes" } } },
    },
    loose: { args: { type: "map", req: ["anything"], fields: { list: { type: "list" }, what: { type: "any" } } } },
    state: STATE,
  },
});

describe("service()", () => {
  test("gives back the description itself, which is one", () => {
    expect(descriptionProblem(geo)).toBeUndefined();
    expect(geo.name).toBe("geo");
    expect(Object.keys(geo.calls)).toEqual(["find", "file", "loose", "state"]);
  });

  test("throws for a description that is not one, when the module loads", () => {
    expect(() => service({ $type: "svc", v: 1, name: "Geo", calls: { find: {} } })).toThrow(/name is not a service name/);
    expect(() => service({ $type: "svc", v: 1, name: "geo", calls: {} })).toThrow(/calls/);
  });
});

describe("types from a description", () => {
  test("the call names", () => {
    expectTypeOf<CallName<typeof geo>>().toEqualTypeOf<"find" | "file" | "loose" | "state">();
  });

  test("required fields, optional fields, and lists of maps", () => {
    expectTypeOf<Args<typeof geo, "find">>().toEqualTypeOf<{ q: string; lang?: string }>();
    expectTypeOf<Ret<typeof geo, "find">>().toEqualTypeOf<{ items: { label: string; near?: boolean }[] }>();
  });

  test("links, blobs and bytes; an absent ret is an empty map", () => {
    expectTypeOf<Args<typeof geo, "file">>().toEqualTypeOf<{ ref: Cid; blob: BlobRef; raw?: Uint8Array }>();
    expectTypeOf<Ret<typeof geo, "file">>().toEqualTypeOf<{ [name: string]: never }>();
  });

  test("a list without items, any, and a required name with no field description", () => {
    expectTypeOf<Args<typeof geo, "loose">>().toEqualTypeOf<{ anything: Value; list?: Value[]; what?: Value }>();
  });

  test("a call shared between descriptions keeps its shape; an integer may be a bigint", () => {
    expectTypeOf<Ret<typeof geo, "state">>().toEqualTypeOf<{ key: string; at?: number | bigint }>();
  });

  test("the words a call may fail with", () => {
    expectTypeOf<ErrWord<typeof geo, "find">>().toEqualTypeOf<"bad" | "deny" | "none" | "big" | "full" | "busy" | "far">();
  });

  test("a client takes only the calls and fields its description has", async () => {
    const client: ServiceClient<typeof geo> = {
      call: async () => ({ items: [{ label: "Chiang Mai" }] }) as never,
    };
    const got = await client.call("find", { q: "chiang" });
    expectTypeOf(got.items[0]?.label).toEqualTypeOf<string | undefined>();
    // @ts-expect-error: no such call
    void client.call("search", { q: "chiang" });
    // @ts-expect-error: q is required
    void client.call("find", {});
    // @ts-expect-error: q is a string
    void client.call("find", { q: 1 });
    // @ts-expect-error: a field the description does not have
    void client.call("find", { q: "chiang", limit: 5 });
    // @ts-expect-error: state takes an empty map
    void client.call("state", { check: true });
    expect(got.items).toEqual([{ label: "Chiang Mai" }]);
  });
});
