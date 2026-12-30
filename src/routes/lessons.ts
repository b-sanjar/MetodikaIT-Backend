import { NextFunction, Request, Response, Router } from 'express'
import { AuthRequest, requireAuth, requireRoles } from '../middleware/auth.js'
import { HttpError } from '../middleware/error.js'
import { JournalColumnModel } from '../models/JournalColumn.js'
import { LessonModel } from '../models/Lesson.js'
import { SubjectModel } from '../models/Subject.js'
import {
  EQUIPMENT_BASE,
  homeworkFor,
  objectiveFor,
  outcomesFor,
  practiceFor,
  theoryFor,
} from '../services/lessonTemplate.js'
import { closeLessonGaps, orderLessons } from '../services/lessonOrder.js'
import type { GradeSummaryDTO } from '../types/index.js'

export const lessonsRouter = Router()

// GET /api/lessons/summary(?subjectId=...)
lessonsRouter.get('/summary', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { subjectId } = req.query
    const filter: Record<string, any> = {}
    if (subjectId) {
      filter.subjectId = String(subjectId)
    }

    const aggregated = await LessonModel.aggregate<{ _id: { grade: number; status: string }; count: number }>([
      ...(Object.keys(filter).length ? [{ $match: filter }] : []),
      { $group: { _id: { grade: '$grade', status: '$status' }, count: { $sum: 1 } } },
    ])

    const statsMap = new Map<string, number>()
    for (const row of aggregated) {
      statsMap.set(`${row._id.grade}:${row._id.status}`, row.count)
    }

    const summaries: GradeSummaryDTO[] = []
    for (let grade = 1; grade <= 11; grade++) {
      const readyCount = statsMap.get(`${grade}:ready`) || 0
      const draftCount = statsMap.get(`${grade}:draft`) || 0
      summaries.push({
        grade,
        lessonCount: readyCount + draftCount,
        readyCount,
      })
    }

    res.json(summaries)
  } catch (err) {
    next(err)
  }
})

// GET /api/lessons?grade=X(&subjectId=...)
lessonsRouter.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { grade, subjectId } = req.query
    const parsedGrade = Number(grade)
    if (!grade || isNaN(parsedGrade)) {
      res.status(400).json({ detail: 'Sinf (grade) to‘g‘ri ko‘rsatilishi shart' })
      return
    }

    const filter: Record<string, any> = { grade: parsedGrade }
    if (subjectId) {
      filter.subjectId = String(subjectId)
    }

    const lessons = await LessonModel.find(filter).sort({
      quarter: 1,
      order: 1,
    }).lean()
    res.json(lessons)
  } catch (err) {
    next(err)
  }
})

// GET /api/lessons/:id
lessonsRouter.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const lesson = await LessonModel.findOne({ id: req.params.id }).lean()
    if (!lesson) {
      res.status(404).json({ detail: 'Dars topilmadi' })
      return
    }
    res.json(lesson)
  } catch (err) {
    next(err)
  }
})

// POST /api/lessons (admin, teacher)
lessonsRouter.post('/', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { grade, quarter, title, durationMin, subjectId, lessonType } = (req as any).body || {}

    const parsedGrade = Number(grade)
    const parsedQuarter = Number(quarter)
    const trimmedTitle = String(title || '').trim()

    if (!parsedGrade || !parsedQuarter || !trimmedTitle) {
      res.status(400).json({ detail: 'Sinf, chorak va dars mavzusi to‘ldirilishi shart' })
      return
    }

    let resolvedSubjectId: string | null = null
    let resolvedSubjectName = ''

    if (subjectId) {
      const subject = await SubjectModel.findOne({ id: String(subjectId).trim() })
      if (subject) {
        resolvedSubjectId = subject.id
        resolvedSubjectName = subject.name
      }
    }

    // If author is a teacher, verify they are assigned to this subject
    if (req.user!.role === 'teacher') {
      const teacherSubjectIds = req.user!.subjectIds ?? []

      if (!resolvedSubjectId || !teacherSubjectIds.includes(resolvedSubjectId)) {
        res.status(403).json({
          detail: 'Siz faqat o‘zingizga biriktirilgan fan(lar) bo‘yicha dars qo‘sha olasiz',
        })
        return
      }
    }

    // Find next order in same grade & quarter (optionally per subject)
    const orderFilter: Record<string, any> = { grade: parsedGrade, quarter: parsedQuarter }
    if (resolvedSubjectId) {
      orderFilter.subjectId = resolvedSubjectId
    }
    const lastLesson = await LessonModel.findOne(orderFilter).sort({ order: -1 })
    const nextOrder = lastLesson ? lastLesson.order + 1 : 1

    const id = `l-${parsedGrade}-${parsedQuarter}-${nextOrder}-${Date.now().toString(36)}`

    const validLessonType = lessonType === 'control' || lessonType === 'practical' ? lessonType : 'standard'

    const newLesson = await LessonModel.create({
      id,
      grade: parsedGrade,
      quarter: parsedQuarter,
      order: nextOrder,
      title: trimmedTitle,
      authorId: req.user!.id,
      authorName: req.user!.name,
      objective: objectiveFor(trimmedTitle, parsedGrade),
      theory: theoryFor(trimmedTitle),
      practice: practiceFor(trimmedTitle),
      homework: homeworkFor(trimmedTitle),
      equipment: EQUIPMENT_BASE,
      outcomes: outcomesFor(trimmedTitle),
      videoUrl: '',
      durationMin: Number(durationMin) || 45,
      status: 'draft',
      lessonType: validLessonType,
      subjectId: resolvedSubjectId,
      subjectName: resolvedSubjectName,
    })

    res.status(201).json(newLesson)
  } catch (err) {
    next(err)
  }
})

// PUT /api/lessons/order { quarter, ids } — the topics of one grade and subject in their new order
lessonsRouter.put('/order', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const quarter = Number(req.body?.quarter)
    if (![1, 2, 3, 4].includes(quarter)) throw new HttpError(400, 'Chorak 1 dan 4 gacha bo‘lishi kerak')
    const ids: string[] = Array.isArray(req.body?.ids) ? [...new Set<string>(req.body.ids.map(String))] : []
    const lessons = await LessonModel.find({ id: { $in: ids } }).select('id title grade quarter subjectId').lean()
    if (!lessons.length || lessons.length !== ids.length) {
      throw new HttpError(409, 'Mavzular ro‘yxati o‘zgargan. Sahifani yangilab, qaytadan suring')
    }
    const { grade, subjectId } = lessons[0]
    if (lessons.some((l) => l.grade !== grade || (l.subjectId ?? null) !== (subjectId ?? null))) {
      throw new HttpError(400, 'Faqat bitta sinf va fan mavzularini tartiblash mumkin')
    }
    if (req.user!.role !== 'admin' && !(subjectId && (req.user!.subjectIds ?? []).includes(subjectId))) {
      throw new HttpError(403, 'Mavzularni faqat admin yoki shu fan o‘qituvchisi tartiblay oladi')
    }
    const arriving = lessons.filter((l) => l.quarter !== quarter)
    const held = await JournalColumnModel.findOne({ lessonId: { $in: arriving.map((l) => l.id) } }).lean()
    if (held) {
      const title = arriving.find((l) => l.id === held.lessonId)?.title
      throw new HttpError(400, `«${title}» jurnalda o‘tilgan, uni boshqa chorakka ko‘chirib bo‘lmaydi`)
    }
    await orderLessons({ grade, quarter, subjectId: subjectId ?? null }, ids)
    res.status(204).send()
  } catch (err) {
    next(err)
  }
})

// PATCH /api/lessons/:id (admin, teacher)
lessonsRouter.patch('/:id', requireAuth, requireRoles('admin', 'teacher'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lesson = await LessonModel.findOne({ id: req.params.id })
    if (!lesson) {
      res.status(404).json({ detail: 'Dars topilmadi' })
      return
    }

    const user = req.user!
    const canEdit =
      user.role === 'admin' ||
      lesson.authorId === user.id ||
      (!!lesson.subjectId && (user.subjectIds || []).includes(lesson.subjectId))
    if (!canEdit) {
      res.status(403).json({ detail: 'Bu darsni faqat admin, muallif yoki shu fan o‘qituvchisi tahrirlay oladi' })
      return
    }

    const {
      title,
      objective,
      theory,
      practice,
      homework,
      equipment,
      outcomes,
      durationMin,
      status,
      videoUrl,
      subjectId,
      lessonType,
    } = req.body || {}

    if (title !== undefined) lesson.title = String(title).trim()
    if (objective !== undefined) lesson.objective = String(objective)
    if (Array.isArray(theory)) lesson.theory = theory
    if (Array.isArray(practice)) lesson.practice = practice
    if (homework !== undefined) lesson.homework = String(homework)
    if (Array.isArray(equipment)) lesson.equipment = equipment
    if (Array.isArray(outcomes)) lesson.outcomes = outcomes
    if (durationMin !== undefined) lesson.durationMin = Number(durationMin) || 45
    if (status !== undefined && (status === 'ready' || status === 'draft')) lesson.status = status
    if (lessonType !== undefined && ['standard', 'control', 'practical'].includes(lessonType)) {
      lesson.lessonType = lessonType as any
    }
    if (videoUrl !== undefined) lesson.videoUrl = String(videoUrl)

    const previousSubjectId = lesson.subjectId ?? null
    if (subjectId !== undefined) {
      if (!subjectId) {
        lesson.subjectId = null
        lesson.subjectName = ''
      } else {
        const subject = await SubjectModel.findOne({ id: String(subjectId).trim() })
        lesson.subjectId = subject ? subject.id : null
        lesson.subjectName = subject ? subject.name : ''
      }
    }
    // Moved to another subject: the last topic there, and the numbers close up behind it.
    const moved = (lesson.subjectId ?? null) !== previousSubjectId
    if (moved) {
      const { grade, quarter } = lesson
      const last = await LessonModel.findOne({ grade, quarter, subjectId: lesson.subjectId ?? null }).sort({ order: -1 }).lean()
      lesson.order = (last?.order ?? 0) + 1
    }

    await lesson.save()
    if (moved) await closeLessonGaps({ grade: lesson.grade, quarter: lesson.quarter, subjectId: previousSubjectId })
    res.json(lesson)
  } catch (err) {
    next(err)
  }
})

// DELETE /api/lessons/:id (admin or author)
lessonsRouter.delete('/:id', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lessonId = (req as any).params?.id
    const lesson = await LessonModel.findOne({ id: lessonId })
    if (!lesson) {
      res.status(404).json({ detail: 'Dars topilmadi' })
      return
    }

    const isAuthorized = req.user!.role === 'admin' || lesson.authorId === req.user!.id
    if (!isAuthorized) {
      res.status(403).json({ detail: 'Bu darsni faqat admin yoki uni yaratgan o‘qituvchi o‘chira oladi' })
      return
    }

    // Check if bound to journal column
    const columnCount = await JournalColumnModel.countDocuments({ lessonId: lesson.id })
    if (columnCount > 0) {
      res.status(400).json({
        detail: 'Bu dars jurnalda o‘tilgan darslarga biriktirilgan — avval jurnalni tekshiring',
      })
      return
    }

    await LessonModel.deleteOne({ id: lesson.id })
    await closeLessonGaps({ grade: lesson.grade, quarter: lesson.quarter, subjectId: lesson.subjectId ?? null })
    res.status(204).send()
  } catch (err) {
    next(err)
  }
})
