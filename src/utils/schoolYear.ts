import { HttpError } from '../middleware/error.js'

// A school year runs from 1 September to 31 August and is named by the year it starts in
// (2026 = the 2026–2027 school year). Lessons belong to a year by their date alone.

export function schoolYearOf(date: string): number {
  const year = Number(date.slice(0, 4))
  return Number(date.slice(5, 7)) >= 9 ? year : year - 1
}

export function currentSchoolYear(now = new Date()): number {
  return schoolYearOf(now.toISOString().slice(0, 10))
}

export function schoolYearRange(year: number): { from: string; to: string } {
  return { from: `${year}-09-01`, to: `${year + 1}-08-31` }
}

/** The quarter a date falls in, for lessons saved before columns had a `quarter` field. */
export function quarterFromDate(date: string): number {
  const month = Number(date.slice(5, 7))
  if (month >= 9 && month <= 10) return 1
  if (month >= 11) return 2
  if (month <= 3) return 3
  return 4
}

/** A `?year=` query or body value; the current school year when absent. */
export function parseSchoolYear(value: unknown): number {
  if (value === undefined || value === null || value === '') return currentSchoolYear()
  const year = Number(value)
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new HttpError(400, 'O‘quv yili noto‘g‘ri')
  return year
}

/** The school's calendar day; the server runs on UTC. */
export function tashkentDay(now = new Date()): string {
  return new Date(now.getTime() + 5 * 3600_000).toISOString().slice(0, 10)
}
