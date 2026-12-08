import { DateTime } from "luxon"

export function createSessionContextFormatter(locale: string) {
  return {
    number(value: number | null | undefined) {
      if (value === undefined) return "—"
      if (value === null) return "—"
      return value.toLocaleString(locale)
    },
    percent(value: number | null | undefined) {
      if (value === undefined) return "—"
      if (value === null) return "—"
      return value.toLocaleString(locale) + "%"
    },
    time(value: number | undefined) {
      if (!value) return "—"
      return DateTime.fromMillis(value).setLocale(locale).toLocaleString(DateTime.DATETIME_MED)
    },
  }
}

export function formatSessionCost(value: number | null | undefined, locale: string) {
  if (value === undefined || value === null) return "—"
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value)
  } catch {
    return `$${value.toFixed(4)}`
  }
}
