import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import mongoose, { type ClientSession } from 'mongoose'
import { invalidateAuthCache } from '../middleware/auth.js'
import { HttpError } from '../middleware/error.js'
import { BackupModel, type BackupKind } from '../models/Backup.js'
import { ClassGroupModel } from '../models/ClassGroup.js'
import { JournalColumnModel } from '../models/JournalColumn.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { LessonModel } from '../models/Lesson.js'
import { PointsEventModel } from '../models/PointsEvent.js'
import { QuarterGradeModel } from '../models/QuarterGrade.js'
import { QuarterInfoModel } from '../models/QuarterInfo.js'
import { BellsModel, ScheduleSlotModel } from '../models/Schedule.js'
import { StudentModel } from '../models/Student.js'
import { SubjectModel } from '../models/Subject.js'
import { TeacherModel } from '../models/Teacher.js'
import { tashkentDay } from '../utils/schoolYear.js'

const { EJSON } = mongoose.mongo.BSON
const zip = promisify(gzip)
const unzip = promisify(gunzip)

/**
 * What a backup holds, by the name used in the file. Administrators' accounts are left out: restoring
 * an old copy must not change who can sign in as an administrator.
 */
const MODELS = {
  classes: ClassGroupModel,
  teachers: TeacherModel,
  students: StudentModel,
  subjects: SubjectModel,
  lessons: LessonModel,
  quarterInfos: QuarterInfoModel,
  journalColumns: JournalColumnModel,
  journalEntries: JournalEntryModel,
  quarterGrades: QuarterGradeModel,
  pointsEvents: PointsEventModel,
  schedule: ScheduleSlotModel,
  bells: BellsModel,
} as unknown as Record<string, mongoose.Model<any>>

const FORMAT = 'metodika-backup'
const MAX_UNZIPPED = 200 * 1024 * 1024
/** How many copies of each kind stay; of the automatic ones also the first of every month for a year. */
const KEEP: Record<BackupKind, number> = { auto: 14, manual: 10, safety: 6, file: 3 }
const KEEP_MONTHS = 12

type Doc = { _id: unknown; id?: string }
type Collections = Record<string, Doc[]>

const text = (doc: Doc) => EJSON.stringify(doc, { relaxed: true })
const countsOf = (all: Collections) => Object.fromEntries(Object.entries(all).map(([name, docs]) => [name, docs.length]))

async function readAll(names = Object.keys(MODELS), session?: ClientSession): Promise<Collections> {
  const all: Collections = {}
  // One after another: a transaction allows a single operation at a time.
  for (const name of names) all[name] = (await MODELS[name].collection.find({}, { session }).toArray()) as Doc[]
  return all
}

async function store(kind: BackupKind, all: Collections, { id, reason = '' }: { id?: string; reason?: string } = {}) {
  const data = await zip(EJSON.stringify({ format: FORMAT, version: 1, collections: all }, { relaxed: true }))
  const backup = await BackupModel.create({
    id: id ?? `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    day: tashkentDay(),
    reason,
    counts: countsOf(all),
    size: data.length,
    data,
  })
  await prune(kind)
  return backup.id
}

async function prune(kind: BackupKind): Promise<void> {
  const copies = await BackupModel.find({ kind }).select('id day').sort({ createdAt: -1 }).lean()
  const keep = new Set(copies.slice(0, KEEP[kind]).map((b) => b.id))
  if (kind === 'auto') {
    const firstOfMonth = new Map(copies.map((b) => [b.day.slice(0, 7), b.id]))
    ;[...firstOfMonth.values()].slice(0, KEEP_MONTHS).forEach((id) => keep.add(id))
  }
  await BackupModel.deleteMany({ kind, id: { $nin: [...keep] } })
}

export async function createBackup(kind: BackupKind, reason = ''): Promise<string> {
  return store(kind, await readAll(), { reason })
}

/** Once a day; an emptied database is not copied over the good ones. */
export async function dailyBackup(): Promise<string | null> {
  const id = `b-auto-${tashkentDay()}`
  if ((await BackupModel.exists({ id })) || !(await StudentModel.exists({}))) return null
  return store('auto', await readAll(), { id })
}

const HOUR = 3600_000

/** The free server sleeps between visits, so the day's copy is taken on waking or within the hour. */
export function startDailyBackups(): void {
  setInterval(() => {
    if (mongoose.connection.readyState !== 1) return
    dailyBackup().catch((err) => console.error('[Zaxira] Kunlik nusxa olinmadi:', err?.message || err))
  }, HOUR).unref()
}

export function listBackups() {
  return BackupModel.find().select('-_id id kind day reason counts size createdAt').sort({ createdAt: -1 }).lean()
}

export async function backupFile(id: string): Promise<{ name: string; data: Buffer }> {
  const backup = await BackupModel.findOne({ id })
  if (!backup) throw new HttpError(404, 'Zaxira nusxa topilmadi')
  return { name: `metodika-${backup.day}.json.gz`, data: backup.data }
}

async function parse(data: Buffer): Promise<Collections> {
  let file: { format?: string; collections?: Collections }
  try {
    file = EJSON.parse((await unzip(data, { maxOutputLength: MAX_UNZIPPED })).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Faylni ochib bo‘lmadi. Shu sahifadan yuklab olingan .json.gz faylini tanlang')
  }
  if (file?.format !== FORMAT || typeof file.collections !== 'object' || !file.collections) {
    throw new HttpError(400, 'Bu Metodika zaxira nusxasi emas')
  }
  const known = Object.entries(file.collections).filter(([name]) => Object.hasOwn(MODELS, name))
  for (const [, docs] of known) {
    if (!Array.isArray(docs) || docs.some((d) => !(d?._id instanceof mongoose.Types.ObjectId))) {
      throw new HttpError(400, 'Zaxira fayli buzilgan')
    }
  }
  return Object.fromEntries(known)
}

/** Keeps a downloaded copy the administrator brings back, to be looked at and restored like the others. */
export async function importBackup(data: Buffer): Promise<string> {
  const all = await parse(data)
  if (!all.students?.length || !all.classes?.length) throw new HttpError(400, 'Bu nusxada sinf va o‘quvchilar yo‘q')
  return store('file', all)
}

function diff(now: Doc[], then: Doc[]) {
  const current = new Map(now.map((d) => [String(d._id), text(d)]))
  const missing: Doc[] = []
  const changed: Doc[] = []
  for (const doc of then) {
    const key = String(doc._id)
    if (!current.has(key)) missing.push(doc)
    else if (current.get(key) !== text(doc)) changed.push(doc)
    current.delete(key)
  }
  const extra = now.filter((d) => current.has(String(d._id)))
  return { missing, changed, extra }
}

/** What restoring would do, per part: `back` returns, `gone` was added since, `changed` turns back. */
export async function compareBackup(id: string) {
  const then = await parse((await backupFile(id)).data)
  const now = await readAll(Object.keys(then))
  return Object.fromEntries(
    Object.keys(then).map((name) => {
      const { missing, changed, extra } = diff(now[name], then[name])
      return [name, { back: missing.length, changed: changed.length, gone: extra.length }]
    })
  )
}

async function apply(then: Collections, session?: ClientSession): Promise<void> {
  const now = await readAll(Object.keys(then), session)
  for (const [name, docs] of Object.entries(then)) {
    const { missing, changed, extra } = diff(now[name], docs)
    const { collection } = MODELS[name]
    // Removed first, so that a unique value (a class name, a login) is free for its older owner.
    const stale = [...changed, ...extra].map((d) => d._id as mongoose.Types.ObjectId)
    if (stale.length) await collection.deleteMany({ _id: { $in: stale } }, { session })
    const fresh = [...missing, ...changed]
    if (fresh.length) await collection.insertMany(fresh as any[], { session })
  }
}

let restoring = false

/** Turns the school's data back to a copy. The present state is kept first, so this can be undone. */
export async function restoreBackup(id: string): Promise<{ safetyId: string }> {
  if (restoring) throw new HttpError(409, 'Tiklash allaqachon ketmoqda, bir oz kuting')
  restoring = true
  try {
    const then = await parse((await backupFile(id)).data)
    const safetyId = await createBackup('safety', 'Tiklashdan oldingi holat')
    // Atlas is a replica set: all or nothing. A single local server has no transactions.
    const { setName } = await mongoose.connection.db!.admin().command({ hello: 1 })
    if (setName) await mongoose.connection.transaction((session) => apply(then, session))
    else await apply(then)
    return { safetyId }
  } finally {
    restoring = false
    invalidateAuthCache()
  }
}
