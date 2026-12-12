import { JournalColumnModel } from '../models/JournalColumn.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { schoolYearRange } from '../utils/schoolYear.js'
import { describeColumns } from './journalColumns.js'
import { CONTROL_WEIGHT } from './quarterGrade.js'

const TREND_LENGTH = 8
const RECENT_LENGTH = 6
const WEEK_DAYS = 7

interface ColumnTotals {
  _id: string
  g5: number
  g4: number
  g3: number
  g2: number
  absent: number
  total: number
}

const countIf = (condition: object) => ({ $sum: { $cond: [condition, 1, 0] } })
const round2 = (n: number) => Math.round(n * 100) / 100
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)

function gradeSum(t: ColumnTotals) {
  return { sum: t.g5 * 5 + t.g4 * 4 + t.g3 * 3 + t.g2 * 2, count: t.g5 + t.g4 + t.g3 + t.g2 }
}

/**
 * The quarter so far in several classes: averages (oraliq nazorat weighs double, like in the quarter grade),
 * attendance, how the grades are spread, the latest lessons and the last seven days' totals.
 */
export async function loadJournalOverview(classIds: string[], schoolYear: number, quarter: number) {
  const { from, to } = schoolYearRange(schoolYear)
  const rawColumns = await JournalColumnModel.find({
    classId: { $in: classIds },
    date: { $gte: from, $lte: to },
    $or: [{ quarter }, { quarter: { $exists: false } }],
  })
    .select('-_id -__v')
    .sort({ date: 1, createdAt: 1, id: 1 })
    .lean()
  const columns = (await describeColumns(rawColumns)).filter((c) => c.quarter === quarter)

  const rows = await JournalEntryModel.aggregate<ColumnTotals>([
    { $match: { columnId: { $in: columns.map((c) => c.id) } } },
    {
      $group: {
        _id: '$columnId',
        g5: countIf({ $eq: ['$grade', 5] }),
        g4: countIf({ $eq: ['$grade', 4] }),
        g3: countIf({ $eq: ['$grade', 3] }),
        g2: countIf({ $eq: ['$grade', 2] }),
        absent: countIf({ $in: ['$attendance', ['kelmadi', 'sababli', 'sababsiz']] }),
        total: { $sum: 1 },
      },
    },
  ])
  const totals = new Map(rows.map((r) => [r._id, r]))

  const classes = classIds.map((classId) => {
    const own = columns.filter((c) => c.classId === classId)
    const counts = { 5: 0, 4: 0, 3: 0, 2: 0 }
    const trend: number[] = []
    let sum = 0
    let weight = 0
    let absent = 0
    let marked = 0
    for (const c of own) {
      const t = totals.get(c.id)
      if (!t) continue
      const g = gradeSum(t)
      const w = c.lessonType === 'control' ? CONTROL_WEIGHT : 1
      sum += g.sum * w
      weight += g.count * w
      counts[5] += t.g5
      counts[4] += t.g4
      counts[3] += t.g3
      counts[2] += t.g2
      absent += t.absent
      marked += t.total
      if (g.count) trend.push(round2(g.sum / g.count))
    }
    return {
      classId,
      lessons: own.length,
      average: weight ? round2(sum / weight) : null,
      attendancePct: marked ? Math.round(((marked - absent) / marked) * 100) : null,
      counts,
      trend: trend.slice(-TREND_LENGTH),
    }
  })

  const weekStart = daysAgo(WEEK_DAYS - 1)
  const thisWeek = columns.filter((c) => c.date >= weekStart && c.date <= daysAgo(-1))
  const week = { lessons: thisWeek.length, grades: 0, absences: 0 }
  for (const c of thisWeek) {
    const t = totals.get(c.id)
    if (!t) continue
    week.grades += gradeSum(t).count
    week.absences += t.absent
  }

  const recent = columns
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, RECENT_LENGTH)
    .map((c) => {
      const t = totals.get(c.id)
      const g = t ? gradeSum(t) : { sum: 0, count: 0 }
      return {
        id: c.id,
        classId: c.classId,
        date: c.date,
        lessonTitle: c.lessonTitle,
        lessonType: c.lessonType,
        average: g.count ? round2(g.sum / g.count) : null,
        absent: t?.absent ?? 0,
      }
    })

  return { schoolYear, quarter, classes, week, recent }
}
