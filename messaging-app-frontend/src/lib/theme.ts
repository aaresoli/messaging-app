import { readStored, writeStored } from "./storage";

export type ThemeChoice = "light" | "dark" | "system";

declare global {
  interface Window {
    /** Defined in index.html, where it runs before the first paint. */
    applyTheme?: () => void;
  }
}

export const getThemeChoice = (): ThemeChoice => {
  const stored = readStored("theme");
  return stored === "light" || stored === "dark" ? stored : "system";
};

export const setThemeChoice = (choice: ThemeChoice) => {
  writeStored("theme", choice === "system" ? null : choice);
  window.applyTheme?.();
};
