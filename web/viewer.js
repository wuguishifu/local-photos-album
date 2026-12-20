// One photo or video at a time, over the whole page.

import { $, el, media } from "./dom.js";

const dialog = $("#viewer");
const stage = $(".stage", dialog);
const button = (name) => $(`[data-do="${name}"]`, dialog);

let list = null;
let index = 0;

export const isOpen = () => list !== null;

/**
 * Opens the viewer. `source` has the `items` so far, the `total` there will be, `loadMore()` to
 * get more of them, and `closed(index)` to call at the end.
 */
export function open(source, at) {
  list = source;
  // An entry of its own, so that going back closes the viewer rather than leaving the album.
  history.pushState({ viewer: true }, "");
  dialog.showModal();
  document.documentElement.style.overflow = "hidden";
  show(at);
}

/** Closes the viewer by going back, which is what `closeNow` is then called for. */
const close = () => history.back();

export function closeNow() {
  const { closed } = list;
  list = null;
  clear();
  dialog.close();
  document.documentElement.style.overflow = "";
  closed(index);
}

function clear() {
  const video = $("video", stage);
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  stage.replaceChildren();
}

function show(at) {
  index = at;
  const item = list.items[index];
  clear();
  const failed = (text) => stage.replaceChildren(el("p", { textContent: text }));
  if (item.video) {
    const video = el("video", {
      src: media(item, "original"),
      controls: true,
      autoplay: true,
      playsInline: true,
      onerror: () => failed("This browser can't play this video. You can still download it."),
    });
    stage.append(video);
  } else {
    stage.append(
      el("img", {
        src: media(item, "display"),
        alt: item.name,
        draggable: false,
        onerror: () => failed("This photo can't be shown. You can still download it."),
      }),
    );
  }

  $(".caption strong", dialog).textContent = item.name;
  $(".caption span", dialog).textContent = `${date(item)} · ${index + 1} of ${list.total}`;
  button("download").href = media(item, "original");
  button("download").download = item.name;
  button("previous").hidden = index === 0;
  button("next").hidden = index + 1 >= list.total;

  // The neighbors, so that going to them is instant.
  for (const near of [list.items[index + 1], list.items[index - 1]]) {
    if (near && !near.video) new Image().src = media(near, "display");
  }
  if (index + 5 >= list.items.length) list.loadMore();
}

function date({ taken_at, taken_local }) {
  // The clock where it was taken if the file has that, and otherwise the moment, on this one's.
  const format = { dateStyle: "long", timeStyle: "short", ...(taken_local !== null && { timeZone: "UTC" }) };
  return new Date((taken_local ?? taken_at) * 1000).toLocaleString(undefined, format);
}

async function move(by) {
  const from = list;
  const to = index + by;
  if (to < 0 || to >= from.total) return;
  if (to >= from.items.length) await from.loadMore();
  if (list === from && to < from.items.length) show(to);
}

button("close").addEventListener("click", close);
button("previous").addEventListener("click", () => move(-1));
button("next").addEventListener("click", () => move(1));
stage.addEventListener("click", (event) => event.target === stage && close());
// Escape
dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  close();
});
// Browsers close a dialog without asking if Escape is pressed again before anything else is.
dialog.addEventListener("close", () => isOpen() && close());
dialog.addEventListener("keydown", (event) => {
  // A focused video uses the arrows to seek.
  if (event.target.tagName === "VIDEO" || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "ArrowLeft") move(-1);
  if (event.key === "ArrowRight") move(1);
});

let touch = null;
stage.addEventListener("touchstart", (event) => {
  touch = event.touches.length === 1 ? event.touches[0] : null;
});
stage.addEventListener("touchend", (event) => {
  // Zoomed in, a swipe looks around the photo.
  if (!touch || (visualViewport?.scale ?? 1) > 1.05) return;
  const x = event.changedTouches[0].clientX - touch.clientX;
  const y = event.changedTouches[0].clientY - touch.clientY;
  if (Math.abs(x) > 50 && Math.abs(x) > 2 * Math.abs(y)) move(x < 0 ? 1 : -1);
});
