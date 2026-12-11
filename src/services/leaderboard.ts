import { PointsEventModel } from '../models/PointsEvent.js'
import type { LeaderboardPeriod } from '../types/index.js'

const PERIOD_DAYS: Partial<Record<LeaderboardPeriod, number>> = { week: 7, month: 30, quarter: 90 }

function periodStart(period: LeaderboardPeriod): string | null {
  const days = PERIOD_DAYS[period]
  if (!days) return null
  const d = new Date()
  d.setDate(d.getDate() - days)
  return d.toISOString().slice(0, 10)
}

/**
 * Points of each student: their total, or the sum of their points events in a period and/or subject.
 * Unsorted; callers order the result.
 */
export async function scoreStudents(
  students: { id: string; points: number }[],
  period: LeaderboardPeriod,
  subjectId?: string,
): Promise<{ studentId: string; points: number }[]> {
  const from = periodStart(period)
  const bySubject = Boolean(subjectId && subjectId !== 'all')
  if (!from && !bySubject) return students.map((s) => ({ studentId: s.id, points: s.points }))

  const match: Record<string, unknown> = { studentId: { $in: students.map((s) => s.id) } }
  if (from) match.date = { $gte: from }
  if (bySubject) match.subjectId = subjectId
  const sums = await PointsEventModel.aggregate<{ _id: string; total: number }>([
    { $match: match },
    { $group: { _id: '$studentId', total: { $sum: '$delta' } } },
  ])
  const total = new Map(sums.map((r) => [r._id, r.total]))
  return students.map((s) => ({ studentId: s.id, points: Math.max(0, total.get(s.id) ?? 0) }))
}
