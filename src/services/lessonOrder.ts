import { LessonModel } from '../models/Lesson.js'

interface LessonGroup {
  grade: number
  quarter: number
  subjectId: string | null
}

/** Numbers a subject's topics of one grade and quarter 1, 2, 3… again, keeping their order. */
export async function closeLessonGaps({ grade, quarter, subjectId }: LessonGroup): Promise<number> {
  const lessons = await LessonModel.find({ grade, quarter, subjectId: subjectId ?? null })
    .select('id order')
    .sort({ order: 1, createdAt: 1, id: 1 })
    .lean()
  const moved = lessons.flatMap((l, i) =>
    l.order === i + 1 ? [] : [{ updateOne: { filter: { id: l.id }, update: { $set: { order: i + 1 } } } }],
  )
  // A new number is not an edit of the lesson: its «updatedAt» stays.
  if (moved.length) await LessonModel.bulkWrite(moved, { timestamps: false })
  return moved.length
}

/**
 * Puts a subject's topics of one grade and quarter in the given order. A topic may come from another quarter;
 * topics of the quarter the list leaves out (added meanwhile) stay behind the listed ones.
 */
export async function orderLessons({ grade, quarter, subjectId }: LessonGroup, ids: string[]): Promise<void> {
  const moved = await LessonModel.distinct('quarter', { id: { $in: ids }, quarter: { $ne: quarter } })
  const listed = new Set(ids)
  const others = await LessonModel.find({ grade, quarter, subjectId: subjectId ?? null, id: { $nin: ids } })
    .select('id')
    .sort({ order: 1 })
    .lean()
  await LessonModel.bulkWrite(
    [...listed, ...others.map((l) => l.id)].map((id, i) => ({
      updateOne: { filter: { id }, update: { $set: { quarter, order: i + 1 } } },
    })),
    { timestamps: false },
  )
  for (const from of moved) await closeLessonGaps({ grade, quarter: from, subjectId })
}

/** Topics deleted before numbers were closed up left gaps (9, 11). Safe to rerun. */
export async function closeAllLessonGaps(): Promise<number> {
  const groups = await LessonModel.aggregate<{ _id: LessonGroup }>([
    { $group: { _id: { grade: '$grade', quarter: '$quarter', subjectId: '$subjectId' } } },
  ])
  let moved = 0
  for (const { _id } of groups) moved += await closeLessonGaps(_id)
  return moved
}
