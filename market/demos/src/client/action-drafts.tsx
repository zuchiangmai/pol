import type { QuestionDraft } from "@pol/ui-kit/generative";
import { createContext, type ReactNode, type SetStateAction, useContext, useEffect, useMemo, useRef, useState } from "react";

interface Draft {
  question?: QuestionDraft | undefined;
  selectedIds: Readonly<Record<string, boolean>>;
  choices: Readonly<Record<string, string>>;
  edits: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  draftTexts: Readonly<Record<string, string>>;
  discardedDrafts: ReadonlySet<string>;
  dismissed: boolean;
  running: boolean;
  uncertain: boolean;
  signed: ReadonlySet<string>;
  links: Readonly<Record<string, string>>;
}

const initial: Draft = {
  selectedIds: {},
  choices: {},
  edits: {},
  draftTexts: {},
  discardedDrafts: new Set(),
  dismissed: false,
  running: false,
  uncertain: false,
  signed: new Set(),
  links: {},
};

function useDrafts() {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const live = useRef(drafts);
  const [actions] = useState(() => {
    const mounted = new Map<string, number>();
    const read = (key: string) => live.current.get(key) ?? initial;
    function write(key: string, draft?: Draft) {
      const next = new Map(live.current);
      next.delete(key);
      if (draft) next.set(key, draft);
      if (next.size > 32) {
        for (const [id, item] of next) {
          if (mounted.has(id) || item.running || item.uncertain || item.signed.size) continue;
          next.delete(id);
          break;
        }
      }
      live.current = next;
      setDrafts(next);
    }
    function retain(key: string, receipted: boolean) {
      mounted.set(key, (mounted.get(key) ?? 0) + 1);
      return () => {
        const count = (mounted.get(key) ?? 1) - 1;
        if (count) mounted.set(key, count);
        else {
          mounted.delete(key);
          if (receipted && live.current.has(key)) write(key);
        }
      };
    }
    return { read, write, retain };
  });
  return useMemo(() => ({ drafts, actions }), [drafts, actions]);
}

const Scope = createContext<{ owner: string; store: ReturnType<typeof useDrafts> } | undefined>(undefined);

export function ActionDrafts({ owner, children }: { owner: string; children: ReactNode }) {
  const store = useDrafts();
  const value = useMemo(() => ({ owner, store }), [owner, store]);
  return <Scope.Provider value={value}>{children}</Scope.Provider>;
}

export function useActionOwner() {
  return useContext(Scope)?.owner ?? "";
}

export function useActionDraft(key: string, remember: boolean, receipted: boolean) {
  const scope = useContext(Scope);
  const local = useDrafts();
  const { drafts, actions } = remember && scope?.owner ? scope.store : local;
  const read = () => actions.read(key);
  const snapshot = drafts.get(key) ?? initial;
  useEffect(() => actions.retain(key, receipted && !snapshot.running), [key, receipted, snapshot.running, actions]);
  function field<K extends keyof Draft>(name: K) {
    const set = (value: SetStateAction<Draft[K]>) => {
      const current = read();
      const next = typeof value === "function" ? value(current[name]) : value;
      actions.write(key, { ...current, [name]: next });
    };
    return [snapshot[name], set] as const;
  }
  return { field, read, clear: () => actions.write(key) };
}
