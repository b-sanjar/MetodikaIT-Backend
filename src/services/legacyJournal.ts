import { JournalColumnModel } from '../models/JournalColumn.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { PointsEventModel } from '../models/PointsEvent.js'
import { StudentModel } from '../models/Student.js'
import { journalEventId } from './pointsService.js'

/**
 * Until 23 November 2026 a class held at most one lesson a day: its column id was `jc-<class>-<date>`, and the
 * students' cells and journal points (`pe-<student>-<date>[-<subject>]`) were found by class and date alone.
 * The journal now finds them by column, so those cells were missing from it. This gives each old cell and its
 * points the column they belong to. A cell already re-entered under the column is left as it is. Safe to rerun.
 */
export async function attachLegacyJournal(): Promise<{ entries: number; events: number }> {
  const legacy = await JournalEntryModel.find({ columnId: null }).select('_id studentId classId date').lean()
  if (!legacy.length) return { entries: 0, events: 0 }

  const students = await StudentModel.find({ id: { $in: [...new Set(legacy.map((e) => e.studentId))] } })
    .select('id previousClassIds')
    .lean()
  const previous = new Map(students.map((s) => [s.id, s.previousClassIds ?? []]))
  const candidates = (e: (typeof legacy)[number]) =>
    [e.classId, ...(previous.get(e.studentId) ?? [])].map((classId) => `jc-${classId}-${e.date}`)

  const columns = await JournalColumnModel.find({ id: { $in: [...new Set(legacy.flatMap(candidates))] } })
    .select('id lessonId')
    .lean()
  const lessonOf = new Map(columns.map((c) => [c.id, c.lessonId]))
  const taken = new Set(
    (await JournalEntryModel.find({ columnId: { $in: [...lessonOf.keys()] } }).select('studentId columnId').lean()).map(
      (e) => `${e.studentId}|${e.columnId}`,
    ),
  )

  const attached: { studentId: string; date: string; columnId: string }[] = []
  const entryOps = []
  for (const e of legacy) {
    const columnId = candidates(e).find((id) => lessonOf.has(id))
    if (!columnId || taken.has(`${e.studentId}|${columnId}`)) continue
    taken.add(`${e.studentId}|${columnId}`)
    attached.push({ studentId: e.studentId, date: e.date, columnId })
    entryOps.push({ updateOne: { filter: { _id: e._id }, update: { $set: { columnId, lessonId: lessonOf.get(columnId) } } } })
  }
  if (entryOps.length) await JournalEntryModel.bulkWrite(entryOps, { ordered: false })

  const events = await PointsEventModel.find({
    source: 'journal',
    columnId: null,
    studentId: { $in: [...new Set(attached.map((a) => a.studentId))] },
    date: { $in: [...new Set(attached.map((a) => a.date))] },
  })
    .select('_id id studentId date')
    .lean()
  const oldEvents = new Map<string, typeof events>()
  for (const ev of events) {
    if (ev.id !== `pe-${ev.studentId}-${ev.date}` && !ev.id.startsWith(`pe-${ev.studentId}-${ev.date}-`)) continue
    const key = `${ev.studentId}|${ev.date}`
    oldEvents.set(key, [...(oldEvents.get(key) ?? []), ev])
  }
  const targetIds = attached.map((a) => journalEventId(a.studentId, a.columnId))
  const usedIds = new Set((await PointsEventModel.find({ id: { $in: targetIds } }).select('id').lean()).map((e) => e.id))

  const eventOps = []
  for (const a of attached) {
    const found = oldEvents.get(`${a.studentId}|${a.date}`)
    const id = journalEventId(a.studentId, a.columnId)
    // Two old events on one day cannot be told apart; they keep counting where they are.
    if (found?.length !== 1 || usedIds.has(id)) continue
    usedIds.add(id)
    eventOps.push({ updateOne: { filter: { _id: found[0]._id }, update: { $set: { id, columnId: a.columnId } } } })
  }
  if (eventOps.length) await PointsEventModel.bulkWrite(eventOps, { ordered: false })

  return { entries: entryOps.length, events: eventOps.length }
}
