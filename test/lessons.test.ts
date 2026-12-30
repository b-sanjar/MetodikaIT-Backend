import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'
import { LessonModel } from '../src/models/Lesson.js'
import { closeAllLessonGaps } from '../src/services/lessonOrder.js'

let ctx: TestContext
before(async () => {
  ctx = await startTestApp()
})
after(() => ctx.stop())

const numbers = async (quarter: number) =>
  (await ctx.api.get('/api/lessons?grade=7', ctx.tokens.admin)).body
    .filter((l: any) => l.quarter === quarter && l.subjectId === 'sub-it')
    .map((l: any) => [l.order, l.id])

test('deleting a topic closes the gap in the numbers', async () => {
  assert.equal((await ctx.api.delete('/api/lessons/l-7-1-2', ctx.tokens.admin)).status, 204)
  assert.deepEqual(await numbers(1), [[1, 'l-7-1-1'], [2, 'l-7-1-3'], [3, 'l-7-1-4']])

  const added = await ctx.api.post('/api/lessons', { grade: 7, quarter: 1, title: 'Yangi mavzu', subjectId: 'sub-it' }, ctx.tokens.admin)
  assert.equal(added.body.order, 4)
})

test('a topic moved to another subject leaves no gap behind', async () => {
  const moved = await ctx.api.patch('/api/lessons/l-7-2-1', { subjectId: 'sub-math' }, ctx.tokens.admin)
  assert.equal(moved.body.order, 1)
  assert.deepEqual(await numbers(2), [[1, 'l-7-2-2'], [2, 'l-7-2-3'], [3, 'l-7-2-4']])
})

test('gaps left by earlier deletions are closed once', async () => {
  await LessonModel.updateOne({ id: 'l-7-3-4' }, { order: 11 })
  assert.equal(await closeAllLessonGaps(), 1)
  assert.equal(await closeAllLessonGaps(), 0)
  assert.deepEqual((await numbers(3)).map(([n]: any) => n), [1, 2, 3, 4])
})
