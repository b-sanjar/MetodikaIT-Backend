import { JournalColumnModel } from '../models/JournalColumn.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { schoolYearRange, tashkentDay } from '../utils/schoolYear.js'
import { describeColumns } from './journalColumns.js'
import { CONTROL_WEIGHT } from './quarterGrade.js'

const TREND_LENGTH = 8
const ATTENTION_LENGTH = 8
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
const ABSENT = ['kelmadi', 'sababli', 'sababsiz']
const round2 = (n: number) => Math.round(n * 100) / 100
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)

function gradeSum(t: ColumnTotals) {
  return { sum: t.g5 * 5 + t.g4 * 4 + t.g3 * 3 + t.g2 * 2, count: t.g5 + t.g4 + t.g3 + t.g2 }
}

export interface Attention {
  studentId: string
  classId: string
  /** The quarter's plain average, once there are enough grades to speak of one */
  average: number | null
  absences: number
  /** Why the student is on the list, the gravest first */
  reasons: ('low' | 'falling' | 'absent')[]
}

const mean = (grades: number[]) => grades.reduce((a, b) => a + b, 0) / grades.length

/**
 * Students a teacher should talk to: a low average (below 3.5 over three grades or more), grades that fell
 * (the last three are 0.7 or more below the earlier ones) or three and more missed lessons.
 */
async function findAttention(columns: { id: string; classId: string; date: string }[]): Promise<Attention[]> {
  const order = new Map(columns.map((c, i) => [c.id, i]))
  const entries = await JournalEntryModel.find({ columnId: { $in: columns.map((c) => c.id) } })
    .select('-_id studentId classId columnId grade attendance')
    .lean()
  const byStudent = new Map<string, typeof entries>()
  for (const e of entries) byStudent.set(e.studentId, [...(byStudent.get(e.studentId) ?? []), e])

  const found: (Attention & { weight: number })[] = []
  for (const [studentId, own] of byStudent) {
    own.sort((a, b) => order.get(a.columnId!)! - order.get(b.columnId!)!)
    const grades = own.flatMap((e) => (e.grade ? [e.grade] : []))
    const absences = own.filter((e) => ABSENT.includes(e.attendance)).length
    const average = grades.length >= 3 ? mean(grades) : null
    const fall = grades.length >= 5 ? mean(grades.slice(0, -3)) - mean(grades.slice(-3)) : 0
    const signs: [Attention['reasons'][number], number][] = [
      ['low', average !== null && average < 3.5 ? 2 + (3.5 - average) * 2 : 0],
      ['falling', fall >= 0.7 ? 1 + fall : 0],
      ['absent', absences >= 3 ? absences * 0.6 : 0],
    ]
    const reasons = signs.filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1])
    if (!reasons.length) continue
    found.push({
      studentId,
      classId: own[own.length - 1].classId,
      average: average === null ? null : round2(average),
      absences,
      reasons: reasons.map(([r]) => r),
      weight: reasons.reduce((sum, [, w]) => sum + w, 0),
    })
  }
  return found
    .sort((a, b) => b.weight - a.weight)
    .slice(0, ATTENTION_LENGTH)
    .map(({ weight: _, ...a }) => a)
}

/**
 * The quarter so far in several classes: averages (oraliq nazorat weighs double, like in the quarter grade),
 * attendance, how the grades are spread, the latest lessons, the last seven days' totals, every day a lesson
 * was held, and the students who need attention.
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
        absent: countIf({ $in: ['$attendance', ABSENT] }),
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

  const attention = await findAttention(columns)

  const days = new Map<string, { date: string; lessons: number; grades: number; absences: number }>()
  for (const c of columns) {
    const day = days.get(c.date) ?? { date: c.date, lessons: 0, grades: 0, absences: 0 }
    const t = totals.get(c.id)
    day.lessons++
    day.grades += t ? gradeSum(t).count : 0
    day.absences += t?.absent ?? 0
    days.set(c.date, day)
  }

  const recent = [...columns]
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

  const heldToday = await JournalColumnModel.distinct('classId', { classId: { $in: classIds }, date: tashkentDay() })

  return { schoolYear, quarter, classes, week, recent, attention, heldToday, activity: [...days.values()] }
}
