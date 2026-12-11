import { NextFunction, Request, Response, Router } from 'express'
import { requireAuth } from '../middleware/auth.js'
import { StudentModel } from '../models/Student.js'
import { scoreStudents } from '../services/leaderboard.js'
import type { LeaderboardEntryDTO, LeaderboardPeriod } from '../types/index.js'

export const leaderboardRouter = Router()

// GET /api/leaderboard?period=...&classId=...&subjectId=...
leaderboardRouter.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const period = (req.query.period as LeaderboardPeriod) || 'all'
    const { classId, subjectId } = req.query

    const studentFilter: Record<string, any> = {}
    if (classId && String(classId) !== 'all') {
      studentFilter.classId = String(classId)
    }

    const students = await StudentModel.find(studentFilter).select('id points').lean()
    const entries = await scoreStudents(students, period, subjectId ? String(subjectId) : undefined)

    // Sort descending by points, then by studentId
    entries.sort((a, b) => b.points - a.points || a.studentId.localeCompare(b.studentId))

    const result: LeaderboardEntryDTO[] = entries.map((e, index) => ({
      studentId: e.studentId,
      points: e.points,
      position: index + 1,
    }))

    res.json(result)
  } catch (err) {
    next(err)
  }
})
