// @vitest-environment happy-dom
//
// The bar at the top of a page of the shell (src/page-bar.tsx): the way back
// says what it does and does it, the page's name is said once, and the two
// places the city fills hold what the page gives them.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { PageBar, Picture, ShellPage } from "../src/page-bar.tsx";

afterEach(() => document.body.replaceChildren());

function draw(node: Parameters<ReturnType<typeof createRoot>["render"]>[0]): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(node));
  return box;
}

test("the way back says what it does and does it; the name is said in the bar, and the places hold what the page gives", () => {
  let backs = 0;
  const box = draw(
    <ShellPage
      bar={
        <PageBar
          title="日志"
          picture={<Picture art="stele" />}
          back={{ label: "返回桌面", go: () => void backs++ }}
          city={<b className="mark">城</b>}
        />
      }
      line={<p className="line">更新于 今天 9:05</p>}
    >
      <h2>写一条</h2>
    </ShellPage>,
  );
  const back = box.querySelector(".v2bar > button") as HTMLButtonElement;
  expect([back.type, back.title, back.getAttribute("aria-label")]).toEqual(["button", "返回桌面", "返回桌面"]);
  back.click();
  expect(backs).toBe(1);
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("日志");
  expect(box.querySelector(".v2bar .dot.p-stele use")?.getAttribute("href")).toBe("#p-stele");
  // The city's mark is at the bar's end; its line is under the bar, as wide as it, before the body.
  expect(box.querySelector(".v2bar")?.lastElementChild?.className).toBe("mark");
  expect([...(box.querySelector(".v2page")?.children ?? [])].map((c) => c.tagName)).toEqual(["DIV", "P", "DIV"]);
  expect([...(box.querySelector(".v2page > .body")?.children ?? [])].map((c) => c.tagName)).toEqual(["H2"]);
});

test("what a page does most is at the bar's right, after its name and before the city's mark; a page that gives none has no place for it", () => {
  const box = draw(
    <PageBar
      title="档案馆"
      picture={<Picture art="stele" />}
      back={{ label: "返回桌面", go: () => {} }}
      actions={<button type="button">添加素材</button>}
      city={<b className="mark">城</b>}
    />,
  );
  expect([...(box.querySelector(".v2bar")?.children ?? [])].map((c) => c.tagName + (c.className ? `.${c.className}` : ""))).toEqual([
    "BUTTON.sq dark",
    "SPAN.dot p-stele",
    "H1",
    "DIV.v2bar-acts",
    "B.mark",
  ]);
  expect(box.querySelector(".v2bar-acts button")?.textContent).toBe("添加素材");
  document.body.replaceChildren();
  const none = draw(<PageBar title="日志" picture={<Picture art="stele" />} back={{ label: "返回桌面", go: () => {} }} />);
  expect(none.querySelector(".v2bar-acts")).toBeNull();
});

test("a page that says its name under the bar has the picture say it, and nothing more is in the bar", () => {
  const box = draw(
    <PageBar
      title="工坊"
      named={false}
      picture={<Picture art="kiln" ground="lit" title="工坊" />}
      back={{ label: "返回", go: () => {} }}
    />,
  );
  expect(box.querySelector("h1")).toBeNull();
  expect(box.querySelector(".dot")?.getAttribute("title")).toBe("工坊");
  expect(box.querySelector(".dot")?.className).toBe("dot p-kiln lit");
  expect(box.querySelector(".v2bar")?.childElementCount).toBe(2);
});
