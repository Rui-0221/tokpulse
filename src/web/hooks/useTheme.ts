import { useCallback, useEffect, useState } from 'react';

export type ThemeChoice = 'light' | 'dark' | 'system';
export type PaletteChoice = 'cool' | 'warm';

const THEME_STORAGE_KEY = 'tokpulse:theme';
const PALETTE_STORAGE_KEY = 'tokpulse:palette';

function getSystemTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStoredTheme(): ThemeChoice {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'dark' || val === 'light') return val;
  } catch {
    // Ignore storage errors
  }
  return 'system';
}

function readStoredPalette(): PaletteChoice {
  try {
    const val = localStorage.getItem(PALETTE_STORAGE_KEY);
    if (val === 'warm' || val === 'cool') return val;
  } catch {
    // Ignore storage errors
  }
  return 'cool';
}

function applyMetaColorScheme(choice: ThemeChoice): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) return;
  meta.content = choice === 'system' ? 'light dark' : choice;
}

function applyPalette(palette: PaletteChoice): void {
  document.documentElement.dataset.palette = palette;
}

/**
 * Manages BOTH:
 * 1) Dark/Light appearance via `modern-web-guidance` `dark-mode-toggle`:
 *    - Updates `<meta name="color-scheme">` paired with `:root:has(...)` + `light-dark()`.
 *    - Removes `localStorage` entry when returning to system default; never removes via `matchMedia`.
 * 2) Dual visual palette (`cool` Nordic Sky / Graphite Azure vs `warm` Sunlit Linen / Roasted Amber)
 *    persisted in `localStorage` and synchronized across tabs.
 */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(() => readStoredTheme());
  const [effective, setEffective] = useState<'light' | 'dark'>(() => {
    const c = readStoredTheme();
    return c === 'system' ? getSystemTheme() : c;
  });
  const [palette, setPaletteState] = useState<PaletteChoice>(() => readStoredPalette());

  useEffect(() => {
    applyMetaColorScheme(choice);
    setEffective(choice === 'system' ? getSystemTheme() : choice);
  }, [choice]);

  useEffect(() => {
    applyPalette(palette);
  }, [palette]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      if (readStoredTheme() === 'system') {
        setEffective(mq.matches ? 'dark' : 'light');
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === THEME_STORAGE_KEY) {
        const next: ThemeChoice =
          ev.newValue === 'dark' || ev.newValue === 'light' ? ev.newValue : 'system';
        setChoice(next);
        applyMetaColorScheme(next);
      } else if (ev.key === PALETTE_STORAGE_KEY) {
        const nextP: PaletteChoice = ev.newValue === 'warm' ? 'warm' : 'cool';
        setPaletteState(nextP);
        applyPalette(nextP);
      }
    };

    mq.addEventListener('change', onSystemChange);
    window.addEventListener('storage', onStorage);
    return () => {
      mq.removeEventListener('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggleTheme = useCallback(() => {
    const system = getSystemTheme();
    const currentEffective = choice === 'system' ? system : choice;
    const nextEffective: 'light' | 'dark' = currentEffective === 'dark' ? 'light' : 'dark';

    try {
      if (nextEffective === system) {
        localStorage.removeItem(THEME_STORAGE_KEY);
        setChoice('system');
      } else {
        localStorage.setItem(THEME_STORAGE_KEY, nextEffective);
        setChoice(nextEffective);
      }
    } catch {
      setChoice(nextEffective);
    }
  }, [choice]);

  const setPalette = useCallback((next: PaletteChoice) => {
    setPaletteState(next);
    applyPalette(next);
    try {
      localStorage.setItem(PALETTE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  return { choice, effective, toggleTheme, palette, setPalette };
}
