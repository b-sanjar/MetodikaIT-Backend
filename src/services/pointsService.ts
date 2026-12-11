import { PointsEventModel } from '../models/PointsEvent.js'
import { StudentModel } from '../models/Student.js'
import type { Attendance } from '../types/index.js'

export const GRADE_POINTS: Record<number, number> = {
  5: 15,
  4: 10,
  3: 5,
  2: -10,
}

export const ATTENDANCE_POINTS: Record<Attendance, number> = {
  keldi: 2,
  kechikdi: 1,
  kelmadi: 0,
  sababli: 0,
  sababsiz: 0,
}

export const STREAK_LENGTH = 15

export function cellPoints(grade: number | null | undefined, attendance: Attendance): number {
  if (grade === 2) return GRADE_POINTS[2]
  const gPts = grade && GRADE_POINTS[grade] !== undefined ? GRADE_POINTS[grade] : 0
  return gPts + (ATTENDANCE_POINTS[attendance] ?? 0)
}

export function reasonForCell(grade: number | null | undefined, attendance: Attendance): string {
  if (grade === 5) return 'Darsda «5» baho'
  if (grade === 4) return 'Darsda «4» baho'
  if (grade === 3) return 'Darsda «3» baho'
  if (grade === 2) return 'Darsda «2» baho (-10 ball)'
  if (attendance === 'keldi') return 'Darsga kelgani uchun'
  if (attendance === 'kechikdi') return 'Kechikib kelgani uchun'
  if (attendance === 'sababli') return 'Sababli kelmadi'
  if (attendance === 'sababsiz') return 'Sababsiz kelmadi'
  return 'Dars'
}

export function journalEventId(studentId: string, columnId: string): string {
  return `pe-${studentId}-${columnId}`
}

/** `latest` must be the student's most recent attendances, newest first. */
export function earnsStreak(latest: Attendance[]): boolean {
  return latest.length >= STREAK_LENGTH && latest.slice(0, STREAK_LENGTH).every((a) => a === 'keldi')
}

/** Removes points events and takes their points back from the students they were given to. */
export async function revokePointsEvents(filter: Record<string, unknown>): Promise<void> {
  const events = await PointsEventModel.find(filter).select('_id studentId delta').lean()
  if (!events.length) return

  const byStudent = new Map<string, number>()
  for (const ev of events) byStudent.set(ev.studentId, (byStudent.get(ev.studentId) || 0) + ev.delta)

  await Promise.all([
    PointsEventModel.deleteMany({ _id: { $in: events.map((e) => e._id) } }),
    StudentModel.bulkWrite(
      [...byStudent].map(([id, total]) => ({ updateOne: { filter: { id }, update: { $inc: { points: -total } } } }))
    ),
  ])
}
