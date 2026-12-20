// The libraries that were added, and the session for each. Every library is its own server with its
// own accounts, so sessions are kept apart: one Keychain entry each, sent only to that library.

import * as SecureStore from 'expo-secure-store';
import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';

export type Library = {
  id: string;
  name: string;
  /** The server's origin, without a slash at the end. */
  url: string;
  username: string;
};

type State = {
  libraries: Library[];
  currentId: string | null;
  /** Cookies by library id, as `name=token`. A library without one is signed out. */
  sessions: Record<string, string>;
};

const STORAGE_KEY = 'libraries';
const sessionKey = (id: string) => `session.${id}`;
/** Sessions stay on this device, and out of backups that could be restored to another. */
const KEYCHAIN = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

let state = load();
const listeners = new Set<() => void>();

function load(): State {
  const { libraries, currentId } = loadList();
  const sessions: State['sessions'] = {};
  for (const { id } of libraries) {
    try {
      const session = SecureStore.getItem(sessionKey(id), KEYCHAIN);
      if (session) sessions[id] = session;
    } catch (error) {
      // Signing in again replaces it.
      console.warn(`Couldn't read the session for ${id}`, error);
    }
  }
  return { libraries, currentId, sessions };
}

function loadList(): Omit<State, 'sessions'> {
  const stored = Storage.getItemSync(STORAGE_KEY);
  try {
    if (stored) return JSON.parse(stored);
  } catch (error) {
    // Starting over beats crashing every time the app is opened.
    console.error("Couldn't read the list of libraries", error);
  }
  return { libraries: [], currentId: null };
}

function update(next: Partial<State>) {
  state = { ...state, ...next };
  const { libraries, currentId } = state;
  Storage.setItemSync(STORAGE_KEY, JSON.stringify({ libraries, currentId }));
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const useStore = () => useSyncExternalStore(subscribe, () => state);

export const useLibraries = () => useStore().libraries;

export function useCurrentLibrary(): Library | undefined {
  const { libraries, currentId } = useStore();
  return libraries.find(({ id }) => id === currentId) ?? libraries[0];
}

export const useLibrary = (id: string): Library | undefined =>
  useStore().libraries.find((library) => library.id === id);

export const useSession = (id: string): string | undefined =>
  useStore().sessions[id];

export const getLibraries = () => state.libraries;
export const getSession = (id: string): string | undefined =>
  state.sessions[id];

export const selectLibrary = (id: string) => update({ currentId: id });

/** Adds a library that's been signed in to, and goes to it. */
export function addLibrary(library: Omit<Library, 'id'>, session: string) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  SecureStore.setItem(sessionKey(id), session, KEYCHAIN);
  update({
    libraries: [...state.libraries, { id, ...library }],
    currentId: id,
    sessions: { ...state.sessions, [id]: session },
  });
}

export function renameLibrary(id: string, name: string) {
  update({
    libraries: state.libraries.map((library) =>
      library.id === id ? { ...library, name } : library,
    ),
  });
}

export function startSession(id: string, username: string, session: string) {
  SecureStore.setItem(sessionKey(id), session, KEYCHAIN);
  update({
    libraries: state.libraries.map((library) =>
      library.id === id ? { ...library, username } : library,
    ),
    sessions: { ...state.sessions, [id]: session },
  });
}

/** Forgets a session, unless it's been replaced by another since. */
export function endSession(id: string, session: string) {
  if (state.sessions[id] !== session) return;
  forget(id);
  const { [id]: _, ...sessions } = state.sessions;
  update({ sessions });
}

export function removeLibrary(id: string) {
  forget(id);
  const { [id]: _, ...sessions } = state.sessions;
  update({
    libraries: state.libraries.filter((library) => library.id !== id),
    currentId: state.currentId === id ? null : state.currentId,
    sessions,
  });
}

function forget(id: string) {
  SecureStore.deleteItemAsync(sessionKey(id), KEYCHAIN).catch((error) =>
    console.warn(`Couldn't delete the session for ${id}`, error),
  );
}
