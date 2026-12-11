import { JournalColumnModel } from '../models/JournalColumn.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { QuarterGradeModel } from '../models/QuarterGrade.js'
import { SubjectModel } from '../models/Subject.js'
import { currentSchoolYear, quarterFromDate, schoolYearOf, schoolYearRange } from '../utils/schoolYear.js'
import { describeColumns } from './journalColumns.js'
import { computeQuarterGrade, type QuarterGradeResult } from './quarterGrade.js'

export interface QuarterSummary {
  quarter: number
  computed: QuarterGradeResult | null
  /** The teacher's own grade, replacing the computed one. */
  override: number | null
  grade: number | null
}

export interface SubjectYearGrades {
  subjectId: string
  subjectName: string
  quarters: QuarterSummary[]
  /** Average of the quarter grades so far, rounded half up; null until a quarter has a grade. */
  year: { grade: number; average: number; quarters: number } | null
}

/** Annual grade: the average of the quarter grades given so far, rounded half up (4.5 → 5). */
export function computeYearGrade(quarterGrades: (number | null)[]) {
  const given = quarterGrades.filter((g): g is number => g != null)
  if (!given.length) return null
  const average = Math.round((given.reduce((a, b) => a + b, 0) / given.length) * 100) / 100
  return { grade: Math.floor(average + 0.5), average, quarters: given.length }
}

/**
 * Every cell of the given students in one school year, with its lesson's quarter, type and subject,
 * and their quarter and annual grades per subject.
 */
export async function loadYearGrades(studentIds: string[], schoolYear: number) {
  const { from, to } = schoolYearRange(schoolYear)
  const [rawEntries, overrides, subjects] = await Promise.all([
    JournalEntryModel.find({ studentId: { $in: studentIds }, date: { $gte: from, $lte: to } })
      .select('-_id -__v')
      .sort({ date: 1 })
      .lean(),
    QuarterGradeModel.find({ studentId: { $in: studentIds }, schoolYear }).select('-_id -__v').lean(),
    SubjectModel.find().select('id name order').sort({ order: 1 }).lean(),
  ])

  const columnIds = [...new Set(rawEntries.map((e) => e.columnId).filter((id): id is string => Boolean(id)))]
  const columns = await describeColumns(
    await JournalColumnModel.find({ id: { $in: columnIds } }).select('-_id -__v').lean(),
  )
  const columnById = new Map(columns.map((c) => [c.id, c]))

  const entries = rawEntries.map((e) => {
    const column = e.columnId ? columnById.get(e.columnId) : undefined
    return {
      ...e,
      quarter: column?.quarter ?? quarterFromDate(e.date),
      lessonType: column?.lessonType ?? 'standard',
      subjectId: column?.subjectId ?? '',
      lessonTitle: column?.lessonTitle ?? 'Mavzu',
    }
  })

  const subjectName = new Map(subjects.map((s) => [s.id, s.name]))
  const subjectOrder = new Map(subjects.map((s, i) => [s.id, i]))

  const grades = new Map<string, SubjectYearGrades[]>()
  for (const studentId of studentIds) {
    const own = entries.filter((e) => e.studentId === studentId)
    const ownOverrides = overrides.filter((o) => o.studentId === studentId)
    const subjectIds = [...new Set([...own.map((e) => e.subjectId), ...ownOverrides.map((o) => o.subjectId ?? '')])]
    const list = subjectIds
      .map((subjectId) => {
        const quarters = [1, 2, 3, 4].map((quarter) => {
          const computed = computeQuarterGrade(own.filter((e) => e.subjectId === subjectId && e.quarter === quarter))
          const override =
            ownOverrides.find((o) => (o.subjectId ?? '') === subjectId && o.quarter === quarter)?.grade ?? null
          return { quarter, computed, override, grade: override ?? computed?.grade ?? null }
        })
        return {
          subjectId,
          subjectName: subjectName.get(subjectId) ?? 'Fan',
          quarters,
          year: computeYearGrade(quarters.map((q) => q.grade)),
        }
      })
      .filter((s) => s.quarters.some((q) => q.grade != null))
      .sort((a, b) => (subjectOrder.get(a.subjectId) ?? 99) - (subjectOrder.get(b.subjectId) ?? 99))
    grades.set(studentId, list)
  }

  return { entries, grades }
}

/** School years a student has journal cells in, newest first, always with the current one. */
export async function schoolYearsOf(studentId: string): Promise<number[]> {
  const dates = await JournalEntryModel.distinct('date', { studentId })
  return [...new Set([currentSchoolYear(), ...dates.map((d) => schoolYearOf(String(d)))])].sort((a, b) => b - a)
}

/** One student's school year: their cells with lesson details, and quarter and annual grades per subject. */
export async function studentYearReport(studentId: string, schoolYear: number) {
  const [{ entries, grades }, schoolYears] = await Promise.all([
    loadYearGrades([studentId], schoolYear),
    schoolYearsOf(studentId),
  ])
  return { studentId, schoolYear, schoolYears, entries, grades: grades.get(studentId) ?? [] }
}
