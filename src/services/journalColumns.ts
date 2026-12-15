import { LessonModel } from '../models/Lesson.js'
import { quarterFromDate } from '../utils/schoolYear.js'

export const LESSON_SUMMARY = 'id grade quarter order title lessonType status subjectId subjectName createdAt'

export interface LessonSummary {
  id: string
  quarter?: number
  title?: string
  subjectId?: string | null
}

interface RawColumn {
  id: string
  classId: string
  date: string
  lessonId: string
  quarter?: number
  lessonType?: string
  subjectId?: string | null
}

/**
 * Fills in what columns saved before `quarter`, `lessonType` and `subjectId` existed lack (lean() skips
 * schema defaults), and adds the lesson's title. `known` lessons are reused; the rest are loaded.
 */
export async function describeColumns<C extends RawColumn>(columns: C[], known = new Map<string, LessonSummary>()) {
  const missing = [...new Set(columns.map((c) => c.lessonId).filter((id) => !known.has(id)))]
  if (missing.length) {
    const extra = await LessonModel.find({ id: { $in: missing } }).select(`-_id ${LESSON_SUMMARY}`).lean()
    for (const l of extra) known.set(l.id, l)
  }
  return columns.map((c) => {
    const lesson = known.get(c.lessonId)
    return {
      ...c,
      quarter: c.quarter ?? lesson?.quarter ?? quarterFromDate(c.date),
      lessonType: c.lessonType ?? 'standard',
      subjectId: c.subjectId !== undefined ? c.subjectId : lesson?.subjectId ?? null,
      lessonTitle: lesson?.title ?? 'Mavzu',
    }
  })
}
