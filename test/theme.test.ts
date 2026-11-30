import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  THEMES,
  THEME_SCRIPT,
  THEME_STORAGE_KEY,
  isTheme,
  resolveTheme,
} from "../src/theme.js";

test("resolveTheme follows the OS only for the system choice", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("dark", true), "dark");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("light", false), "light");
});

test("isTheme accepts exactly the listed themes", () => {
  for (const theme of THEMES) assert.equal(isTheme(theme), true, theme);
  for (const value of ["", "Dark", "auto", null, undefined, 1])
    assert.equal(isTheme(value), false, String(value));
});

function runThemeScript(
  stored: string | null,
  prefersDark: boolean,
  blocked = false,
) {
  const document = { documentElement: { dataset: { theme: "light" } } };
  runInNewContext(THEME_SCRIPT, {
    document,
    localStorage: {
      getItem(key: string) {
        assert.equal(key, THEME_STORAGE_KEY);
        if (blocked) throw new Error("Storage denied");
        return stored;
      },
    },
    window: {
      matchMedia(query: string) {
        assert.equal(query, "(prefers-color-scheme: dark)");
        return { matches: prefersDark };
      },
    },
  });
  return document.documentElement.dataset.theme;
}

test("the pre-paint script resolves stored preferences and defaults to system", () => {
  for (const stored of [...THEMES, null, "invalid"]) {
    for (const prefersDark of [false, true]) {
      assert.equal(
        runThemeScript(stored, prefersDark),
        resolveTheme(isTheme(stored) ? stored : "system", prefersDark),
      );
    }
  }
});

test("the pre-paint script follows the system when storage access is denied", () => {
  assert.equal(runThemeScript(null, true, true), "dark");
  assert.equal(runThemeScript(null, false, true), "light");
});
