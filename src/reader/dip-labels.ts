import type { BriefLanguage } from "../dip/explain/types";

// DIP stores the proceeding type and deliberation state in German. The English
// reader needs an English label; German passes the stored value through.
// shortcut: only the values seen in the current record set are mapped, and an
// unknown value falls back to the stored German. Extend the map when a new
// value reaches a reader page.
const proceedingTypes: Record<string, string> = {
  Antrag: "Motion",
  "Entschließungsantrag BT": "Motion for a resolution",
  "Enquete-Kommission": "Enquete commission",
  "EU-Vorlage": "EU document",
  Gesetzgebung: "Legislation",
  Gesetzentwurf: "Bill",
  "Große Anfrage": "Major interpellation",
  "Kleine Anfrage": "Minor interpellation",
  "Mündliche Frage": "Oral question",
  Rechtsverordnung: "Statutory instrument",
  "Schriftliche Frage": "Written question",
  "Selbständiger Antrag von Ländern auf Entschließung":
    "Länder motion for a resolution",
};

const stepLabels: Record<string, string> = {
  "1. Beratung": "First reading",
  "2. Beratung": "Second reading",
  "3. Beratung": "Third reading",
  Antwort: "Answer",
  Ausschussberatung: "Committee deliberation",
  Ausschussüberweisung: "Referral to committee",
  Bericht: "Report",
  "Beschlussempfehlung und Bericht": "Recommendation and report",
  Beschlussempfehlung: "Recommendation",
  Beschlussdrucksache: "Decision paper",
  "Beschlussdrucksache im Bundesrat": "Decision paper in the Bundesrat",
  "Empfehlungen der Ausschüsse": "Committee recommendations",
  "Empfehlungen der Ausschüsse im Bundesrat":
    "Committee recommendations in the Bundesrat",
  "1. Durchgang": "First passage",
  "2. Durchgang": "Second passage",
  "3. Durchgang": "Third passage",
  "1. Durchgang im Bundesrat": "First passage in the Bundesrat",
  "2. Durchgang im Bundesrat": "Second passage in the Bundesrat",
  "3. Durchgang im Bundesrat": "Third passage in the Bundesrat",
  "Gesetzentwurf im Bundesrat": "Bill in the Bundesrat",
  "Gesetzentwurf im Bundestag": "Bill in the Bundestag",
  "1. Beratung im Bundesrat": "First reading in the Bundesrat",
  "1. Beratung im Bundestag": "First reading in the Bundestag",
  "2. Beratung im Bundesrat": "Second reading in the Bundesrat",
  "2. Beratung im Bundestag": "Second reading in the Bundestag",
  "3. Beratung im Bundesrat": "Third reading in the Bundesrat",
  "3. Beratung im Bundestag": "Third reading in the Bundestag",
  "Änderung der Ausschussüberweisung": "Change of committee referral",
  "Unterrichtung über Stellungnahme des BR und Gegenäußerung der BRg":
    "Notification of the Bundesrat's statement and the Federal Government's response",
  "Zurückverweisung an die Ausschüsse in 2./3. Beratung":
    "Referral back to committees at the second/third reading",
  Änderungsantrag: "Amendment",
  Ablehnung: "Rejection",
  Annahme: "Adoption",
  Beschluss: "Decision",
  Einspruch: "Objection",
  Gesetzesbeschluss: "Legislative decision",
  Rücküberweisung: "Referral back",
  Sondersitzung: "Special session",
  Vermittlungsverfahren: "Mediation procedure",
  Zustimmung: "Approval",
  "Unterrichtung über Gesetzesbeschluss des BT":
    "Notification of the Bundestag's legislative decision",
  Gesetzentwurf: "Bill",
  Gesetzgebung: "Legislation",
  "Kleine Anfrage": "Minor interpellation",
  Mitteilung: "Communication",
  "Mündliche Frage": "Oral question",
  "Schriftliche Frage/Schriftliche Antwort": "Written question/answer",
  Unterrichtung: "Notification",
  Überweisung: "Referral to committee",
  Verkündung: "Promulgation",
};

const deliberationStates: Record<string, string> = {
  Abgelehnt: "Rejected",
  Abgeschlossen: "Concluded",
  Angenommen: "Adopted",
  Beantwortet: "Answered",
  Überwiesen: "Referred to committee",
  Verabschiedet: "Adopted",
  Verkündet: "Promulgated",
  "Noch nicht beantwortet": "Not yet answered",
  "Noch nicht beraten": "Not yet considered",
  "In der Beratung": "Under consideration",
  "Dem Bundestag zugeleitet": "Transmitted to the Bundestag",
  Zurückgezogen: "Withdrawn",
  "Inkraft getreten": "In force",
  "Bundesrat hat Vermittlungsausschuss nicht angerufen":
    "Bundesrat did not call the mediation committee",
};

export function proceedingTypeLabel(
  value: string | null,
  language: BriefLanguage,
): string | null {
  if (!value || language === "de") return value;
  return proceedingTypes[value] ?? value;
}

export function deliberationStateLabel(
  value: string | null,
  language: BriefLanguage,
): string | null {
  if (!value || language === "de") return value;
  return deliberationStates[value] ?? value;
}

// A fallback label is still German. These predicates let the reader mark it
// with lang="de" instead of presenting it as English page text.
export function isProceedingTypeTranslated(
  value: string | null,
  language: BriefLanguage,
): boolean {
  return (
    language === "en" && value !== null && Object.hasOwn(proceedingTypes, value)
  );
}

export function isDeliberationStateTranslated(
  value: string | null,
  language: BriefLanguage,
): boolean {
  return (
    language === "en" &&
    value !== null &&
    Object.hasOwn(deliberationStates, value)
  );
}

export function stepLabelText(
  value: string | null,
  language: BriefLanguage,
): string | null {
  if (!value || language === "de") return value;
  return stepLabels[value] ?? value;
}

// The reader uses this to put lang="de" on a label that fell back to the stored
// German instead of an English translation.
export function isStepLabelTranslated(
  value: string | null,
  language: BriefLanguage,
): boolean {
  return (
    language === "en" && value !== null && Object.hasOwn(stepLabels, value)
  );
}
