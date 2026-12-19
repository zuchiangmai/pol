// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CreatorEditor } from "../src/creator-editor.tsx";
import { MaterialPicker, type MaterialPickerLabels, type PickerMaterialItem } from "../src/material-picker.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABELS: MaterialPickerLabels = {
  sourcesAria: "Material sources",
  archiveTab: "City Archive",
  privateTab: "My Private Items",
  privateHint: "Audio, text, and photos visible only to you",
  channelFilterAria: "Filter by collection",
  allChannels: "All collections",
  dateButton: "By date",
  clearDate: "Clear date",
  dateHint: "Filter by event or record date",
  searchAria: "Search materials",
  searchPlaceholder: "Search title or text…",
  allTags: "All tags",
  allKinds: "All types",
  kindAudio: "Audio",
  kindImage: "Images",
  kindVideo: "Videos",
  kindFile: "Files",
  kindText: "Text",
  kindLink: "Links",
  kindReplay: "Replay",
  kindRecap: "Recap",
  kindArticle: "Article",
  kindTranscript: "Transcript",
  privateBadge: "Private",
  loadingQuotes: "Loading transcript quotes…",
  emptyArchive: "No items in the City Archive yet",
  emptyPrivate: "No private items yet",
};

let root: Root | undefined;
let box: HTMLDivElement | undefined;

beforeEach(async () => {
  await applyLanguages(["en"]);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(() => {
  act(() => root?.unmount());
  box?.remove();
  root = undefined;
  box = undefined;
});

test("CreatorEditor labels the credit line trigger and field as Add Credit Line and Credit line", async () => {
  const onChange = vi.fn();
  await act(async () => {
    root?.render(<CreatorEditor value={{}} onChange={onChange} people={[]} />);
  });
  const buttons = [...(box?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim());
  expect(buttons).toContain("Add Credit Line");
  expect(buttons).not.toContain("Add Note");

  const addCreditBtn = [...(box?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Add Credit Line");
  await act(async () => {
    addCreditBtn?.click();
  });
  expect(box?.textContent).toContain("Credit line");
  expect(box?.textContent).not.toContain("Credit note");
});

test("MaterialPicker badges Replay, Recap, Article, and Transcript accurately and expands Replay quotes", async () => {
  const items: readonly PickerMaterialItem[] = [
    {
      id: "arc:replay-1",
      ref: "did:zu:host~replay-1",
      kind: "file",
      workKind: "replay",
      title: "Architecture Talk Slides",
      excerpt: "12 slides · 25:00",
      at: 1000,
      tapeDurationMs: 1_500_000,
      inlineQuotes: [{ timeMs: 5000, timeLabel: "00:05", speaker: "Speaker", text: "Local-first keeps cities resilient.", marked: true }],
    },
    {
      id: "arc:recap-1",
      ref: "work:recap-1",
      kind: "text",
      workKind: "recap",
      title: "Architecture Talk Recap",
      excerpt: "Edited synthesis of the talk.",
      at: 2000,
    },
    {
      id: "arc:article-1",
      ref: "article:essay-1",
      kind: "text",
      workKind: "article",
      title: "Civic Epistemology",
      excerpt: "Independent essay.",
      at: 3000,
    },
    {
      id: "arc:tr-1",
      ref: "did:zu:host~tr-1",
      kind: "text",
      workKind: "transcript",
      title: "Text",
      excerpt: "Full transcript.",
      at: 4000,
    },
  ];

  await act(async () => {
    root?.render(
      <MaterialPicker
        archiveItems={items}
        privateItems={[]}
        useFile={() => undefined}
        labels={LABELS}
        renderItemActions={(item, { expanded, toggleAudio }) =>
          item.workKind === "replay" ? (
            <button type="button" className="expand-replay" onClick={toggleAudio}>
              {expanded ? "Hide Quotes" : "Show Quotes"}
            </button>
          ) : null
        }
      />,
    );
  });

  const badges = [...(box?.querySelectorAll(".ui-mp-kind") ?? [])].map((el) => el.textContent?.trim());
  expect(badges).toEqual(["Replay", "Recap", "Article", "Transcript"]);

  const expandBtn = box?.querySelector<HTMLButtonElement>(".expand-replay");
  expect(expandBtn?.textContent).toBe("Show Quotes");
  await act(async () => {
    expandBtn?.click();
  });
  expect(box?.querySelector(".ui-mp-quote-text")?.textContent).toContain("Local-first keeps cities resilient.");
});
