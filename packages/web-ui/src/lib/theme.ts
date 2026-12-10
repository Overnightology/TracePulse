import { useSyncExternalStore } from "react";

/**
 * The light or dark theme, as `data-theme` on <html>. index.html sets it before the app loads,
 * from the saved choice or the system setting, so the page never flashes the other theme.
 * Every toggle goes through here, so they all agree.
 */
export type Theme = "light" | "dark";

const KEY = "tp-theme";
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme): void {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Storage can be blocked; the theme still holds for this visit
  }
  listeners.forEach((l) => l());
}

export function toggleTheme(): void {
  setTheme(getTheme() === "dark" ? "light" : "dark");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, () => "light");
}
