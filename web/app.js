// Signing in, and the pages: each shows the albums in an album, and then its photos and videos.

import { $, api, el, icon, media, notice, plural } from "./dom.js";
import { cyclePictures, playPreview, stopAll } from "./hover.js";
import { startScan, watchScan } from "./scan.js";
import * as viewer from "./viewer.js";

const main = $("#main");
const login = $("#login");
const title = document.title;
const PAGE = 100;
const byName = new Intl.Collator(undefined, { numeric: true }).compare;

/** Pages left behind, as they were, for going back to them. */
const visited = new Map();
const KEEP = 8;
/** Counts page loads, so one that's been overtaken by another knows not to show itself. */
let turn = 0;
let shown = location.pathname;
let observer;

history.scrollRestoration = "manual";

// Pages

async function showPage({ back = false, scroll = 0 } = {}) {
  const mine = ++turn;
  const path = location.pathname;
  const kept = back && visited.get(path);
  if (kept) return present(path, kept);

  let page;
  try {
    const id = path.match(/^\/albums\/(\d+)$/)?.[1];
    page = albumPage(await api(id ? `albums/${id}` : "albums"));
  } catch (error) {
    if (error.status === 401) return;
    const retry = el("button", { type: "button", textContent: "Try again", onclick: () => showPage() });
    const gone = error.status === 404;
    const home = el("a", { href: "/", textContent: "See all albums" });
    const text = gone ? "This album isn't here anymore." : error.message;
    page = { trail: [{ name: title, id: null }], name: gone ? "Not found" : "Something went wrong" };
    page.nodes = [message(text, gone ? home : retry)];
  }
  if (mine === turn) present(path, { ...page, scroll });
}

function present(path, page) {
  observer?.disconnect();
  stopAll();
  shown = path;
  main.replaceChildren(...page.nodes);
  main.page = page;
  $("#trail").replaceChildren(
    ...page.trail.map(({ id, name }) => el("a", { href: id === null ? "/" : `/albums/${id}`, textContent: name })),
    el("h1", { textContent: page.name }),
  );
  document.title = page.trail.length ? `${page.name} · ${title}` : title;
  login.hidden = true;
  $("#bar").hidden = false;
  scrollTo(0, page.scroll);
  page.resume?.();
}

/** Remembers the page that's being left. */
function leave() {
  if (!main.page) return;
  main.page.scroll = scrollY;
  visited.delete(shown);
  visited.set(shown, main.page);
  if (visited.size > KEEP) visited.delete(visited.keys().next().value);
}

function albumPage(album) {
  const top = !album.name;
  const page = {
    name: album.name || title,
    trail: top ? [] : [{ id: null, name: title }, ...album.trail],
    nodes: [],
  };
  if (album.albums.length) {
    const cards = album.albums.sort((a, b) => byName(a.name, b.name)).map(albumCard);
    page.nodes.push(el("section", { class: "albums", "aria-label": "Albums" }, ...cards));
  }
  if (album.items) {
    const { nodes, resume } = itemGrid(album);
    page.nodes.push(...nodes);
    page.resume = resume;
  }
  if (!page.nodes.length) {
    const scan = el("button", { type: "button", class: "primary", textContent: "Scan the library", onclick: startScan });
    page.nodes.push(message("There are no photos or videos here yet. A scan adds what's in the library.", scan));
  }
  return page;
}

const message = (text, action) => el("div", { class: "message" }, el("p", { textContent: text }), action);

function albumCard({ id, name, items, albums, previews }) {
  const cover = el("div", { class: "cover" }, icon("picture"));
  if (previews.length) cover.append(el("img", { src: media(previews[0], "thumb"), alt: "", loading: "lazy" }));
  const counts = [albums && plural(albums, "album"), plural(items, "item")].filter(Boolean).join(" · ");
  const card = el("a", { class: "album", href: `/albums/${id}` }, cover);
  card.append(el("strong", { textContent: name }), el("span", { textContent: counts }));
  cyclePictures(card, cover, previews);
  return card;
}

/** An album's photos and videos, which load as they're scrolled to. */
function itemGrid(album) {
  const items = [];
  const grid = el("section", { class: "items", "aria-label": "Photos and videos" });
  const more = el("div", { class: "more" });
  let after = "";
  let loading = null;

  const load = async () => {
    try {
      const page = await api(`albums/${album.id}/items?limit=${PAGE}${after}`);
      grid.append(...page.items.map((item, i) => itemCell(item, items.length + i)));
      items.push(...page.items);
      after = page.next && `&after=${page.next}`;
      // Scans can add to an album or take from it after it was counted.
      source.total = after === null ? items.length : Math.max(album.items, items.length + 1);
      more.replaceChildren();
      watch();
    } catch (error) {
      if (error.status === 401) return;
      const retry = el("button", { type: "button", textContent: "Try again", onclick: loadMore });
      more.replaceChildren(el("p", { textContent: error.message }), retry);
    }
  };
  const loadMore = () => {
    if (after === null) return Promise.resolve();
    return (loading ??= load().finally(() => (loading = null)));
  };
  // Observing anew reports whether the end is near right now, even if nothing has moved.
  const watch = () => {
    if (!more.isConnected) return;
    observer?.disconnect();
    if (after === null) return;
    observer = new IntersectionObserver(([entry]) => entry.isIntersecting && loadMore(), { rootMargin: "1500px" });
    observer.observe(more);
  };

  const source = {
    items,
    total: album.items,
    loadMore,
    closed(index) {
      grid.children[index]?.scrollIntoView({ block: "nearest" });
      grid.children[index]?.focus({ preventScroll: true });
    },
  };
  const itemCell = (item, index) => {
    const label = item.video ? `${item.name}, video` : item.name;
    const cell = el("button", { type: "button", class: "item", "aria-label": label, title: item.name });
    cell.append(icon(item.video ? "play" : "picture"));
    if (item.thumb) cell.append(el("img", { src: media(item, "thumb"), alt: "", loading: "lazy", decoding: "async" }));
    else cell.append(el("span", { class: "name", textContent: item.name }));
    if (item.video) cell.append(el("span", { class: "badge" }, icon("play"), duration(item.duration_ms)));
    if (item.preview) playPreview(cell, item);
    cell.addEventListener("click", () => viewer.open(source, index));
    return cell;
  };
  return { nodes: [grid, more], resume: watch };
}

function duration(ms) {
  if (ms === null) return "Video";
  const seconds = Math.max(1, Math.round(ms / 1000));
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  if (!parts[0]) parts.shift();
  return parts.map((part, i) => (i ? String(part).padStart(2, "0") : part)).join(":");
}

// Moving between pages

document.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (!link || event.defaultPrevented || event.button || link.hasAttribute("download")) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.origin !== location.origin) return;
  event.preventDefault();
  leave();
  history.pushState(null, "", link.href);
  showPage();
});

addEventListener("popstate", () => {
  if (viewer.isOpen()) viewer.closeNow();
  if (location.pathname === shown) return;
  leave();
  showPage({ back: true });
});

// Scans

/** Whether a scan has changed something since this page was loaded. */
let stale = false;
let refreshed = 0;
let processedThen = -1;

/** Shows what's changed, unless that would pull the page out from under someone. */
function refresh(hovering) {
  const busy = viewer.isOpen() || scrollY > 200 || hovering || main.querySelector(":focus-visible");
  if (busy || $("#bar").hidden) return;
  stale = false;
  refreshed = Date.now();
  showPage({ scroll: scrollY });
}

addEventListener("scan-progress", ({ detail: { processed, walked } }) => {
  if (!walked || processed === processedThen) return;
  processedThen = processed;
  visited.clear();
  stale = true;
});
addEventListener("scan-finished", () => {
  visited.clear();
  stale = true;
  refresh(false);
});
// Every so often while a scan runs, and once someone's done with what they were looking at.
setInterval(() => {
  if (stale && Date.now() - refreshed > 10_000) refresh(main.querySelector(":hover.album, :hover.item"));
}, 1000);

// Signing in and out

addEventListener("signed-out", () => {
  turn++;
  if (viewer.isOpen()) viewer.closeNow();
  observer?.disconnect();
  visited.clear();
  main.replaceChildren();
  main.page = null;
  $("#bar").hidden = true;
  document.title = title;
  if (login.hidden) {
    login.hidden = false;
    login.username.focus();
  }
});

login.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("button", login);
  const error = $(".error", login);
  error.textContent = "";
  submit.disabled = true;
  try {
    await api("login", {
      method: "POST",
      body: { username: login.username.value, password: login.password.value },
    });
    login.reset();
    start();
  } catch (problem) {
    error.textContent = problem.message;
    login.password.select();
  } finally {
    submit.disabled = false;
  }
});

$("#logout").addEventListener("click", async () => {
  try {
    await api("logout", { method: "POST" });
    dispatchEvent(new Event("signed-out"));
  } catch (error) {
    notice(error.message);
  }
});

function start() {
  showPage();
  watchScan();
}

start();
