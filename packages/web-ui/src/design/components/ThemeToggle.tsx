import { toggleTheme, useTheme } from "../../lib/theme";

/** Switches between the light and dark theme. */
export function ThemeToggle() {
  const theme = useTheme();
  const label = `Switch to ${theme === "dark" ? "light" : "dark"} mode`;
  return (
    <button type="button" className="tp-theme-toggle" onClick={toggleTheme} title={label} aria-label={label}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.5v11a5.5 5.5 0 0 1 0-11z" />
      </svg>
    </button>
  );
}
