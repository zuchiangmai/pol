// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";

test("jumping to the end requests skipped illustrations and restores a failed image without reloading", async () => {
  vi.useFakeTimers();
  try {
    document.body.innerHTML =
      '<article><figure data-index="1"><div class="frame"><img loading="lazy" src="/art"><span class="issue" hidden><button>Retry</button></span></div></figure></article>';
    const frame = document.querySelector<HTMLElement>(".frame");
    const picture = frame?.querySelector("img");
    if (!picture || !frame) throw new Error("Missing illustration");
    Object.defineProperties(picture, { complete: { value: false }, loading: { value: "lazy", writable: true } });
    let top = 9000;
    vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 60, 40));
    await import("../src/client/article-reader.ts");
    expect(picture.loading).toBe("lazy");
    top = -2000;
    window.dispatchEvent(new Event("scroll"));
    expect(picture.loading).toBe("eager");
    picture.dispatchEvent(new Event("error"));
    expect(frame.dataset.state).toBe("waiting");
    vi.advanceTimersByTime(400);
    const next = frame.querySelector("img");
    if (!next) throw new Error("Missing retry");
    expect(next.src).toContain("retry=2");
    Object.defineProperties(next, {
      naturalWidth: { value: 60 },
      naturalHeight: { value: 40 },
      decode: { value: () => Promise.resolve() },
    });
    next.dispatchEvent(new Event("load"));
    await Promise.resolve();
    expect(frame.dataset.state).toBe("ready");
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  }
});
