import { type Infer, s } from "@pol/app-kit";

export const WaitReason = s.oneOf("missing_recording", "missing_slides", "missing_files", "incomplete_audio");
export const RecapWait = s.object({
  event: s.text(600),
  recordingRef: s.optional(s.text(600)),
  deckRef: s.optional(s.text(600)),
  status: WaitReason,
  existingArticle: s.optional(s.boolean()),
  failedAudio: s.optional(s.text(128)),
});
export type RecapWait = Infer<typeof RecapWait>;
