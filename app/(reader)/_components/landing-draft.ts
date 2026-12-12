const DRAFT_STORAGE_KEY = "klarantwort:landing-draft";

export type DraftStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

// Module-level draft stays empty during SSR and initial page hydration, then
// holds the submitted question across client-side Back navigations so the hero
// input renders populated on the first frame without hydration warnings.
let inMemoryDraft = "";

function browserSessionStorage(): DraftStorage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function saveLandingDraft(
  question: string,
  storage: DraftStorage | null = browserSessionStorage(),
) {
  inMemoryDraft = question;
  try {
    storage?.setItem(DRAFT_STORAGE_KEY, question);
  } catch {
    // Restricted storage still keeps the in-memory draft for same-tab Back.
  }
}

export function readSyncLandingDraft(): string {
  return inMemoryDraft;
}

export function readStoredLandingDraft(
  storage: DraftStorage | null = browserSessionStorage(),
): string {
  if (inMemoryDraft) return inMemoryDraft;
  try {
    return storage?.getItem(DRAFT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function clearLandingDraft(
  storage: DraftStorage | null = browserSessionStorage(),
) {
  inMemoryDraft = "";
  try {
    storage?.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors.
  }
}
