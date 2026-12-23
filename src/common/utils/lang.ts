const DESKTOP_LOCALES = ['zh-cn', 'zh-tw', 'en-us'] as const

export type DesktopLocale = (typeof DESKTOP_LOCALES)[number]

const LOCALE_ALIASES: Record<string, DesktopLocale> = {
  'zh-hans': 'zh-cn',
  'zh-hk': 'zh-tw',
}

/**
 * 将桌面端（zh-cn）与移动端/旧配置（zh_cn）的语言标识统一为桌面端格式
 */
export const normalizeDesktopLocale = (locale: unknown): DesktopLocale | null => {
  if (typeof locale !== 'string') return null
  const normalized = locale.trim().toLowerCase().replace(/_/g, '-')
  if ((DESKTOP_LOCALES as readonly string[]).includes(normalized)) return normalized as DesktopLocale
  return LOCALE_ALIASES[normalized] ?? null
}

/**
 * 云端 settings.json 使用移动端语言标识格式（zh_cn / zh_tw / en_us），与移动端保持兼容
 */
export const toCloudLocale = (locale: unknown): string | null => {
  const normalized = normalizeDesktopLocale(locale)
  return normalized ? normalized.replace(/-/g, '_') : null
}
