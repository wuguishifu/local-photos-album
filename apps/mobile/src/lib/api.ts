// Talking to a library's server. The types are what `apps/server/src/browse.rs` sends.

import { getStatus, type TailnetState } from '@wuguishifu/expo-tsnet';

import {
  candidates,
  isOnTailnet,
  isSafe,
  pageTitle,
  sessionCookie,
} from './address';
import { endSession, getSession, type Library } from './libraries';
import { untilTailnetConnects } from './tailnet';

export type Picture = { id: number; version: number };

export type AlbumCard = {
  id: number;
  name: string;
  items: number;
  albums: number;
  previews: Picture[];
};

export type Album = {
  id: number;
  /** Empty for the library itself. */
  name: string;
  trail: { id: number; name: string }[];
  albums: AlbumCard[];
  items: number;
};

export type Item = {
  id: number;
  version: number;
  name: string;
  video: boolean;
  taken_at: number;
  taken_local: number | null;
  duration_ms: number | null;
  thumb: boolean;
  preview: boolean;
};

export type Page = { items: Item[]; next: string | null };

const TIMEOUT = 15_000;

export class HttpError extends Error {
  /** 0 if the server couldn't be reached. */
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TAILNET_PROBLEMS: Record<Exclude<TailnetState, 'running'>, string> = {
  stopped:
    'This address is on a tailnet. To reach it, sign in to Tailscale in the settings.',
  needsLogin:
    'This address is on a tailnet. To reach it, sign in to Tailscale in the settings.',
  needsMachineAuth:
    'This address is on a tailnet, and an admin of it has to approve this device first.',
  starting: 'This address is on a tailnet, and Tailscale is still connecting.',
};

/** The server is on a tailnet that the app isn't connected to. */
export class TailnetError extends HttpError {
  constructor(state: Exclude<TailnetState, 'running'>) {
    super(0, TAILNET_PROBLEMS[state]);
  }
}

type Options = { method?: string; body?: object; session?: string };

/**
 * Cookies are handled here rather than by the system, which has one jar for the whole app. It tells
 * servers apart by host but not by port or account, so libraries could get each other's sessions.
 */
async function send(
  url: string,
  options: Options = {},
  again = false,
): Promise<{ response: Response; text: string }> {
  const { method = 'GET', body, session } = options;
  const connected = getStatus().state === 'running';
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT);
  try {
    const response = await fetch(url, {
      method,
      credentials: 'omit',
      signal: abort.signal,
      headers: {
        'X-Photos': '1',
        ...(body && { 'Content-Type': 'application/json' }),
        ...(session && { Cookie: session }),
      },
      body: body && JSON.stringify(body),
    });
    // Read here, so that the timeout covers it too.
    return { response, text: await response.text() };
  } catch {
    // Sent as the app opened, before the tailnet was up: those fail at once instead of waiting for
    // it. Once it's up, they may get through.
    if (!connected && !again && (await untilTailnetConnects())) {
      return send(url, options, true);
    }
    const { state } = getStatus();
    if (state !== 'running' && isOnTailnet(new URL(url).hostname)) {
      throw new TailnetError(state);
    }
    throw new HttpError(0, "Can't reach the server.");
  } finally {
    clearTimeout(timer);
  }
}

function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const failure = (status: number, text: string) =>
  new HttpError(
    status,
    parse(text)?.error ?? `The server answered with an error (${status}).`,
  );

/** Gets something from a library's API. If its session has ended, the library is signed out. */
export async function get<T>(library: Library, path: string): Promise<T> {
  const session = getSession(library.id);
  if (!session) throw new HttpError(401, 'Not signed in.');
  const { response, text } = await send(`${library.url}/api/${path}`, {
    session,
  });
  if (response.status === 401) endSession(library.id, session);
  if (!response.ok) throw failure(response.status, text);
  const result = parse(text);
  // A login page that a proxy puts in front, for example.
  if (!result) {
    throw new HttpError(response.status, "The server's answer made no sense.");
  }
  return result;
}

/** Finds the server at an address as someone would type it. */
export async function findServer(
  typed: string,
): Promise<{ url: string; title: string | null }> {
  const urls = candidates(typed);
  if (!urls.length) throw new HttpError(0, "That address doesn't look right.");
  const tries = await Promise.allSettled(urls.map(probe));
  const found = tries.find((result) => result.status === 'fulfilled')?.value;
  if (!found) {
    const errors = tries.flatMap((result) =>
      result.status === 'rejected' ? [result.reason as HttpError] : [],
    );
    // One that answered says more than one that didn't.
    throw errors.find(({ status }) => status) ?? errors[0];
  }
  if (!isSafe(new URL(found), typed)) {
    throw new HttpError(
      0,
      'This server has no encryption (HTTPS), so others could read your password. To use it anyway, start the address with http://.',
    );
  }
  const title = await send(`${found}/`).then(
    ({ text }) => pageTitle(text),
    () => null,
  );
  return { url: found, title };
}

/** The server's origin, after any redirects, such as from HTTP to HTTPS. */
async function probe({ origin }: URL): Promise<string> {
  const { response, text } = await send(`${origin}/api/session`);
  if (response.status !== 401 || !parse(text)?.error) {
    throw new HttpError(
      response.status,
      "There's a server at that address, but it isn't a photo library.",
    );
  }
  return new URL(response.url || origin).origin;
}

/** Signs in and returns the session. */
export async function signIn(
  url: string,
  username: string,
  password: string,
): Promise<string> {
  const { response, text } = await send(`${url}/api/login`, {
    method: 'POST',
    body: { username, password },
  });
  if (!response.ok) throw failure(response.status, text);
  const session = sessionCookie(response.headers.get('Set-Cookie'));
  if (!session) throw new HttpError(0, "The server didn't start a session.");
  return session;
}

/** Ends a session on the server. It's forgotten here either way, so failing is fine. */
export function signOut({ id, url }: Library) {
  const session = getSession(id);
  if (!session) return;
  endSession(id, session);
  send(`${url}/api/logout`, { method: 'POST', session }).catch(() => {});
}

export type MediaKind = 'thumb' | 'display' | 'original';

/** An image or video source. The version changes when the file does, so caches never go stale. */
export const media = (
  library: Library,
  session: string,
  { id, version }: Picture,
  kind: MediaKind,
) => ({
  uri: `${library.url}/media/${id}/${kind}?v=${version}`,
  headers: { Cookie: session },
});
