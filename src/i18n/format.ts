import type { Locale } from "./types";

export type CountMessages = { one: string; other: string };

export type Variables = Record<string, string | number>;

const locale = (language: Locale) => (language === "de" ? "de-DE" : "en-GB");

export function format(template: string, vars?: Variables): string {
  if (!vars) return template;
  return Object.entries(vars).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  );
}

export function plural(
  language: Locale,
  count: number,
  forms: CountMessages,
): string {
  const category = new Intl.PluralRules(locale(language)).select(count);
  return format(category === "one" ? forms.one : forms.other, { count });
}

export function formatDailyQuota(
  language: Locale,
  quota: { remaining: number; limit: number },
  messages: { remaining: CountMessages },
): string {
  return format(plural(language, quota.remaining, messages.remaining), {
    limit: quota.limit,
  });
}

export function formatDate(value: string, language: Locale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale(language), {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date);
}

export function formatLongDate(value: string, language: Locale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale(language), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(date);
}
