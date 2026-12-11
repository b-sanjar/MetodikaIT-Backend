import { NextFunction, Request, Response, Router } from 'express'
import { AuthRequest, requireAuth, requireRoles } from '../middleware/auth.js'
import { ClassGroupModel } from '../models/ClassGroup.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { PointsEventModel } from '../models/PointsEvent.js'
import { QuarterGradeModel } from '../models/QuarterGrade.js'
import { generateUniqueStudentCode, StudentModel } from '../models/Student.js'
import { BADGES } from '../data/badges.js'
import { HttpError } from '../middleware/error.js'
import { canTeachClass } from './journal.js'
import { studentYearReport } from '../services/yearGrades.js'
import { parseSchoolYear } from '../utils/schoolYear.js'

export const studentsRouter = Router()

const NAME_MAX = 120
const REWARD_MAX = 100

function todayISO(): string {
  return new Date().toISOString().slice(0, 10)
}

// GET /api/students(?classId=...)
studentsRouter.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { classId } = req.query
    const filter = classId ? { classId: String(classId) } : {}
    const students = await StudentModel.find(filter).select('-_id -__v').sort({ name: 1 }).lean()
    res.json(students)
  } catch (err) {
    next(err)
  }
})

// POST /api/students (admin, or class teacher/tutor)
studentsRouter.post('/', requireAuth, requireRoles('admin', 'teacher'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, classId } = req.body || {}

    const trimmedName = String(name || '').trim()
    if (!trimmedName || !classId) {
      res.status(400).json({ detail: 'O‘quvchi ismi va sinfi kiritilishi shart' })
      return
    }

    const klass = await ClassGroupModel.findOne({ id: String(classId) })
    if (!klass) {
      res.status(404).json({ detail: 'Bunday sinf topilmadi' })
      return
    }

    const user = (req as AuthRequest).user!
    if (user.role !== 'admin') {
      const isLeaderOrTutor = klass.teacherId === user.id || klass.tutorId === user.id
      if (!isLeaderOrTutor) {
        res.status(403).json({
          detail: 'Siz bu sinf rahbari yoki tyutori emassiz. O‘quvchi qo‘shish faqat sinf rahbari, tyutor yoki adminga ruxsat etiladi',
        })
        return
      }
    }

    const student = await StudentModel.create({
      id: `s${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: trimmedName.slice(0, NAME_MAX),
      classId: klass.id,
      code: await generateUniqueStudentCode(),
    })

    res.status(201).json(student)
  } catch (err) {
    next(err)
  }
})

// PATCH /api/students/:id (admin, or class teacher/tutor)
studentsRouter.patch('/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const student = await StudentModel.findOne({ id: req.params.id })
    if (!student) {
      res.status(404).json({ detail: 'O‘quvchi topilmadi' })
      return
    }

    const user = (req as AuthRequest).user!
    if (user.role !== 'admin') {
      const klass = await ClassGroupModel.findOne({ id: student.classId })
      const isLeaderOrTutor = klass && (klass.teacherId === user.id || klass.tutorId === user.id)
      if (!isLeaderOrTutor) {
        res.status(403).json({
          detail: 'Siz bu sinf rahbari yoki tyutori emassiz. O‘quvchini tahrirlash faqat sinf rahbari, tyutor yoki adminga ruxsat etiladi',
        })
        return
      }
    }

    // Points and badges only change through the journal and /points, so they leave a history.
    const { name, classId, code } = req.body || {}

    if (name !== undefined) {
      const trimmed = String(name).trim()
      if (!trimmed) throw new HttpError(400, 'O‘quvchi ismi bo‘sh bo‘lmasligi kerak')
      student.name = trimmed.slice(0, NAME_MAX)
    }
    const fromClassId = student.classId
    if (classId !== undefined && String(classId) !== fromClassId) {
      const targetKlass = await ClassGroupModel.findOne({ id: String(classId) })
      if (!targetKlass) {
        res.status(404).json({ detail: 'Ko‘chirilayotgan sinf topilmadi' })
        return
      }
      student.classId = targetKlass.id
      if (!student.previousClassIds.includes(fromClassId)) student.previousClassIds.push(fromClassId)
    }
    if (code === 'regenerate') student.code = await generateUniqueStudentCode()

    await student.save()

    // A transferred student takes their grades and points along; the old class keeps its lessons.
    if (student.classId !== fromClassId) {
      await Promise.all([
        JournalEntryModel.updateMany({ studentId: student.id }, { $set: { classId: student.classId } }),
        PointsEventModel.updateMany({ studentId: student.id }, { $set: { classId: student.classId } }),
        ClassGroupModel.updateOne({ id: fromClassId, leaderId: student.id }, { $set: { leaderId: null } }),
      ])
    }
    res.json(student)
  } catch (err) {
    next(err)
  }
})

// DELETE /api/students/:id (admin, or class teacher/tutor)
studentsRouter.delete('/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const student = await StudentModel.findOne({ id: req.params.id })
    if (!student) {
      res.status(404).json({ detail: 'O‘quvchi topilmadi' })
      return
    }

    const user = (req as AuthRequest).user!
    if (user.role !== 'admin') {
      const klass = await ClassGroupModel.findOne({ id: student.classId })
      const isLeaderOrTutor = klass && (klass.teacherId === user.id || klass.tutorId === user.id)
      if (!isLeaderOrTutor) {
        res.status(403).json({
          detail: 'Siz bu sinf rahbari yoki tyutori emassiz. O‘quvchini o‘chirish faqat sinf rahbari, tyutor yoki adminga ruxsat etiladi',
        })
        return
      }
    }

    await Promise.all([
      JournalEntryModel.deleteMany({ studentId: student.id }),
      PointsEventModel.deleteMany({ studentId: student.id }),
      QuarterGradeModel.deleteMany({ studentId: student.id }),
      ClassGroupModel.updateMany({ leaderId: student.id }, { $set: { leaderId: null } }),
      StudentModel.deleteOne({ id: student.id }),
    ])

    res.status(204).send()
  } catch (err) {
    next(err)
  }
})

// POST /api/students/:id/points (admin, teacher)
studentsRouter.post('/:id/points', requireAuth, requireRoles('admin', 'teacher'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const student = await StudentModel.findOne({ id: req.params.id }).select('id classId').lean()
    if (!student) throw new HttpError(404, 'O‘quvchi topilmadi')

    const klass = await ClassGroupModel.findOne({ id: student.classId }).select('id teacherId tutorId').lean()
    if (!klass || !canTeachClass((req as AuthRequest).user!, klass)) {
      throw new HttpError(403, 'Bu sinf o‘quvchisini rag‘batlantirish huquqingiz yo‘q')
    }

    const { points, badgeId, reason } = req.body || {}
    const delta = Number(points ?? 0)
    if (!Number.isInteger(delta) || Math.abs(delta) > REWARD_MAX) {
      throw new HttpError(400, `Ball -${REWARD_MAX} dan ${REWARD_MAX} gacha butun son bo‘lishi kerak`)
    }
    if (badgeId != null && !BADGES.some((b) => b.id === badgeId)) throw new HttpError(400, 'Bunday nishon mavjud emas')
    if (delta === 0 && !badgeId) throw new HttpError(400, 'Ball yoki nishon tanlanishi shart')

    const [updated] = await Promise.all([
      StudentModel.findOneAndUpdate(
        { id: student.id },
        { $inc: { points: delta }, ...(badgeId ? { $addToSet: { badges: badgeId } } : {}) },
        { new: true }
      ).lean(),
      PointsEventModel.create({
        id: `pe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        studentId: student.id,
        date: todayISO(),
        delta,
        source: 'reward',
        reason: String(reason || (delta >= 0 ? `+${delta} ball` : `${delta} ball`)).slice(0, 200),
        badgeId: badgeId || null,
        classId: student.classId,
      }),
    ])
    res.json(updated)
  } catch (err) {
    next(err)
  }
})

// GET /api/students/:id/points-history?limit=20
studentsRouter.get('/:id/points-history', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20))
    const events = await PointsEventModel.find({ studentId: req.params.id })
      .sort({ date: -1, createdAt: -1 })
      .limit(limit)
      .lean()

    res.json(events)
  } catch (err) {
    next(err)
  }
})

// GET /api/students/:id/year?year=Y — the student's cells and quarter/annual grades in one school year
studentsRouter.get('/:id/year', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const schoolYear = parseSchoolYear(req.query.year)
    if (!(await StudentModel.exists({ id: req.params.id }))) throw new HttpError(404, 'O‘quvchi topilmadi')
    res.json(await studentYearReport(String(req.params.id), schoolYear))
  } catch (err) {
    next(err)
  }
})

// GET /api/students/:id/journal
studentsRouter.get('/:id/journal', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const entries = await JournalEntryModel.find({ studentId: req.params.id }).sort({ date: 1 }).lean()
    res.json(entries)
  } catch (err) {
    next(err)
  }
})
