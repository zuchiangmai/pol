---
name: recording-materials
description: Prepare recordings, timed transcripts and slide evidence for Replay or Recap.
---

# Recording Materials

1. Check `inputs/`, `work/` and `pol/records_query` for the event and its Archive materials. Reuse repaired transcripts and existing media. Resolve ambiguous takes with `ask_user`. If a required `pol/blobs_read` fails, stop and request the source. With permission, look up coordinators via `pol/roles_list` (role `coordinator`). Use `message_bot({ targetOwnerId: did, targetBotId: mainBotId, message })` with the returned IDs.
2. Use `pol-media-prep deck <file> --out work/deck --dpi 150` if installed. Otherwise convert PPTX to PDF and use `pdftoppm` at 150 DPI and `pdftotext`. Keep renders and a page count, dimensions and text manifest under `work/deck/`. Inspect the actual images with `read` for names, units, labels and credits.
3. Normalize SRT, VTT, ZuTalk JSON or timestamped text into `work/transcript/transcript-cues.json`. For untranscribed media inspect duration with `ffprobe`. Use `pol-media-prep audio <file> --out work/audio --chunk-sec 600` when available or `ffmpeg` to split long recordings into 600-second chunks under `work/audio/`.
4. For authorized transcription, check `pol/services_list` for `stt`. Use `pol/service_call` with `start` (existing `ref` or permitted `audio`, plus `mime`), then `get` with the returned `job`. Process chunks in order, add each base `startMs` and check seams and the final Q&A. Preserve speaker changes, numbers, caveats and time anchors; remove only mic checks and filler. Verify uncertain passages against clips. Never infer speech during dropouts.
5. Return prepared evidence to the caller. For a standalone Replay, attach an alignment manifest (`flips`, `end`, `expect: { slides, pages }`) without prose. Check timings with `pol-media-prep align` when available. For requested translations use [Careful Translation](../careful-translation/SKILL.md). Deliver requested files with `attach_artifact`; preparation grants no publishing authority.
