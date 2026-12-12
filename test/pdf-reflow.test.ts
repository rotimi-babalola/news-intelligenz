import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDocumentPageBlocks } from "../src/reader/pdf-reflow.js";

test("formatDocumentPageBlocks reflows PDF lines into aligned paragraphs while preserving headings, lists, and German hyphens", () => {
  const raw = [
    " ",
    "   Bundesrat ",
    "Drucksache 442/26",
    "A. Problem und Ziel ",
    "Die Herausforderungen, vor denen unser Land steht, bleiben angesichts der außerge-",
    "wöhnlichen globalen Unwägbarkeiten enorm. Noch immer ist kein Ende des russischen ",
    "Angriffskriegs in Europa gegen die Ukraine in Sicht.",
    "Darüber hinaus enthält das Gesetz Änderungen des Klima- ",
    "und Transformationsfondsgesetzes sowie des Zwischenerzeugnis-",
    "steuergesetzes für Software-",
    "Schwachstellen (www.bundesnetzagentur.de/DE/Beschlusskammern/GBK/Ebene",
    "1_Rahmen/AgNes/start.html).",
    "\u20021.",
    "Welche Erkenntnisse liegen der Bundesregierung gemäß Art.",
    "76 Absatz 2 Satz 4 des Grundgesetzes vor?",
    "a)",
    "Die Überschrift wird wie folgt geändert:",
    "(Beifall bei der SPD sowie bei Abgeordneten ",
    "der CDU/CSU)",
    "– 2 –",
  ].join("\n");

  assert.deepEqual(formatDocumentPageBlocks(raw), [
    "Bundesrat",
    "Drucksache 442/26",
    "A. Problem und Ziel",
    "Die Herausforderungen, vor denen unser Land steht, bleiben angesichts der außergewöhnlichen globalen Unwägbarkeiten enorm. Noch immer ist kein Ende des russischen Angriffskriegs in Europa gegen die Ukraine in Sicht.",
    "Darüber hinaus enthält das Gesetz Änderungen des Klima- und Transformationsfondsgesetzes sowie des Zwischenerzeugnissteuergesetzes für Software-Schwachstellen (www.bundesnetzagentur.de/DE/Beschlusskammern/GBK/Ebene1_Rahmen/AgNes/start.html).",
    "1. Welche Erkenntnisse liegen der Bundesregierung gemäß Art. 76 Absatz 2 Satz 4 des Grundgesetzes vor?",
    "a) Die Überschrift wird wie folgt geändert:",
    "(Beifall bei der SPD sowie bei Abgeordneten der CDU/CSU)",
    "– 2 –",
  ]);
});

test("formatDocumentPageBlocks joins wrapped URLs on short lines, 3-line stage directions, trailing-space hyphens, and full-width sentences", () => {
  const raw = [
    // Trailing PDF space after a normal hyphen still de-hyphenates.
    "Die Herausforderungen bleiben angesichts der außerge- ",
    "wöhnlichen Entwicklungen weiterhin sehr groß in ganz Deutschland.",
    // Full-width sentence ending stays in the same paragraph instead of splitting.
    "Dieser Satz füllt die gesamte Spaltenbreite bis zum rechten Seitenrand aus.",
    "Der nächste Satz schließt den Absatz kurz ab.",
    // Short line ending in a wrapped URL stays joined with its continuation.
    "Siehe https://www.bundestag.de/dokumente/textarchiv/2026/kw10",
    "-de-pflegeversicherung-123456.",
    // 3-line stage direction stays joined across all three lines.
    "(Beifall bei der SPD sowie",
    "bei Abgeordneten der CDU/CSU",
    "und des BÜNDNISSES 90/DIE GRÜNEN)",
  ].join("\n");

  assert.deepEqual(formatDocumentPageBlocks(raw), [
    "Die Herausforderungen bleiben angesichts der außergewöhnlichen Entwicklungen weiterhin sehr groß in ganz Deutschland. Dieser Satz füllt die gesamte Spaltenbreite bis zum rechten Seitenrand aus. Der nächste Satz schließt den Absatz kurz ab.",
    "Siehe https://www.bundestag.de/dokumente/textarchiv/2026/kw10-de-pflegeversicherung-123456.",
    "(Beifall bei der SPD sowie bei Abgeordneten der CDU/CSU und des BÜNDNISSES 90/DIE GRÜNEN)",
  ]);
});
