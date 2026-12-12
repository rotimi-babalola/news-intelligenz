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
  "Gesetzentwurf der Bundesregierung": "Government bill",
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

export type LocalizedLabel = {
  text: string;
  // Set only when an English reader falls back to stored German text.
  lang?: "de";
};

function localize(
  value: string | null,
  language: BriefLanguage,
  glossary: Record<string, string>,
): LocalizedLabel | null {
  if (!value) return null;
  if (language === "de") return { text: value };
  if (Object.hasOwn(glossary, value)) return { text: glossary[value]! };
  return { text: value, lang: "de" };
}

export function localizeProceedingType(
  value: string | null,
  language: BriefLanguage,
): LocalizedLabel | null {
  return localize(value, language, proceedingTypes);
}

export function localizeDeliberationState(
  value: string | null,
  language: BriefLanguage,
): LocalizedLabel | null {
  return localize(value, language, deliberationStates);
}

export function localizeStepLabel(
  value: string | null,
  language: BriefLanguage,
): LocalizedLabel | null {
  return localize(value, language, stepLabels);
}

const documentTypes: Record<string, string> = {
  Drucksache: "Document",
  Plenarprotokoll: "Plenary protocol",
  Gesetzentwurf: "Bill",
  "Gesetzentwurf der Bundesregierung": "Government bill",
  "Kleine Anfrage": "Minor interpellation",
  "Große Anfrage": "Major interpellation",
  Antrag: "Motion",
  Antwort: "Answer",
  Beschlussempfehlung: "Recommendation",
  "Beschlussempfehlung und Bericht": "Recommendation and report",
  Unterrichtung: "Notification",
  Verordnung: "Ordinance",
  Bericht: "Report",
};

const officialInstitutions: Record<string, string> = {
  BT: "Deutscher Bundestag",
  BR: "Bundesrat",
  BV: "Bundesversammlung",
  EK: "Europakammer",
};

const englishInstitutions: Record<string, string> = {
  BT: "German Bundestag",
  BR: "Bundesrat",
  BV: "Federal Convention",
  EK: "European Chamber",
};

export function localizeDocumentType(
  value: string | null,
  language: BriefLanguage,
): LocalizedLabel | null {
  return localize(value, language, documentTypes);
}

export function officialInstitutionName(value: string): string;
export function officialInstitutionName(value: string | null): string | null;
export function officialInstitutionName(value: string | null): string | null {
  if (value === null) return null;
  if (!value) return "";
  return Object.hasOwn(officialInstitutions, value)
    ? officialInstitutions[value]!
    : value;
}

export function localizeInstitution(
  value: string | null,
  language: BriefLanguage,
): LocalizedLabel | null {
  if (!value) return null;
  if (language === "de") return { text: officialInstitutionName(value)! };
  if (Object.hasOwn(englishInstitutions, value)) {
    return { text: englishInstitutions[value]! };
  }
  return { text: value, lang: "de" };
}

const englishOrdinals: Record<string, string> = {
  one: "st",
  two: "nd",
  few: "rd",
  other: "th",
};

export function formatElectoralTerm(
  term: number | null,
  language: BriefLanguage,
): string | null {
  if (term === null || !Number.isInteger(term) || term < 1) return null;
  if (language === "de") return `${term}. Wahlperiode`;
  const rule = new Intl.PluralRules("en-GB", { type: "ordinal" }).select(term);
  return `${term}${englishOrdinals[rule] ?? "th"} electoral term`;
}
