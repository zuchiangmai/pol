import { asArray, asObject } from "@pol/svc-kit";
import type { NormalizedCandidate } from "./normalize.ts";

type Row = Record<string, unknown>;
const decimal = (x: unknown) => (typeof x === "string" && /^\d{5,32}$/.test(x) ? x : undefined);

export function publicReplies(post: NormalizedCandidate, handle: string, rows: readonly Row[], now: number): NormalizedCandidate[] {
  const excluded = new Set([handle, post.author, ...(post.q?.slice(5).split(",@") ?? [])].map((v) => v?.toLowerCase()));
  const replies = new Map<string, NormalizedCandidate>();
  for (const row of rows) {
    if (row.code !== post.id) continue;
    const edges = asArray(asObject(row.comments_connection)?.edges) ?? [];
    for (const edge of edges.slice(0, 60)) {
      const comment = asObject(asObject(edge)?.node);
      if (!comment || comment.is_covered === true || comment.parent_comment_id || comment.is_restricted === true) continue;
      const pk = decimal(comment.pk);
      const user = asObject(comment.user);
      const author = user?.username;
      const text = typeof comment.text === "string" ? comment.text.trim() : "";
      const at = Number(comment.created_at) * 1000;
      if (
        !pk ||
        !text ||
        !user ||
        user.is_private === true ||
        user.is_unpublished === true ||
        typeof author !== "string" ||
        !/^[a-zA-Z0-9._]{1,30}$/.test(author) ||
        excluded.has(author.toLowerCase())
      )
        continue;
      if (!Number.isSafeInteger(at) || at < (post.at ?? 1) || at > now) continue;
      const likes = comment.comment_like_count;
      const authorId = decimal(user.pk);
      const key = `ins:comment:${pk}`;
      replies.set(key, {
        key,
        kind: "reply",
        role: "person",
        pf: "ins",
        replyTo: post.key,
        author,
        at,
        text: text.slice(0, 360),
        quote: text.slice(0, 200),
        url: `${post.url.replace(/\/$/, "")}/c/${pk}/`,
        ...(authorId ? { authorId } : {}),
        ...(typeof likes === "number" && Number.isSafeInteger(likes) && likes >= 0 ? { metrics: [{ kind: "like", count: likes }] } : {}),
      });
    }
  }
  return [...replies.values()];
}
