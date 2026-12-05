/**
 * Appearance: the panel's own theme (T3 Code's built-in one by default) and colour scheme; T3 theme files can be
 * imported and themes edited in full. Colours are T3's 61 roles, applied as the same `--app-theme-*` variables T3 Code
 * uses. The panel does not follow the theme picked in T3: T3 keeps it in the app window's own storage.
 */
import { useSyncExternalStore } from 'react';

import { applyThemeCss } from '../../../src/t3/theme-css';
import {
  BUILT_IN_THEMES,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from '../../../src/t3/theme-palettes';
import { APP_THEME_VARIABLES, getThemeColorsForMode, themeIdFromName } from '../../../src/t3/theme-runtime';
import { readStored, writeStored } from './api';

/**
 * T3 Code's built-in dark theme as T3's own app paints it, which is not the palette file's values: T3 gives the standard
 * theme no theme id, so its stylesheet's dark block applies (`apps/web/src/index.css`): the canvas is black (T3's
 * `getStandardThemeColors` sets `canvas: "#000000"` too), the sidebar is the card surface, and the sidebar's rows and
 * controls are white at 3% (muted) and 4% (accent) over it, with the 8% border. So the thread list sits lighter than
 * the canvas in dark and darker in light, as in T3. The tints are written as the opaque colours they paint on the
 * surface, so the theme editor can show them.
 */
const T3_CODE_PAINTED_DARK: ThemeColors = {
  ...T3_CODE_DARK_THEME_COLORS,
  canvas: '#000000',
  sidebar: T3_CODE_DARK_THEME_COLORS.surface,
  sidebarControlSurface: '#181818',
  sidebarRowHover: '#1b1b1b',
  sidebarRowActive: '#1b1b1b',
  sidebarRowSelected: '#181818',
  sidebarBorder: '#242424',
};

export const STOCK_THEME: ThemeDefinition = {
  id: 't3-code',
  label: 'T3 Code',
  appearance: 'light',
  colors: T3_CODE_LIGHT_THEME_COLORS,
  variants: { dark: T3_CODE_PAINTED_DARK },
};

export type SchemeChoice = 'system' | 'light' | 'dark';

export interface AppearanceState {
  /** The id of the theme in use. */
  theme: string;
  scheme: SchemeChoice;
  custom: ThemeDefinition[];
}

const KEY = 'appearance.v1';
// A fresh install: T3 Code's built-in theme, light or dark as the system is.
let state: AppearanceState = { theme: STOCK_THEME.id, scheme: 'system', custom: [] };
let preview: { colors: ThemeColors; appearance: ThemeAppearance; css?: string } | undefined;
const listeners = new Set<() => void>();
const media = window.matchMedia('(prefers-color-scheme: dark)');

const notify = (): void => {
  for (const listener of listeners) listener();
};

export const allThemes = (): ThemeDefinition[] => allThemesWith(state.custom);

function allThemesWith(custom: readonly ThemeDefinition[]): ThemeDefinition[] {
  const seen = new Set<string>();
  return [STOCK_THEME, ...BUILT_IN_THEMES, ...custom].filter((theme) => {
    if (seen.has(theme.id)) return false;
    seen.add(theme.id);
    return true;
  });
}

function resolvedTheme(): ThemeDefinition {
  return allThemes().find((theme) => theme.id === state.theme) ?? STOCK_THEME;
}

function resolvedAppearance(theme: ThemeDefinition): ThemeAppearance {
  const appearance: ThemeAppearance = state.scheme === 'system' ? (media.matches ? 'dark' : 'light') : state.scheme;
  return getThemeColorsForMode(theme, appearance) === null ? theme.appearance : appearance;
}

function paint(): void {
  const root = document.documentElement;
  let colors: ThemeColors;
  let appearance: ThemeAppearance;
  let css: string | undefined;
  if (preview !== undefined) {
    ({ colors, appearance, css } = preview);
  } else {
    const theme = resolvedTheme();
    appearance = resolvedAppearance(theme);
    colors = getThemeColorsForMode(theme, appearance) ?? theme.colors;
    css = theme.css;
  }
  root.classList.toggle('dark', appearance === 'dark');
  root.style.colorScheme = appearance;
  for (const [role, value] of Object.entries(colors)) {
    root.style.setProperty(APP_THEME_VARIABLES[role as keyof ThemeColors], value);
  }
  applyThemeCss(css);
}

/**
 * A stored choice the panel can still draw: the theme in use is T3 Code's built-in one when the choice was "follow T3
 * Code" (which the panel no longer offers) or names a theme that is gone, such as one T3 used to share.
 */
function known(next: AppearanceState): AppearanceState {
  const theme = allThemesWith(next.custom).some((entry) => entry.id === next.theme) ? next.theme : STOCK_THEME.id;
  return theme === next.theme ? next : { ...next, theme };
}

export async function loadAppearance(): Promise<void> {
  const stored = await readStored<AppearanceState>(KEY);
  if (stored !== undefined) state = known({ ...state, ...stored });
  media.addEventListener('change', () => {
    paint();
    notify();
  });
  // A panel on another tab changed the theme.
  chrome.storage?.onChanged?.addListener((changes, area) => {
    const next = changes[KEY]?.newValue as AppearanceState | undefined;
    if (area !== 'local' || next === undefined || JSON.stringify(next) === JSON.stringify(state)) return;
    state = known({ ...state, ...next });
    paint();
    notify();
  });
  paint();
  notify();
}

function save(next: AppearanceState): void {
  state = next;
  void writeStored(KEY, next);
  paint();
  notify();
}

export const setTheme = (theme: string): void => save({ ...state, theme });
export const setScheme = (scheme: SchemeChoice): void => save({ ...state, scheme });

export function saveCustomTheme(theme: ThemeDefinition, select = true): void {
  const known = state.custom.findIndex((entry) => entry.id === theme.id);
  // An edit keeps the theme's place in the list.
  const custom = known === -1 ? [...state.custom, theme] : state.custom.map((entry, index) => (index === known ? theme : entry));
  save({ ...state, custom, theme: select ? theme.id : state.theme });
}

/**
 * A name and id no other theme has: `Name`, then `Name 2`, `Name 3`. `keepId` is the theme being edited, which may keep
 * its own.
 */
export function freeThemeName(wanted: string, keepId?: string): { id: string; label: string } {
  const taken = allThemes().filter((theme) => theme.id !== keepId);
  const base = wanted.trim().slice(0, 44) || 'My theme';
  // The slug is cut before the number goes on, so a long name still gets a different id each round.
  const slug = themeIdFromName(base).slice(0, 34);
  for (let number = 1; ; number += 1) {
    const label = number === 1 ? base : `${base} ${number}`;
    const id = keepId ?? (number === 1 ? `custom-${slug}` : `custom-${slug}-${number}`);
    if (!taken.some((theme) => theme.id === id || theme.label.toLowerCase() === label.toLowerCase())) return { id, label };
  }
}

/** Adds a theme from a file. The same file twice is one theme; a different theme under a used name gets a new one. */
export function importCustomTheme(theme: ThemeDefinition): string {
  const same = state.custom.find((entry) => entry.label === theme.label && JSON.stringify({ ...entry, id: '' }) === JSON.stringify({ ...theme, id: '' }));
  if (same !== undefined) {
    setTheme(same.id);
    return same.id;
  }
  const { id, label } = freeThemeName(theme.label);
  saveCustomTheme({ ...theme, id, label });
  return id;
}

export function removeCustomTheme(id: string): void {
  save({ ...state, custom: state.custom.filter((entry) => entry.id !== id), theme: state.theme === id ? STOCK_THEME.id : state.theme });
}

/** The theme in use as the panel paints it now: which one, in which scheme, and the colours it draws with. */
export function currentPalette(): { theme: ThemeDefinition; appearance: ThemeAppearance; colors: ThemeColors } {
  const theme = resolvedTheme();
  const appearance = resolvedAppearance(theme);
  return { theme, appearance, colors: getThemeColorsForMode(theme, appearance) ?? theme.colors };
}

/** Draws a draft without saving it. Pass nothing to go back to the saved theme. */
export function previewTheme(draft?: { colors: ThemeColors; appearance: ThemeAppearance; css?: string }): void {
  preview = draft;
  paint();
}

let version = 0;
listeners.add(() => {
  version += 1;
});

export function useAppearance(): AppearanceState & { themes: ThemeDefinition[]; activeId: string } {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return { ...state, themes: allThemes(), activeId: resolvedTheme().id };
}
