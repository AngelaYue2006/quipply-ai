import { useCallback, useSyncExternalStore } from 'react';
import { EMPTY_DECK, type DeckEligibility, type DeckSort, type DeckState } from '../../../src/shared/swipe';

/**
 * Where the Swipe deck keeps its place: in memory (outside React, so leaving the page loses nothing) and mirrored to
 * localStorage (so a reload keeps it too). Every storage access is in try/catch; without storage the deck still
 * keeps its place until the tab closes. The card on top is also in the URL (#/swipe/<id>), replaced, not pushed.
 */

export type SwipeFilters = { category: string; eligibility: DeckEligibility; sort: DeckSort; practice: boolean };
export const DEFAULT_FILTERS: SwipeFilters = { category: '', eligibility: 'all', sort: 'recommended', practice: false };

type Stored = { v: 1; filters: SwipeFilters; decks: Record<string, DeckState & { at: number }> };
const KEY = 'quipply.swipe.v1';
const MAX_DECKS = 8;

function load(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Stored;
      if (s && s.v === 1 && s.decks && s.filters) return { ...s, filters: { ...DEFAULT_FILTERS, ...s.filters } };
    }
  } catch {
    // blocked or corrupt storage: start fresh
  }
  return { v: 1, filters: DEFAULT_FILTERS, decks: {} };
}

let store: Stored | null = null;
const listeners = new Set<() => void>();
const get = () => (store ??= load());

function save(next: Stored) {
  store = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // private window or full storage: the in-memory copy still keeps the place for this tab
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useSwipeFilters(): [SwipeFilters, (patch: Partial<SwipeFilters>) => void] {
  const filters = useSyncExternalStore(subscribe, () => get().filters);
  const set = useCallback((patch: Partial<SwipeFilters>) => save({ ...get(), filters: { ...get().filters, ...patch } }), []);
  return [filters, set];
}

export function useDeckState(signature: string): [DeckState, (next: DeckState | ((s: DeckState) => DeckState)) => void] {
  const state = useSyncExternalStore(subscribe, () => get().decks[signature] ?? EMPTY_DECK);
  const set = useCallback(
    (next: DeckState | ((s: DeckState) => DeckState)) => {
      const cur = get();
      const prev = cur.decks[signature] ?? EMPTY_DECK;
      const value = typeof next === 'function' ? next(prev) : next;
      if (value === prev) return;
      const decks = { ...cur.decks, [signature]: { ...value, at: Date.now() } };
      // Keep the most recently used decks only.
      const keys = Object.keys(decks).sort((a, b) => decks[b]!.at - decks[a]!.at);
      for (const k of keys.slice(MAX_DECKS)) delete decks[k];
      save({ ...cur, decks });
    },
    [signature],
  );
  return [state, set];
}

/** Put the top card in the URL without adding a history entry (a reload lands on it even with storage blocked). */
export function replaceSwipeHash(id: number | null) {
  const want = id === null ? '#/swipe' : `#/swipe/${id}`;
  if (window.location.hash !== want) {
    try {
      history.replaceState(history.state, '', want);
    } catch {
      // ignore: the in-memory place is enough
    }
  }
}

/** The card id in #/swipe/<id>, if any. */
export function swipeHashId(): number | null {
  const m = /^#\/swipe\/(\d+)/.exec(window.location.hash);
  return m ? Number(m[1]) : null;
}

/** Tests: forget the in-memory copy. */
export function resetSwipeStoreForTests() {
  store = null;
}
