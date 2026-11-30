// App state shared by the views: who is logged in, their collections, the current one.
import { api, ApiClientError } from './api.ts';

export type Role = 'owner' | 'member';
export interface Collection {
  id: string;
  name: string;
  language: string;
  role: Role;
  member_count: number;
}
export interface Me {
  user: { id: string; email: string; name: string | null };
  collections: Collection[];
  current_collection_id: string | null;
}

export const state: { me: Me | null } = { me: null };

export const currentCollection = (): Collection | null =>
  state.me?.collections.find((c) => c.id === state.me?.current_collection_id) ?? null;

export const collectionById = (id: string): Collection | null => state.me?.collections.find((c) => c.id === id) ?? null;

export async function loadMe(): Promise<Me | null> {
  try {
    state.me = await api<Me>('GET', '/api/me');
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 401) state.me = null;
    else throw error;
  }
  return state.me;
}

/** Views listen for these to refresh. */
export const events = new EventTarget();
export const emit = (name: 'collection-changed' | 'logged-out') => events.dispatchEvent(new Event(name));

/** localStorage can be unavailable (private mode, blocked storage); the app works without it. */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  },
};
