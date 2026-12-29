import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = process.cwd();
const css = readFileSync(join(root, "app", "globals.css"), "utf8");

function block(selector: string, source = css): string {
  const start = source.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `missing CSS block: ${selector}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0)
      return source.slice(open + 1, i);
  }
  throw new Error(`unclosed CSS block: ${selector}`);
}

function tokens(body: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of body.matchAll(/(--ka-[a-z0-9-]+)\s*:\s*([^;]+);/g))
    found.set(match[1] as string, (match[2] as string).trim());
  return found;
}

const light = tokens(block(":root"));
const dark = tokens(block(':root[data-theme="dark"]'));
const isColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);
const colorKeys = (map: Map<string, string>) =>
  [...map]
    .filter(([, value]) => isColor(value))
    .map(([key]) => key)
    .sort();

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (foreground: string, background: string) => {
  const [high, low] = [luminance(foreground), luminance(background)].sort(
    (a, b) => b - a,
  ) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

// [pair, foreground, background, minimum]. Text is 4.5 (WCAG 1.4.3); focus,
// caret and scrollbar are non-text at 3.0 (1.4.11); borders that only divide
// content are decorative and only need to be visible.
const pairs: [string, string, string, number][] = [
  ["body text", "ink", "canvas", 4.5],
  ["answer link", "ask-link", "canvas", 4.5],
  ["answer card text", "ink", "ask-card", 4.5],
  ["answer card muted", "muted", "ask-card", 4.5],
  ["answer card link", "ask-link", "ask-card", 4.5],
  ["answer note text", "ink", "ask-note", 4.5],
  ["answer note muted", "muted", "ask-note", 4.5],
  ["card text", "ink", "surface", 4.5],
  ["text on ground", "ink", "stone", 4.5],
  ["muted text", "muted", "canvas", 4.5],
  ["muted card text", "muted", "surface", 4.5],
  ["button label", "on-dark", "primary", 4.5],
  ["footer note", "on-dark-soft", "primary", 4.5],
  ["link on ground", "accent", "canvas", 4.5],
  ["link on card", "accent", "surface", 4.5],
  ["error text", "error", "canvas", 4.5],
  ["alert text", "warn", "warn-surface", 4.5],
  ["selection text", "ink", "pale-green", 4.5],
  ["source link", "blue", "canvas", 4.5],
  ["source link on stone", "blue", "stone", 4.5],
  ["source link on passage", "blue", "pale-green", 4.5],
  ["source muted on stone", "muted", "stone", 4.5],
  ["source muted on passage", "muted", "pale-green", 4.5],
  ["source footer accent", "accent", "stone", 4.5],
  ["divider", "hairline", "canvas", 1.2],
  ["card edge", "hairline", "surface", 1.2],
  ["alert edge", "warn-line", "warn-surface", 1.2],
  ["focus ring", "focus", "canvas", 3],
  ["input focus ring", "focus-input", "canvas", 3],
  ["caret", "blue", "canvas", 3],
  ["scrollbar thumb", "slate", "canvas", 2.5],
];

test("both themes define the same colour tokens", () => {
  assert.deepEqual(colorKeys(dark), colorKeys(light));
});

test("every colour used by the reader is defined", () => {
  const modules = [
    join(root, "app", "(reader)", "reader.module.css"),
    join(root, "app", "(reader)", "access", "access.module.css"),
    join(root, "app", "(reader)", "_components", "scroll-area.module.css"),
    join(root, "app", "(reader)", "ask", "ask.module.css"),
    join(root, "app", "(reader)", "ask", "ask-reading.module.css"),
    join(root, "app", "(reader)", "ask", "proceedings-summary.module.css"),
    join(root, "app", "(reader)", "ask", "answer-summary.module.css"),
    join(root, "app", "(reader)", "ask", "simple-answer.module.css"),
    join(root, "app", "(reader)", "source", "source.module.css"),
  ];
  const used = new Set<string>();
  for (const file of modules) {
    const css = readFileSync(file, "utf8");
    for (const match of css.matchAll(/var\(--ka-[a-z0-9-]+\)/g))
      used.add((match[0] as string).slice(4, -1));
  }
  for (const name of used) assert.ok(light.has(name), name);
});

test("contrast holds in both themes", (t) => {
  const report = Boolean(process.env.THEME_REPORT);
  for (const [name, theme] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    if (report) t.diagnostic(`${name}`);
    for (const [pair, foreground, background, minimum] of pairs) {
      const fg = theme.get(`--ka-${foreground}`);
      const bg = theme.get(`--ka-${background}`);
      assert.ok(fg && bg, `${name}: ${foreground} on ${background}`);
      const ratio = contrast(fg as string, bg as string);
      if (report)
        t.diagnostic(
          `${name.padEnd(5)} ${pair.padEnd(18)} ${ratio.toFixed(2).padStart(5)} (min ${minimum})`,
        );
      assert.ok(
        ratio >= minimum,
        `${name}: ${pair} is ${ratio.toFixed(2)}:1, needs ${minimum}:1`,
      );
    }
  }
});

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (entry.name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

test("Tailwind utilities map to a token and no palette class is left", () => {
  const theme = block("@theme inline");
  const mapped = new Set(
    [...theme.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map(
      (match) => match[1] as string,
    ),
  );
  const semantic =
    /\b(?:bg|text|border)-(canvas|surface|ground|ink|muted|hairline|accent|warn-surface|warn-line|warn)\b/g;
  const palette =
    /\b(?:bg|text|border|ring|divide|outline|fill|stroke|decoration|placeholder|caret)-(?:stone|amber|emerald|slate|gray|neutral|zinc|red|orange|yellow|lime|green|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b|\b(?:bg|text|border)-(?:white|black)\b/g;

  for (const file of sourceFiles(join(root, "app"))) {
    const source = readFileSync(file, "utf8");
    assert.deepEqual(source.match(palette), null, file);
    for (const match of source.matchAll(semantic))
      assert.ok(mapped.has(match[1] as string), `${file}: ${match[0]}`);
  }
});

test("view transitions keep pointer events interactive, suppress root animation, and honor reduced motion", () => {
  assert.match(css, /::view-transition\s*\{[^}]*pointer-events\s*:\s*none\s*;/);
  assert.match(
    css,
    /::view-transition-group\(root\)[\s\S]*::view-transition-old\(root\)[\s\S]*::view-transition-new\(root\)\s*\{[^}]*animation\s*:\s*none\s*;/,
  );
  const reducedMotion = block("@media (prefers-reduced-motion: reduce)");
  assert.match(reducedMotion, /::view-transition-old\(\*\)/);
  assert.match(reducedMotion, /::view-transition-new\(\*\)/);
  assert.match(reducedMotion, /::view-transition-group\(\*\)/);
  assert.match(reducedMotion, /animation-duration\s*:\s*0s\s*!important\s*;/);
  assert.match(reducedMotion, /animation-delay\s*:\s*0s\s*!important\s*;/);
});

test("all reader pages share the home canvas background", () => {
  assert.equal(light.has("--ka-ask-bg"), false);
  assert.equal(dark.has("--ka-ask-bg"), false);
  assert.match(block("body"), /background\s*:\s*var\(--ka-canvas\)\s*;/);

  const pageModules = [
    join(root, "app", "(reader)", "reader.module.css"),
    join(root, "app", "(reader)", "ask", "ask.module.css"),
    join(root, "app", "(reader)", "source", "source.module.css"),
  ];
  for (const file of pageModules) {
    const source = readFileSync(file, "utf8");
    assert.match(
      block(".page", source),
      /background\s*:\s*var\(--ka-canvas\)\s*;/,
      `${file}: .page should use --ka-canvas`,
    );
  }

  const navModules = [
    join(root, "app", "(reader)", "ask", "ask.module.css"),
    join(root, "app", "(reader)", "source", "source.module.css"),
  ];
  for (const file of navModules) {
    const source = readFileSync(file, "utf8");
    assert.match(
      block(".navShell", source),
      /background\s*:\s*var\(--ka-canvas\)\s*;/,
      `${file}: .navShell should use --ka-canvas`,
    );
  }
});
