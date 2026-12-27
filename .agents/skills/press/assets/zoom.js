const viewer = document.querySelector("dialog");
const detail = viewer.querySelector(".detail");
const fit = viewer.querySelector("#fit");

function setFit(value) {
  detail.classList.toggle("fit", value);
  fit.textContent = value ? "Actual Size" : "Fit Image";
  detail.scrollTo(0, 0);
}

if (viewer.showModal) {
  for (const image of document.querySelectorAll("figure img")) {
    const open = document.createElement("button");
    open.type = "button";
    open.setAttribute("aria-haspopup", "dialog");
    open.setAttribute("aria-label", "Enlarge image. " + image.alt);
    open.addEventListener("click", () => {
      detail.replaceChildren(image.cloneNode());
      viewer.showModal();
      setFit(false);
      detail.focus();
    });
    image.replaceWith(open);
    open.append(image);
  }
  fit.addEventListener("click", () => setFit(!detail.classList.contains("fit")));
  viewer.querySelector("#close").addEventListener("click", () => viewer.close());
  viewer.addEventListener("close", () => detail.replaceChildren());
}
