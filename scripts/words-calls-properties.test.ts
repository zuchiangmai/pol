import fc from "fast-check";
import { expect, test } from "vitest";
import { parseModule } from "./ast.ts";
import { appOf, type Binding, saidIn } from "./words-calls.ts";

const lit = (value: string): string => JSON.stringify(value);
const nameArb = fc.stringMatching(/^[A-Za-z0-9]{1,8}$/).map((tail) => `k${tail}`);
const domainArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/).map((tail) => `pol-${tail}`);
const sentenceArb = fc.string({ minLength: 1, maxLength: 24 });
const bindingArb: fc.Arbitrary<Binding> = fc.record({ domain: domainArb, allowOs: fc.boolean() });

function read(text: string, shared?: ReadonlyMap<string, Binding>, keys?: ReadonlyMap<string, Binding>) {
  return saidIn(parseModule(text, "page.tsx"), text, "board", shared, keys).map(({ src, ctx, domain, allowOs }) => ({
    src,
    ctx,
    domain,
    allowOs,
  }));
}

test("a context held in a constant is read as the same context written in the call (fix 943abaede)", () => {
  fc.assert(
    fc.property(nameArb, sentenceArb, sentenceArb, (held, sentence, context) => {
      const written = `export const a = (t) => t(${lit(sentence)}, { $ctx: ${lit(context)} });`;
      const named = `const ${held} = ${lit(context)};\nexport const a = (t) => t(${lit(sentence)}, { $ctx: ${held} });`;
      const want = [{ src: sentence, ctx: context, domain: "board", allowOs: true }];
      expect(read(written)).toEqual(want);
      expect(read(named)).toEqual(want);
    }),
    { numRuns: 100 },
  );
});

test("a sentence said through a bundle's key is read in the domain the app binds that key to, however the file reaches the key (fix 06d65aae2)", () => {
  fc.assert(
    fc.property(nameArb, nameArb, bindingArb, sentenceArb, (key, local, binding, sentence) => {
      fc.pre(key !== local);
      const keys = new Map([[key, binding]]);
      const forms = [
        `export const a = (words) => words.${key}(${lit(sentence)});`,
        `export const a = (props) => props.words.${key}(${lit(sentence)});`,
        `export const a = (words) => { const ${local} = words.${key}; return ${local}(${lit(sentence)}); };`,
        `export const a = (words) => { const { ${key}: ${local} } = words; return ${local}(${lit(sentence)}); };`,
        `export const a = (props) => { const { ${key} } = props.words; return ${key}(${lit(sentence)}); };`,
      ];
      for (const form of forms) {
        expect(read(form, undefined, keys), form).toEqual([{ src: sentence, ctx: "", ...binding }]);
        expect(read(form), form).toEqual([{ src: sentence, ctx: "", domain: key, allowOs: false }]);
      }
    }),
    { numRuns: 100 },
  );
});

test("a translator an app's files share by name is read with that binding, called bare or off the props that carry it (fix 0f829cf49)", () => {
  fc.assert(
    fc.property(nameArb, bindingArb, sentenceArb, (name, binding, sentence) => {
      const shared = new Map([[name, binding]]);
      const forms = [
        `export const a = (props) => props.${name}(${lit(sentence)});`,
        `export const a = ({ ${name} }) => ${name}(${lit(sentence)});`,
      ];
      for (const form of forms) {
        expect(read(form, shared), form).toEqual([{ src: sentence, ctx: "", ...binding }]);
        expect(read(form), form).toEqual([]);
      }
    }),
    { numRuns: 100 },
  );
});

test("every file under market, packages/app-*, packages/client and packages belongs to the app its directory names (fix 06d65aae2)", () => {
  const dirArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/).filter((dir) => dir !== "client" && !dir.startsWith("app-"));
  const restArb = fc.array(fc.stringMatching(/^[a-z0-9.-]{1,8}$/), { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/"));
  fc.assert(
    fc.property(dirArb, restArb, (dir, rest) => {
      expect(appOf(`market/${dir}/${rest}`)).toBe(dir);
      expect(appOf(`packages/app-${dir}/${rest}`)).toBe(dir);
      expect(appOf(`packages/client/${dir}/${rest}`)).toBe(dir);
      expect(appOf(`packages/${dir}/${rest}`)).toBe(dir);
      expect(appOf(`apps/${dir}/${rest}`)).toBeUndefined();
      expect(appOf(`${dir}/${rest}`)).toBeUndefined();
    }),
    { numRuns: 100 },
  );
});
