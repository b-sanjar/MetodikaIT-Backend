import { NextFunction, Response, Router } from 'express'
import { AuthRequest, AuthUser, requireAuth, requireRoles } from '../middleware/auth.js'
import { HttpError } from '../middleware/error.js'
import { ClassGroupModel, IClassGroup } from '../models/ClassGroup.js'
import { JournalColumnModel } from '../models/JournalColumn.js'
import { JournalEntryModel } from '../models/JournalEntry.js'
import { LessonModel } from '../models/Lesson.js'
import { PointsEventModel } from '../models/PointsEvent.js'
import { QuarterGradeModel } from '../models/QuarterGrade.js'
import { StudentModel } from '../models/Student.js'
import {
  cellPoints,
  earnsStreak,
  journalEventId,
  reasonForCell,
  revokePointsEvents,
  STREAK_LENGTH,
} from '../services/pointsService.js'
import type { Attendance } from '../types/index.js'
import { describeColumns, LESSON_SUMMARY } from '../services/journalColumns.js'
import { loadJournalOverview } from '../services/journalOverview.js'
import { loadYearGrades } from '../services/yearGrades.js'
import { currentSchoolYear, parseSchoolYear, schoolYearOf, schoolYearRange } from '../utils/schoolYear.js'

export const journalRouter = Router()

const ATTENDANCES: Attendance[] = ['keldi', 'kelmadi', 'kechikdi', 'sababli', 'sababsiz']
const ABSENT: Attendance[] = ['kelmadi', 'sababli', 'sababsiz']
const LESSON_TYPES = ['standard', 'control', 'practical'] as const
const NOTE_MAX = 500

export function canTeachClass(user: AuthUser, klass: Pick<IClassGroup, 'id' | 'teacherId' | 'tutorId'>): boolean {
  return (
    user.role === 'admin' ||
    klass.teacherId === user.id ||
    klass.tutorId === user.id ||
    (user.classIds || []).includes(klass.id)
  )
}

function parseDate(value: unknown): string {
  const date = String(value ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    throw new HttpError(400, 'Sana noto‘g‘ri (YYYY-MM-DD)')
  }
  return date
}

function parseQuarter(value: unknown): number {
  const quarter = Number(value)
  if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) throw new HttpError(400, 'Chorak 1 dan 4 gacha bo‘lishi kerak')
  return quarter
}

function parseLessonType(value: unknown): (typeof LESSON_TYPES)[number] {
  if (!LESSON_TYPES.includes(value as any)) throw new HttpError(400, 'Dars turi noto‘g‘ri')
  return value as (typeof LESSON_TYPES)[number]
}

async function loadColumnForEdit(user: AuthUser, columnId: string) {
  const column = await JournalColumnModel.findOne({ id: columnId })
  if (!column) throw new HttpError(404, 'Jurnal darsi topilmadi')
  const klass = await ClassGroupModel.findOne({ id: column.classId }).lean()
  if (!klass || !canTeachClass(user, klass)) throw new HttpError(403, 'Bu sinfdagi darsni o‘zgartirish huquqingiz yo‘q')
  return column
}

// GET /api/journal?classId=X
journalRouter.get('/', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const classId = String(req.query.classId || '')
    if (!classId) throw new HttpError(400, 'Sinf (classId) ko‘rsatilishi shart')
    res.json(await JournalEntryModel.find({ classId }).sort({ date: 1 }).lean())
  } catch (err) {
    next(err)
  }
})

// GET /api/journal/board?classId=X&quarter=N&year=Y — everything the journal page shows for one class and quarter
// of a school year (default: the current one).
// Grades a transferred student got in their previous classes come along in `otherColumns`.
journalRouter.get('/board', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const classId = String(req.query.classId || '')
    if (!classId) throw new HttpError(400, 'Sinf (classId) ko‘rsatilishi shart')
    const quarter = parseQuarter(req.query.quarter)
    const schoolYear = parseSchoolYear(req.query.year)
    const { from, to } = schoolYearRange(schoolYear)

    const klass = await ClassGroupModel.findOne({ id: classId }).lean()
    if (!klass) throw new HttpError(404, 'Sinf topilmadi')
    if (req.user!.role === 'teacher' && !canTeachClass(req.user!, klass)) {
      throw new HttpError(403, 'Bu sinf jurnalini ko‘rish huquqingiz yo‘q')
    }

    const [students, lessons] = await Promise.all([
      StudentModel.find({ classId }).select('-_id -__v').sort({ name: 1 }).lean(),
      LessonModel.find({ grade: klass.grade }).select(`-_id ${LESSON_SUMMARY}`).sort({ quarter: 1, order: 1 }).lean(),
    ])
    const studentIds = students.map((s) => s.id)
    const previousClassIds = [...new Set(students.flatMap((s) => s.previousClassIds ?? []))].filter((id) => id !== classId)

    // Columns saved before `quarter` existed have no such field (lean() skips schema defaults).
    const rawColumns = await JournalColumnModel.find({
      classId: { $in: [classId, ...previousClassIds] },
      date: { $gte: from, $lte: to },
      $or: [{ quarter }, { quarter: { $exists: false } }],
    })
      .select('-_id -__v')
      .sort({ date: 1, createdAt: 1, id: 1 })
      .lean()

    const columns = (await describeColumns(rawColumns, new Map(lessons.map((l) => [l.id, l])))).filter(
      (c) => c.quarter === quarter,
    )

    const [entries, quarterGrades, heldDates] = await Promise.all([
      JournalEntryModel.find({ studentId: { $in: studentIds }, columnId: { $in: columns.map((c) => c.id) } })
        .select('-_id -__v')
        .lean(),
      QuarterGradeModel.find({ studentId: { $in: studentIds }, schoolYear, quarter }).select('-_id -__v').lean(),
      JournalColumnModel.distinct('date', { classId }),
    ])
    // School years this class has lessons in, newest first; the current one is always offered.
    const schoolYears = [...new Set([currentSchoolYear(), ...heldDates.map((d) => schoolYearOf(String(d)))])].sort((a, b) => b - a)

    res.json({
      classId,
      quarter,
      schoolYear,
      schoolYears,
      students,
      lessons,
      columns: columns.filter((c) => c.classId === classId),
      otherColumns: columns.filter((c) => c.classId !== classId),
      entries,
      quarterGrades,
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/journal/overview?quarter=N&year=Y — the home page's summary of the user's classes (every class for an admin)
journalRouter.get('/overview', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const quarter = parseQuarter(req.query.quarter)
    const schoolYear = parseSchoolYear(req.query.year)
    const user = req.user!
    const classes = await ClassGroupModel.find().select('-_id id teacherId tutorId').lean()
    const classIds = classes.filter((c) => user.role !== 'teacher' || canTeachClass(user, c)).map((c) => c.id)
    res.json(await loadJournalOverview(classIds, schoolYear, quarter))
  } catch (err) {
    next(err)
  }
})

// GET /api/journal/year?classId=X&year=Y — quarter and annual grades of a class's students for one school year
journalRouter.get('/year', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const classId = String(req.query.classId || '')
    const schoolYear = parseSchoolYear(req.query.year)
    const klass = await ClassGroupModel.findOne({ id: classId }).lean()
    if (!klass) throw new HttpError(404, 'Sinf topilmadi')
    if (req.user!.role === 'teacher' && !canTeachClass(req.user!, klass)) {
      throw new HttpError(403, 'Bu sinf jurnalini ko‘rish huquqingiz yo‘q')
    }
    const students = await StudentModel.find({ classId }).select('-_id -__v').sort({ name: 1 }).lean()
    const { grades } = await loadYearGrades(
      students.map((s) => s.id),
      schoolYear,
    )
    res.json({ classId, schoolYear, students, grades: Object.fromEntries(grades) })
  } catch (err) {
    next(err)
  }
})

// PUT /api/journal/quarter-grade — the teacher's own quarter grade; `grade: null` returns to the computed one
journalRouter.put('/quarter-grade', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = req.body || {}
    const studentId = String(body.studentId || '')
    const subjectId = body.subjectId == null ? '' : String(body.subjectId)
    const quarter = parseQuarter(body.quarter)
    const schoolYear = parseSchoolYear(body.schoolYear)
    if (!studentId) throw new HttpError(400, 'O‘quvchi ko‘rsatilishi shart')
    if (body.grade !== null && ![2, 3, 4, 5].includes(body.grade)) throw new HttpError(400, 'Chorak bahosi 2 dan 5 gacha bo‘lishi kerak')

    const student = await StudentModel.findOne({ id: studentId }).select('id classId').lean()
    if (!student) throw new HttpError(404, 'O‘quvchi topilmadi')
    const klass = await ClassGroupModel.findOne({ id: student.classId }).select('id teacherId tutorId').lean()
    if (!klass || !canTeachClass(req.user!, klass)) throw new HttpError(403, 'Bu sinf o‘quvchisiga baho qo‘yish huquqingiz yo‘q')

    const filter = { studentId, subjectId, schoolYear, quarter }
    if (body.grade === null) {
      await QuarterGradeModel.deleteOne(filter)
      res.json(null)
      return
    }
    const saved = await QuarterGradeModel.findOneAndUpdate(
      filter,
      { ...filter, id: `qg-${studentId}-${subjectId || 'none'}-${schoolYear}-${quarter}`, grade: body.grade, teacherId: req.user!.id },
      { upsert: true, new: true }
    )
      .select('-_id -__v')
      .lean()
    res.json(saved)
  } catch (err) {
    next(err)
  }
})

// GET /api/journal/columns?classId=X
journalRouter.get('/columns', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const classId = String(req.query.classId || '')
    if (!classId) throw new HttpError(400, 'Sinf (classId) ko‘rsatilishi shart')
    res.json(await JournalColumnModel.find({ classId }).sort({ date: 1, createdAt: 1, id: 1 }).lean())
  } catch (err) {
    next(err)
  }
})

// POST /api/journal/columns — opens a conducted lesson; every student starts as present (+2)
journalRouter.post('/columns', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = req.body || {}
    if (!body.classId || !body.date || !body.lessonId) throw new HttpError(400, 'Sinf, sana va dars tanlanishi shart')
    const date = parseDate(body.date)
    const classId = String(body.classId)
    const lessonId = String(body.lessonId)

    const [klass, lesson, duplicate, students] = await Promise.all([
      ClassGroupModel.findOne({ id: classId }).lean(),
      LessonModel.findOne({ id: lessonId }).select('id subjectId quarter lessonType').lean(),
      JournalColumnModel.exists({ classId, date, lessonId }),
      StudentModel.find({ classId }).select('id badges').lean(),
    ])
    if (!klass) throw new HttpError(404, 'Sinf topilmadi')
    if (!canTeachClass(req.user!, klass)) throw new HttpError(403, 'Bu sinfda dars o‘tish va baholash huquqingiz yo‘q')
    if (!lesson) throw new HttpError(404, 'Dars mavzusi topilmadi')
    if (duplicate) throw new HttpError(409, 'Ushbu mavzu bo‘yicha dars bu sanaga allaqachon ochilgan')

    const quarter = body.quarter !== undefined ? parseQuarter(body.quarter) : lesson.quarter
    const lessonType = body.lessonType !== undefined ? parseLessonType(body.lessonType) : lesson.lessonType || 'standard'
    const subjectId = lesson.subjectId || null

    const column = await JournalColumnModel.create({
      id: `jc-${klass.id}-${date}-${Math.random().toString(36).slice(2, 7)}`,
      classId: klass.id,
      date,
      lessonId,
      quarter,
      lessonType,
      subjectId,
    })

    const entries = students.map((st) => ({
      id: `j-${st.id}-${column.id}`,
      classId: klass.id,
      studentId: st.id,
      date,
      columnId: column.id,
      lessonId,
      grade: null,
      attendance: 'keldi' as Attendance,
      needsWork: false,
      note: '',
    }))
    const points = cellPoints(null, 'keldi')

    await Promise.all([
      JournalEntryModel.insertMany(entries),
      PointsEventModel.insertMany(
        students.map((st) => ({
          id: journalEventId(st.id, column.id),
          studentId: st.id,
          date,
          delta: points,
          source: 'journal',
          reason: reasonForCell(null, 'keldi'),
          badgeId: null,
          subjectId,
          classId: klass.id,
          columnId: column.id,
        }))
      ),
      StudentModel.updateMany({ classId: klass.id }, { $inc: { points } }),
    ])

    await awardStreakBadges(students.filter((s) => !s.badges?.includes('streak')).map((s) => s.id))

    res.status(201).json({ ...column.toJSON(), entries })
  } catch (err) {
    next(err)
  }
})

async function awardStreakBadges(studentIds: string[]): Promise<void> {
  if (!studentIds.length) return
  const rows = await JournalEntryModel.aggregate<{ _id: string; latest: Attendance[] }>([
    { $match: { studentId: { $in: studentIds } } },
    { $sort: { date: -1 } },
    { $group: { _id: '$studentId', latest: { $push: '$attendance' } } },
    { $project: { latest: { $slice: ['$latest', STREAK_LENGTH] } } },
  ])
  const earned = rows.filter((r) => earnsStreak(r.latest)).map((r) => r._id)
  if (earned.length) await StudentModel.updateMany({ id: { $in: earned } }, { $addToSet: { badges: 'streak' } })
}

// DELETE /api/journal/columns/:id — cancels a conducted lesson and takes back its points
journalRouter.delete('/columns/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const column = await loadColumnForEdit(req.user!, req.params.id)
    const entries = await JournalEntryModel.find({ columnId: column.id }).select('studentId').lean()

    // Events created before PointsEvent.columnId existed are only identifiable by their id.
    await revokePointsEvents({
      $or: [{ columnId: column.id }, { id: { $in: entries.map((e) => journalEventId(e.studentId, column.id)) } }],
    })
    await Promise.all([
      JournalEntryModel.deleteMany({ columnId: column.id }),
      JournalColumnModel.deleteOne({ id: column.id }),
    ])

    res.json({ message: 'Dars muvaffaqiyatli bekor qilindi', id: column.id })
  } catch (err) {
    next(err)
  }
})

// PATCH /api/journal/columns/:id — changes the lesson, date, quarter or type of a conducted lesson
journalRouter.patch('/columns/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const column = await loadColumnForEdit(req.user!, req.params.id)
    const { lessonId, date, quarter, lessonType } = req.body || {}

    if (lessonId !== undefined) {
      const lesson = await LessonModel.findOne({ id: String(lessonId) }).select('id subjectId quarter lessonType').lean()
      if (!lesson) throw new HttpError(404, 'Dars mavzusi topilmadi')
      column.lessonId = lesson.id
      column.subjectId = lesson.subjectId || null
      column.quarter = lesson.quarter
      column.lessonType = lesson.lessonType || 'standard'
    }
    if (date !== undefined) column.date = parseDate(date)
    if (quarter !== undefined) column.quarter = parseQuarter(quarter)
    if (lessonType !== undefined) column.lessonType = parseLessonType(lessonType)

    await Promise.all([
      column.save(),
      JournalEntryModel.updateMany({ columnId: column.id }, { $set: { date: column.date, lessonId: column.lessonId } }),
      PointsEventModel.updateMany({ columnId: column.id }, { $set: { date: column.date, subjectId: column.subjectId } }),
    ])
    res.json(column)
  } catch (err) {
    next(err)
  }
})

// PUT /api/journal/cell — sets one student's grade/attendance for one conducted lesson
journalRouter.put('/cell', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = req.body || {}
    const columnId = String(body.columnId || '')
    const studentId = String(body.studentId || '')
    if (!columnId || !studentId) throw new HttpError(400, 'O‘quvchi va dars ko‘rsatilishi shart')

    if (body.attendance !== undefined && !ATTENDANCES.includes(body.attendance)) {
      throw new HttpError(400, 'Davomat holati noto‘g‘ri')
    }
    if (body.grade !== undefined && body.grade !== null && ![2, 3, 4, 5].includes(body.grade)) {
      throw new HttpError(400, 'Baho 2 dan 5 gacha bo‘lishi kerak')
    }
    if (body.note !== undefined && String(body.note).length > NOTE_MAX) {
      throw new HttpError(400, `Izoh ${NOTE_MAX} belgidan oshmasligi kerak`)
    }

    const [column, student, existing, recent] = await Promise.all([
      JournalColumnModel.findOne({ id: columnId }).lean(),
      StudentModel.findOne({ id: studentId }).select('id classId badges').lean(),
      JournalEntryModel.findOne({ columnId, studentId }).lean(),
      JournalEntryModel.find({ studentId, columnId: { $ne: columnId } })
        .sort({ date: -1 })
        .limit(STREAK_LENGTH)
        .select('date attendance')
        .lean(),
    ])
    if (!column) throw new HttpError(404, 'Jurnal darsi topilmadi')
    if (!student) throw new HttpError(404, 'O‘quvchi topilmadi')
    if (student.classId !== column.classId) throw new HttpError(400, 'O‘quvchi bu sinfda o‘qimaydi')

    const [klass, legacyLesson] = await Promise.all([
      ClassGroupModel.findOne({ id: column.classId }).select('id teacherId tutorId').lean(),
      column.subjectId === undefined ? LessonModel.findOne({ id: column.lessonId }).select('subjectId').lean() : null,
    ])
    if (!klass || !canTeachClass(req.user!, klass)) throw new HttpError(403, 'Bu sinfda dars o‘tish va baholash huquqingiz yo‘q')
    const subjectId = column.subjectId ?? legacyLesson?.subjectId ?? null

    const attendance: Attendance = body.attendance ?? existing?.attendance ?? 'keldi'
    const grade: number | null = ABSENT.includes(attendance)
      ? null
      : body.grade !== undefined
        ? body.grade
        : existing?.grade ?? null
    const needsWork = body.needsWork !== undefined ? Boolean(body.needsWork) : existing?.needsWork ?? false
    const note = body.note !== undefined ? String(body.note).trim() : existing?.note ?? ''

    const oldPoints = existing ? cellPoints(existing.grade, existing.attendance) : 0
    const newPoints = cellPoints(grade, attendance)

    const newBadges: string[] = []
    if (grade === 5 && !student.badges.includes('star')) newBadges.push('star')
    if (!student.badges.includes('streak')) {
      const latest = [...recent, { date: column.date, attendance }]
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((e) => e.attendance)
      if (earnsStreak(latest)) newBadges.push('streak')
    }

    const eventId = journalEventId(student.id, column.id)
    const [entry, updatedStudent] = await Promise.all([
      JournalEntryModel.findOneAndUpdate(
        { columnId: column.id, studentId: student.id },
        {
          id: existing?.id ?? `j-${student.id}-${column.id}`,
          classId: column.classId,
          studentId: student.id,
          date: column.date,
          columnId: column.id,
          lessonId: column.lessonId,
          grade,
          attendance,
          needsWork,
          note,
        },
        { upsert: true, new: true }
      ).lean(),
      StudentModel.findOneAndUpdate(
        { id: student.id },
        {
          $inc: { points: newPoints - oldPoints },
          ...(newBadges.length ? { $addToSet: { badges: { $each: newBadges } } } : {}),
        },
        { new: true }
      ).lean(),
      newPoints !== 0
        ? PointsEventModel.updateOne(
            { id: eventId },
            {
              id: eventId,
              studentId: student.id,
              date: column.date,
              delta: newPoints,
              source: 'journal',
              reason: reasonForCell(grade, attendance),
              badgeId: newBadges[0] ?? null,
              subjectId,
              classId: column.classId,
              columnId: column.id,
            },
            { upsert: true }
          )
        : PointsEventModel.deleteOne({ id: eventId }),
    ])

    res.json({ entry, student: updatedStudent })
  } catch (err) {
    next(err)
  }
})
