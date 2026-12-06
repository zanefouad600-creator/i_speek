import { create } from 'zustand';

/**
 * Minimal client-only UI state example.
 *
 * Zustand holds LOCAL client state only (e.g. preferences). Server state is
 * owned by TanStack Query and must never be duplicated in this store.
 * Feature stores follow the same rule and live next to their feature module
 * when a phase actually needs one.
 */
export type ThemePreference = 'system' | 'light' | 'dark';

export interface AppStoreState {
  themePreference: ThemePreference;
  setThemePreference: (preference: ThemePreference) => void;
  resetPreferences: () => void;
}

export const useAppStore = create<AppStoreState>()((set) => ({
  themePreference: 'system',
  setThemePreference: (themePreference) => set({ themePreference }),
  resetPreferences: () => set({ themePreference: 'system' }),
}));
