import { NextFunction, Request, Response, Router } from 'express'
import { AuthRequest, AuthUser, requireAuth, requireRoles } from '../middleware/auth.js'
import { HttpError } from '../middleware/error.js'
import { ClassGroupModel } from '../models/ClassGroup.js'
import { BellsModel, ScheduleSlotModel, type BellTime, type IScheduleSlot } from '../models/Schedule.js'
import { SubjectModel } from '../models/Subject.js'
import { TeacherModel } from '../models/Teacher.js'
import { canTeachClass } from './journal.js'

export const scheduleRouter = Router()

const WEEKDAYS = ['', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba']
const MAX_LESSONS = 12
const FIELDS = '-_id id classId weekday lesson subjectId teacherId room'

/** Until the administrator sets the bells: 45-minute lessons from 8:30 with 5-minute breaks. */
const DEFAULT_BELLS: BellTime[] = Array.from({ length: 6 }, (_, i) => {
  const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
  const start = 8 * 60 + 30 + i * 50
  return { start: clock(start), end: clock(start + 45) }
})

async function loadBells(): Promise<BellTime[]> {
  const bells = await BellsModel.findOne({ id: 'bells' }).lean()
  return bells?.times.length ? bells.times : DEFAULT_BELLS
}

function whole(value: unknown, min: number, max: number, detail: string): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, detail)
  return n
}

/** Checks a lesson as it is going to be saved; the message names what is wrong. */
async function checkSlot(user: AuthUser, slot: Omit<IScheduleSlot, 'id'>, ignore: string[] = []): Promise<void> {
  const klass = await ClassGroupModel.findOne({ id: slot.classId }).lean()
  if (!klass) throw new HttpError(404, 'Sinf topilmadi')
  if (!canTeachClass(user, klass)) throw new HttpError(403, 'Bu sinf jadvalini o‘zgartirish huquqingiz yo‘q')
  if (slot.subjectId && !(await SubjectModel.exists({ id: slot.subjectId }))) throw new HttpError(400, 'Fan topilmadi')
  if (slot.teacherId && !(await TeacherModel.exists({ id: slot.teacherId }))) throw new HttpError(400, 'O‘qituvchi topilmadi')

  const at = { weekday: slot.weekday, lesson: slot.lesson, id: { $nin: ignore } }
  const when = `${WEEKDAYS[slot.weekday]} kuni ${slot.lesson}-soat`
  if (await ScheduleSlotModel.exists({ ...at, classId: slot.classId })) {
    throw new HttpError(409, `${klass.grade}-«${klass.letter}» sinfida ${when} band`)
  }
  if (slot.teacherId) {
    const busy = await ScheduleSlotModel.findOne({ ...at, teacherId: slot.teacherId }).lean()
    const other = busy && (await ClassGroupModel.findOne({ id: busy.classId }).lean())
    if (other) throw new HttpError(409, `O‘qituvchining ${when} vaqtida ${other.grade}-«${other.letter}» sinfida darsi bor`)
  }
}

function assertOwn(user: AuthUser, slot: Pick<IScheduleSlot, 'teacherId'>): void {
  if (user.role !== 'admin' && slot.teacherId !== user.id) {
    throw new HttpError(403, 'Faqat o‘z darslaringizni o‘zgartira olasiz')
  }
}

function readSlot(user: AuthUser, body: any, current?: IScheduleSlot): Omit<IScheduleSlot, 'id'> {
  const value = { ...current, ...body }
  return {
    classId: String(value.classId || ''),
    weekday: whole(value.weekday, 1, 6, 'Hafta kuni noto‘g‘ri'),
    lesson: whole(value.lesson, 1, MAX_LESSONS, 'Dars soati noto‘g‘ri'),
    subjectId: value.subjectId ? String(value.subjectId) : null,
    teacherId: user.role === 'admin' ? (value.teacherId ? String(value.teacherId) : null) : user.id,
    room: String(value.room ?? '').trim().slice(0, 20),
  }
}

// GET /api/schedule — the whole school's week and the bells
scheduleRouter.get('/', requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [slots, bells] = await Promise.all([
      ScheduleSlotModel.find().select(FIELDS).sort({ weekday: 1, lesson: 1 }).lean(),
      loadBells(),
    ])
    res.json({ slots, bells })
  } catch (err) {
    next(err)
  }
})

// PUT /api/schedule/bells { times: [{ start, end }] }
scheduleRouter.put('/bells', requireAuth, requireRoles('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input: unknown = req.body?.times
    if (!Array.isArray(input) || !input.length || input.length > MAX_LESSONS) {
      throw new HttpError(400, `Darslar soni 1 dan ${MAX_LESSONS} gacha bo‘lishi kerak`)
    }
    const times = input.map((t): BellTime => ({ start: String(t?.start ?? ''), end: String(t?.end ?? '') }))
    times.forEach(({ start, end }, i) => {
      if (![start, end].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new HttpError(400, `${i + 1}-dars vaqti to‘liq emas`)
      if (start >= end) throw new HttpError(400, `${i + 1}-dars boshlanishidan oldin tugab qolyapti`)
      if (i && start < times[i - 1].end) throw new HttpError(400, `${i + 1}-dars ${i}-dars tugamasdan boshlanyapti`)
    })
    await BellsModel.updateOne({ id: 'bells' }, { $set: { times } }, { upsert: true })
    res.json(times)
  } catch (err) {
    next(err)
  }
})

// POST /api/schedule
scheduleRouter.post('/', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const slot = readSlot(req.user!, req.body)
    await checkSlot(req.user!, slot)
    const id = `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    await ScheduleSlotModel.create({ id, ...slot })
    res.status(201).json({ id, ...slot })
  } catch (err) {
    next(err)
  }
})

// PATCH /api/schedule/:id — with `swapWith` two lessons change places
scheduleRouter.patch('/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const user = req.user!
    const current = await ScheduleSlotModel.findOne({ id: req.params.id }).select(FIELDS).lean()
    if (!current) throw new HttpError(404, 'Jadvaldagi dars topilmadi')
    assertOwn(user, current)

    const { swapWith, ...body } = req.body || {}
    if (swapWith) {
      const other = await ScheduleSlotModel.findOne({ id: String(swapWith) }).select(FIELDS).lean()
      if (!other) throw new HttpError(404, 'Jadvaldagi dars topilmadi')
      assertOwn(user, other)
      const moved = { ...current, weekday: other.weekday, lesson: other.lesson }
      const back = { ...other, weekday: current.weekday, lesson: current.lesson }
      await checkSlot(user, moved, [current.id, other.id])
      await checkSlot(user, back, [current.id, other.id])
      await ScheduleSlotModel.bulkWrite(
        [moved, back].map(({ id, weekday, lesson }) => ({ updateOne: { filter: { id }, update: { $set: { weekday, lesson } } } }))
      )
      res.json([moved, back])
      return
    }

    const slot = readSlot(user, body, current)
    await checkSlot(user, slot, [current.id])
    await ScheduleSlotModel.updateOne({ id: current.id }, { $set: slot })
    res.json([{ id: current.id, ...slot }])
  } catch (err) {
    next(err)
  }
})

// DELETE /api/schedule/:id
scheduleRouter.delete('/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const slot = await ScheduleSlotModel.findOne({ id: req.params.id }).lean()
    if (!slot) throw new HttpError(404, 'Jadvaldagi dars topilmadi')
    assertOwn(req.user!, slot)
    await ScheduleSlotModel.deleteOne({ id: slot.id })
    res.status(204).send()
  } catch (err) {
    next(err)
  }
})
