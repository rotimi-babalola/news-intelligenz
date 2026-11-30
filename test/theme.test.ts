import assert from "node:assert/strict";
import { test } from "node:test";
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

test("the pre-paint script reads the same key and resolves the same values", () => {
  assert.ok(THEME_SCRIPT.includes(JSON.stringify(THEME_STORAGE_KEY)));
  assert.ok(THEME_SCRIPT.includes('"(prefers-color-scheme: dark)"'));
  assert.ok(
    THEME_SCRIPT.includes('"light"') && THEME_SCRIPT.includes('"dark"'),
  );
  assert.ok(THEME_SCRIPT.includes("document.documentElement.dataset.theme"));
});
