export type LanguageDirection = 'ltr' | 'rtl';

export interface LanguageConfig {
  readonly locale: string;
  readonly nativeName: string;
  readonly direction: LanguageDirection;
  readonly selectable: boolean;
  /** Dynamic chunk loader for this language's message bundle (#375). */
  readonly load: () => Promise<{ default: Record<string, unknown> }>;
}

/** Single source of truth for supported UI languages, BCP-47 locale tags,
 * display names, directions, and dynamic chunk loaders. */
export const LANGUAGES = {
  ar: {
    locale: 'ar-SA',
    nativeName: 'العربية',
    direction: 'rtl',
    selectable: true,
    load: () => import('./messages/ar.json'),
  },
} as const satisfies Record<string, LanguageConfig>;

export type Language = keyof typeof LANGUAGES;
export type Locale = (typeof LANGUAGES)[Language]['locale'];

/** UI languages exposed in the registration wizard and in-app settings. */
export const ALLOWED_UI_LANGUAGES = ['ar'] as const satisfies readonly Language[];

const ALLOWED_UI_LANGUAGE_SET: ReadonlySet<Language> = new Set<Language>(ALLOWED_UI_LANGUAGES);

/** Returns whether an unknown value is a registered language key. */
export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LANGUAGES, value);
}

/** Returns whether an unknown value is an enabled UI language option. */
export function isAllowedUiLanguage(
  value: unknown,
): value is (typeof ALLOWED_UI_LANGUAGES)[number] {
  return isLanguage(value) && LANGUAGES[value].selectable && ALLOWED_UI_LANGUAGE_SET.has(value);
}

/** Returns the ordered UI languages selectable in setup and settings. */
export function getSelectableLanguages(): Language[] {
  return ALLOWED_UI_LANGUAGES.filter((lang) => LANGUAGES[lang]?.selectable);
}

/** Reverse map: BCP-47 locale tag to registered language key. */
const LOCALE_TO_LANGUAGE: Record<string, Language> = Object.fromEntries(
  (Object.keys(LANGUAGES) as Language[]).map((lang) => [LANGUAGES[lang].locale, lang]),
);

/** Returns the registered language for a BCP-47 locale tag (undefined when unknown). */
export function getLanguageFromLocale(locale: string): Language | undefined {
  return LOCALE_TO_LANGUAGE[locale];
}

/** Returns the text direction of a UI language (defaults to `rtl`). */
export function getLanguageDirection(lang: Language): LanguageDirection {
  return LANGUAGES[lang]?.direction ?? 'rtl';
}

/** Returns the BCP-47 locale tag of a UI language (defaults to `ar-SA`). */
export function getLanguageLocale(lang: Language): string {
  return LANGUAGES[lang]?.locale ?? 'ar-SA';
}
