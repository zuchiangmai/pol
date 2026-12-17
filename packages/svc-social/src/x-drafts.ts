import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SvcFailure, writeAtomic } from "@pol/svc-kit";
import type { SocialArticleIn } from "./store.ts";

export interface XUpload {
  readonly mediaId: string;
  readonly mediaCategory: string;
  readonly expiresAt: number;
  readonly checkAfter?: number;
}

interface XDraftState {
  readonly digest: string;
  readonly status: "uploading" | "submitted" | "saved" | "review";
  readonly uploads: Record<string, XUpload>;
  readonly articleId?: string;
}

export interface XDraftProgress {
  uploaded(cid: string, now: number): XUpload | undefined;
  remember(cid: string, media: XUpload): void;
  submit(): void;
  rejected(): void;
  review(articleId: string): void;
}

const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

function checkState(state: XDraftState | undefined, digest: string): string | undefined {
  if (!state) return undefined;
  if (state.digest !== digest) throw new SvcFailure("refused", "The source changed. Check the existing X draft first.");
  if (state.status === "saved" && state.articleId && /^[1-9]\d*$/.test(state.articleId)) return state.articleId;
  if (state.status !== "uploading") {
    throw new SvcFailure(
      "refused",
      state.articleId
        ? `Check X draft ${state.articleId} for missing content.`
        : "Check X Drafts before trying again. The save was not confirmed.",
    );
  }
  return undefined;
}

export function xDraftJournal(directory?: string) {
  const memory = new Map<string, XDraftState>();
  const inflight = new Map<string, { digest: string; result: Promise<string> }>();

  function read(key: string): XDraftState | undefined {
    if (!directory) return memory.get(key);
    try {
      const value: XDraftState = JSON.parse(readFileSync(join(directory, key), "utf8"));
      if (!value || typeof value.digest !== "string" || !value.uploads) throw new Error();
      return value;
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "ENOENT") return undefined;
      throw new SvcFailure("refused", "Check X Drafts. The previous save record is unavailable.");
    }
  }

  return async (
    account: string,
    id: string,
    article: SocialArticleIn,
    run: (progress: XDraftProgress) => Promise<string>,
  ): Promise<string> => {
    const key = hash([account, id]);
    const digest = hash(article);
    const active = inflight.get(key);
    if (active) {
      if (active.digest !== digest) throw new SvcFailure("refused", "A different version is being saved.");
      return active.result;
    }
    const mediaKey = `${key}.media`;
    const previous = read(key) ?? read(mediaKey);
    const saved = checkState(previous, digest);
    if (saved) return saved;
    const uploads = previous?.uploads ?? {};
    function write(status: XDraftState["status"], articleId?: string) {
      const state: XDraftState = { digest, status, uploads: status === "uploading" ? uploads : {}, ...(articleId ? { articleId } : {}) };
      const target = status === "uploading" ? mediaKey : key;
      if (!directory) {
        memory.set(target, state);
        return;
      }
      const path = join(directory, target);
      if (status === "submitted") {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        try {
          writeFileSync(path, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
        } catch {
          throw new SvcFailure("refused", "Check X Drafts. The save could not be reserved.");
        }
      } else {
        writeAtomic(path, JSON.stringify(state));
      }
    }
    const progress: XDraftProgress = {
      uploaded(cid, now) {
        const item = uploads[hash(cid)];
        return item && item.expiresAt > now ? item : undefined;
      },
      remember(cid, item) {
        if (checkState(read(key), digest)) throw new SvcFailure("refused", "Check the X draft already saved.");
        uploads[hash(cid)] = item;
        write("uploading");
      },
      submit() {
        if (checkState(read(key) ?? read(mediaKey), digest)) throw new SvcFailure("refused", "Check the X draft already saved.");
        write("submitted");
      },
      rejected() {
        if (directory) unlinkSync(join(directory, key));
        else memory.delete(key);
      },
      review: (articleId) => write("review", articleId),
    };
    const result = run(progress).then((articleId) => {
      write("saved", articleId);
      return articleId;
    });
    inflight.set(key, { digest, result });
    try {
      return await result;
    } finally {
      inflight.delete(key);
    }
  };
}
