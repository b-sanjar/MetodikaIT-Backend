import { NextFunction, Request, Response, Router } from 'express'
import { requireAuth, requireRoles } from '../middleware/auth.js'
import { LessonModel } from '../models/Lesson.js'
import { ScheduleSlotModel } from '../models/Schedule.js'
import { SubjectModel } from '../models/Subject.js'
import { TeacherModel } from '../models/Teacher.js'

export const subjectsRouter = Router()

// GET /api/subjects
subjectsRouter.get('/', requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [subjects, teacherCounts, lessonCounts] = await Promise.all([
      SubjectModel.find().sort({ order: 1, name: 1 }).lean(),
      TeacherModel.aggregate<{ _id: string; count: number }>([
        { $match: { subjectId: { $ne: null } } },
        { $group: { _id: '$subjectId', count: { $sum: 1 } } },
      ]),
      LessonModel.aggregate<{ _id: string; count: number }>([
        { $match: { subjectId: { $ne: null } } },
        { $group: { _id: '$subjectId', count: { $sum: 1 } } },
      ]),
    ])

    const teacherCountMap = new Map<string, number>()
    for (const row of teacherCounts) {
      if (row._id) teacherCountMap.set(row._id, row.count)
    }

    const lessonCountMap = new Map<string, number>()
    for (const row of lessonCounts) {
      if (row._id) lessonCountMap.set(row._id, row.count)
    }

    const result = subjects.map((s) => ({
      id: s.id,
      name: s.name,
      code: s.code || '',
      description: s.description || '',
      color: s.color || 'indigo',
      icon: s.icon || 'BookOpen',
      order: s.order || 0,
      teacherCount: teacherCountMap.get(s.id) || 0,
      lessonCount: lessonCountMap.get(s.id) || 0,
    }))

    res.json(result)
  } catch (err) {
    next(err)
  }
})

// POST /api/subjects (admin only)
subjectsRouter.post('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, code, description, color, icon, order } = req.body || {}

    const trimmedName = String(name || '').trim()
    if (!trimmedName) {
      res.status(400).json({ detail: 'Fan nomi kiritilishi shart' })
      return
    }

    const existing = await SubjectModel.findOne({ name: { $regex: new RegExp(`^${trimmedName}$`, 'i') } })
    if (existing) {
      res.status(409).json({ detail: 'Bunday fan allaqachon mavjud' })
      return
    }

    const count = await SubjectModel.countDocuments()
    const id = `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

    const subject = await SubjectModel.create({
      id,
      name: trimmedName,
      code: String(code || '').trim().toUpperCase(),
      description: String(description || '').trim(),
      color: color || 'indigo',
      icon: icon || 'BookOpen',
      order: Number(order) || count + 1,
    })

    res.status(201).json(subject)
  } catch (err) {
    next(err)
  }
})

// PUT /api/subjects/order { ids } (admin only)
subjectsRouter.put('/order', requireAuth, requireRoles('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ids: string[] = Array.isArray(req.body?.ids) ? [...new Set<string>(req.body.ids.map(String))] : []
    if (!ids.length || ids.length !== (await SubjectModel.countDocuments()) || ids.length !== (await SubjectModel.countDocuments({ id: { $in: ids } }))) {
      res.status(409).json({ detail: 'Fanlar ro‘yxati o‘zgargan. Sahifani yangilab, qaytadan suring' })
      return
    }
    await SubjectModel.bulkWrite(ids.map((id, i) => ({ updateOne: { filter: { id }, update: { $set: { order: i + 1 } } } })))
    res.status(204).send()
  } catch (err) {
    next(err)
  }
})

// PATCH /api/subjects/:id (admin only)
subjectsRouter.patch('/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const subject = await SubjectModel.findOne({ id: req.params.id })
    if (!subject) {
      res.status(404).json({ detail: 'Fan topilmadi' })
      return
    }

    const { name, code, description, color, icon, order } = req.body || {}

    if (name !== undefined) {
      const trimmedName = String(name).trim()
      if (!trimmedName) {
        res.status(400).json({ detail: 'Fan nomi bo‘sh bo‘lishi mumkin emas' })
        return
      }

      const duplicate = await SubjectModel.findOne({
        id: { $ne: subject.id },
        name: { $regex: new RegExp(`^${trimmedName}$`, 'i') },
      })
      if (duplicate) {
        res.status(409).json({ detail: 'Bu nomdagi fan allaqachon mavjud' })
        return
      }
      subject.name = trimmedName
    }

    if (code !== undefined) subject.code = String(code).trim().toUpperCase()
    if (description !== undefined) subject.description = String(description).trim()
    if (color !== undefined) subject.color = String(color)
    if (icon !== undefined) subject.icon = String(icon)
    if (order !== undefined) subject.order = Number(order) || 0

    await subject.save()

    // Update denormalized subjectName in lessons
    if (name !== undefined) {
      await LessonModel.updateMany({ subjectId: subject.id }, { subjectName: subject.name })
    }

    res.json(subject)
  } catch (err) {
    next(err)
  }
})

// DELETE /api/subjects/:id (admin only)
subjectsRouter.delete('/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const subject = await SubjectModel.findOne({ id: req.params.id })
    if (!subject) {
      res.status(404).json({ detail: 'Fan topilmadi' })
      return
    }

    const teachersCount = await TeacherModel.countDocuments({ subjectId: subject.id })
    if (teachersCount > 0) {
      res.status(400).json({
        detail: `Ushbu fanga ${teachersCount} nafar o‘qituvchi biriktirilgan. Avval ularni boshqa fanga o‘tkazing.`,
      })
      return
    }

    await SubjectModel.deleteOne({ id: subject.id })
    await ScheduleSlotModel.updateMany({ subjectId: subject.id }, { subjectId: null })
    // Clear subjectId from any lessons that had this subject
    await LessonModel.updateMany({ subjectId: subject.id }, { subjectId: null, subjectName: '' })

    res.status(204).send()
  } catch (err) {
    next(err)
  }
})
