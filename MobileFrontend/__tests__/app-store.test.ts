import { useAppStore } from '@/stores/app-store';

describe('useAppStore', () => {
  beforeEach(() => {
    useAppStore.getState().resetPreferences();
  });

  it('defaults to the system theme preference', () => {
    expect(useAppStore.getState().themePreference).toBe('system');
  });

  it('updates and resets the theme preference', () => {
    useAppStore.getState().setThemePreference('dark');
    expect(useAppStore.getState().themePreference).toBe('dark');

    useAppStore.getState().resetPreferences();
    expect(useAppStore.getState().themePreference).toBe('system');
  });
});
