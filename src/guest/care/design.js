import React, { createContext, useContext, useMemo, useState, useCallback } from 'react';
import { useColorScheme } from 'react-native';

export const palettes = {
  light: { background: '#FBFAF7', surface: '#FFFFFF', ink: '#112F55', body: '#233346', blue: '#2F66C9', muted: '#53657B', border: '#D6E0EB', mist: '#ECF3FA', accent: '#E7AA7E', onBlue: '#FFFFFF', success: '#286653', warning: '#754B18', warningSurface: '#FFF3DC', danger: '#A83543', dangerSurface: '#FAECEE' },
  dark: { background: '#101F31', surface: '#192C42', ink: '#E6EEF9', body: '#D2DEED', blue: '#A7C9FF', muted: '#A9BACD', border: '#3D526B', mist: '#243B57', accent: '#E7AA7E', onBlue: '#112F55', success: '#9CD5BE', warning: '#F1CD90', warningSurface: '#3D3121', danger: '#FFB7C0', dangerSurface: '#442C3A' },
};
const Theme = createContext({ scheme: 'light', colors: palettes.light, preference: 'system', setPreference: () => {} });
const Drafts = createContext(null);
export function DraftProvider({ children }) {
  const [values, setValues] = useState({});
  const clearDrafts = useCallback(() => setValues({}), []);
  const dropDrafts = useCallback((prefix) => setValues((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(prefix)))), []);
  return <Drafts.Provider value={{ values, setValues, clearDrafts, dropDrafts }}>{children}</Drafts.Provider>;
}
// Drafts survive in-app navigation, and disappear when the application process ends.
export function useDraft(key, initial, isActive = () => true) {
  const { values, setValues } = useContext(Drafts);
  const value = Object.prototype.hasOwnProperty.call(values, key) ? values[key] : initial;
  return [value, (next) => { if (isActive()) setValues((current) => isActive() ? ({ ...current, [key]: typeof next === 'function' ? next(Object.prototype.hasOwnProperty.call(current, key) ? current[key] : initial) : next }) : current); }];
}
export function ThemeProvider({ children }) {
  const system = useColorScheme(), [preference, setPreference] = useState('system');
  const scheme = preference === 'system' ? system === 'dark' ? 'dark' : 'light' : preference;
  const value = useMemo(() => ({ scheme, colors: palettes[scheme], preference, setPreference }), [scheme, preference]);
  return <Theme.Provider value={value}>{children}</Theme.Provider>;
}
export const useDesign = () => useContext(Theme);

export const useDraftControls = () => useContext(Drafts);
