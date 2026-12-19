export const locales = ['zh-CN', 'en'] as const
export type Locale = typeof locales[number]
export const guestLocale: Locale = 'en'
// null means no turn has been admitted. Only the server may choose legacy.
export type SessionLocale = Locale | 'legacy' | null

export function isLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en'
}
