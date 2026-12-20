// Small helpers the other files share.

export const $ = (selector, root = document) => root.querySelector(selector);

/** An element with properties set and children added. `class` and `aria-*` are attributes. */
export function el(tag, properties = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(properties)) {
    if (name === "class" || name.includes("-")) element.setAttribute(name, value);
    else element[name] = value;
  }
  element.append(...children);
  return element;
}

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.append(document.createElementNS("http://www.w3.org/2000/svg", "use"));
  svg.firstChild.setAttribute("href", `#${name}`);
  return svg;
}

export const media = ({ id, version }, kind) => `/media/${id}/${kind}?v=${version}`;

export const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Calls the API. A 401 also sends a `signed-out` event, whoever was calling. */
export async function api(path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: { "X-Photos": "1", ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new HttpError(0, "Can't reach the server.");
  }
  const result = response.headers.get("Content-Type")?.includes("json") ? await response.json() : null;
  if (response.ok) return result;
  if (response.status === 401) dispatchEvent(new Event("signed-out"));
  throw new HttpError(response.status, result?.error ?? `The server answered with an error (${response.status}).`);
}

let noticeTimer;
export function notice(text) {
  $("#notice").textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("#notice").textContent = ""), 6000);
}
