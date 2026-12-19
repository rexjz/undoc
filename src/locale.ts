export const locales = ['zh-CN', 'en'] as const
export type Locale = typeof locales[number]
// null means no turn has been admitted. Only the server may choose legacy.
export type SessionLocale = Locale | 'legacy' | null

export function isLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en'
}

export function browserLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    if (/^zh(?:-|$)/i.test(language)) return 'zh-CN'
    if (/^en(?:-|$)/i.test(language)) return 'en'
  }
  return 'en'
}
