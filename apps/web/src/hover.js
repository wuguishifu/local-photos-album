// What albums and videos do while the pointer is on them, or while they have the keyboard's focus.

import { el, media } from "./dom.js";

const STEP = 500;
const FADE = 250;
const still = matchMedia("(prefers-reduced-motion: reduce)");

const active = new Set();

/** Ends whatever is going on. A page that's taken away never hears that the pointer left. */
export const stopAll = () => active.forEach((leave) => leave());

/** Calls `start` when the pointer or the focus arrives, and what that returned when it leaves. */
function whileActive(element, start) {
  let stop = null;
  const enter = () => {
    stop ??= start();
    active.add(leave);
  };
  const leave = () => {
    stop?.();
    stop = null;
    active.delete(leave);
  };
  // Touching something isn't hovering over it.
  element.addEventListener("pointerenter", (event) => event.pointerType !== "touch" && enter());
  element.addEventListener("pointerleave", leave);
  element.addEventListener("focus", () => element.matches(":focus-visible") && enter());
  element.addEventListener("blur", leave);
}

/** Fades through an album's pictures. `cover` already shows the first one. */
export function cyclePictures(card, cover, pictures) {
  if (pictures.length < 2) return;
  whileActive(card, () => {
    const [first, ...leftover] = cover.querySelectorAll("img");
    leftover.forEach((layer) => layer.remove());
    first.style.zIndex = 0;
    const layers = [first];
    for (const picture of pictures.slice(1)) {
      const layer = el("img", { src: media(picture, "thumb"), alt: "" });
      layer.style.zIndex = -1;
      layers.push(layer);
      cover.append(layer);
    }
    let current = 0;
    let top = 0;
    // The next picture fades in over the one before it, which stays, so the background never shows.
    const show = (index) => {
      current = index;
      layers[index].style.zIndex = ++top;
      if (!still.matches) layers[index].animate({ opacity: [0, 1] }, FADE);
    };
    const timer = setInterval(() => {
      const next = (current + 1) % layers.length;
      // Waits for a slow picture rather than fading to nothing.
      if (layers[next].complete) show(next);
    }, STEP);
    return () => {
      clearInterval(timer);
      if (current !== 0) show(0);
      const extra = layers.slice(1);
      setTimeout(() => extra.forEach((layer) => layer.remove()), FADE);
    };
  });
}

/** Plays a video's preview over its thumbnail. */
export function playPreview(cell, item) {
  whileActive(cell, () => {
    let video;
    // Not for a pointer that's only passing by.
    const timer = setTimeout(() => {
      video = el("video", { muted: true, loop: true, playsInline: true, src: media(item, "preview") });
      video.addEventListener("playing", () => video.classList.add("playing"));
      cell.querySelector("img").after(video);
      video.play().catch(() => {});
    }, 100);
    return () => {
      clearTimeout(timer);
      if (!video) return;
      video.remove();
      // Stops the download too.
      video.removeAttribute("src");
      video.load();
    };
  });
}
