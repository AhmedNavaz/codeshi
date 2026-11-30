// The control room: Codeshi's colours (public/editor-theme.css) on near-black glass by default, with the warm Graphite and
// the cream-paper Light as choices. Vermilion, the red of the seal, marks the main action, what's live and what's selected.
// The app's appearance is its own, as the phone page's is, so it doesn't change the computer's.
import * as SecureStore from 'expo-secure-store';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';

export type AppearanceChoice = 'system' | 'light' | 'dark' | 'graphite';
export type Palette = {
  name: 'light' | 'dark' | 'graphite'; dark: boolean;
  bg: string; grouped: string; panel: string; raised: string; input: string; strong: string;
  border: string; borderStrong: string; text: string; textStrong: string; muted: string; faint: string;
  accent: string; accentStrong: string; onAccent: string; accentBg: string;
  success: string; successBg: string; warning: string; warningBg: string; warningBorder: string; danger: string; dangerBg: string; dangerBorder: string;
  info: string; infoBg: string;
  agents: Record<string, string>;
  // Cards cast a soft shadow on paper and a faint glow on black.
  shadow: string; shadowOpacity: number;
};

const glass = (alpha: number) => `rgba(255,255,255,${alpha})`;
const dark: Palette = {
  name: 'dark', dark: true,
  bg: '#08080a', grouped: '#08080a', panel: '#0f0f12', raised: glass(0.045), input: glass(0.06), strong: glass(0.1),
  border: glass(0.08), borderStrong: glass(0.16), text: '#d8d2c8', textStrong: '#f6f1e8', muted: '#8b8479', faint: '#57524b',
  accent: '#ef4a2e', accentStrong: '#d63d23', onAccent: '#fff7f0', accentBg: 'rgba(239,74,46,0.14)',
  success: '#5ad08b', successBg: 'rgba(90,208,139,0.13)', warning: '#f2b84b', warningBg: 'rgba(242,184,75,0.12)', warningBorder: 'rgba(242,184,75,0.38)',
  danger: '#ff6b7f', dangerBg: 'rgba(255,107,127,0.12)', dangerBorder: 'rgba(255,107,127,0.36)',
  info: '#8ab4f8', infoBg: 'rgba(138,180,248,0.13)',
  agents: { codex: '#4ec9b0', claude: '#e3a47a', gemini: '#8ab4f8' },
  shadow: '#000000', shadowOpacity: 0.5,
};
const graphite: Palette = {
  ...dark, name: 'graphite',
  bg: '#161411', grouped: '#161411', panel: '#1d1a17', raised: 'rgba(255,240,220,0.05)', input: 'rgba(255,240,220,0.07)', strong: 'rgba(255,240,220,0.11)',
  border: 'rgba(255,240,220,0.08)', borderStrong: 'rgba(255,240,220,0.17)', text: '#d6cec2', textStrong: '#f4ede1', muted: '#9a9084', faint: '#5f584f',
};
const light: Palette = {
  name: 'light', dark: false,
  bg: '#f6f2eb', grouped: '#f6f2eb', panel: '#efe9df', raised: '#fffdf9', input: '#ffffff', strong: '#ece5da',
  border: 'rgba(29,26,23,0.08)', borderStrong: 'rgba(29,26,23,0.16)', text: '#3d362f', textStrong: '#1d1a17', muted: '#766c60', faint: '#b3a896',
  accent: '#d9381e', accentStrong: '#bf3019', onAccent: '#fffaf2', accentBg: 'rgba(217,56,30,0.10)',
  success: '#23803a', successBg: 'rgba(35,128,58,0.10)', warning: '#a26a00', warningBg: 'rgba(191,138,0,0.11)', warningBorder: 'rgba(191,138,0,0.38)',
  danger: '#b51f45', dangerBg: 'rgba(181,31,69,0.08)', dangerBorder: 'rgba(181,31,69,0.3)',
  info: '#1757b0', infoBg: 'rgba(23,87,176,0.09)',
  agents: { codex: '#0b7a62', claude: '#a4552a', gemini: '#1757b0' },
  shadow: '#3a2a14', shadowOpacity: 0.08,
};

export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });
export const rounded = Platform.select({ ios: 'ui-rounded', default: undefined });

const KEY = 'codeshi.appearance';
type Value = { colors: Palette; choice: AppearanceChoice; choose(choice: AppearanceChoice): void };
const ThemeContext = createContext<Value>({ colors: dark, choice: 'dark', choose: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  // Dark first: the control room is near-black until you choose otherwise.
  const [choice, setChoice] = useState<AppearanceChoice>('dark');
  useEffect(() => { SecureStore.getItemAsync(KEY).then(saved => { if (saved === 'light' || saved === 'dark' || saved === 'graphite' || saved === 'system') setChoice(saved); }).catch(() => {}); }, []);
  // Native bars, menus and sheets follow the same choice.
  useEffect(() => { Appearance.setColorScheme(choice === 'system' ? 'unspecified' : choice === 'light' ? 'light' : 'dark'); }, [choice]);
  const value = useMemo<Value>(() => {
    const colors = choice === 'graphite' ? graphite : choice === 'dark' ? dark : choice === 'light' ? light : system === 'light' ? light : dark;
    return { colors, choice, choose: next => { setChoice(next); SecureStore.setItemAsync(KEY, next).catch(() => {}); } };
  }, [choice, system]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
export const useColors = () => useContext(ThemeContext).colors;
