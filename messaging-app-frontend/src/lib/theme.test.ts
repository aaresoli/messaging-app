import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getThemeChoice, setThemeChoice } from "./theme";

// The script that index.html runs before the first paint.
const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync("index.html", "utf8"))?.[1] ?? "";

describe("theme", () => {
  const system = { matches: false, addEventListener: vi.fn() };
  const shown = () => document.documentElement.dataset.theme;

  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = '<meta name="theme-color">';
    system.matches = false;
    vi.stubGlobal("matchMedia", () => system);
  });

  it("follows the system until a theme is picked, and again after", () => {
    system.matches = true;
    new Function(script)();
    expect(shown()).toBe("dark");
    setThemeChoice("light");
    expect(shown()).toBe("light");
    expect(getThemeChoice()).toBe("light");
    setThemeChoice("system");
    expect(shown()).toBe("dark");
    expect(getThemeChoice()).toBe("system");
  });

  it("starts with the remembered theme", () => {
    localStorage.setItem("theme", "dark");
    new Function(script)();
    expect(shown()).toBe("dark");
  });
});
