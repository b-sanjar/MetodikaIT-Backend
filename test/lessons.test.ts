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

test('topics are put in a new order, also from another quarter', async () => {
  const { admin, teacher, other } = ctx.tokens
  const put = (quarter: number, ids: string[], token = admin) => ctx.api.put('/api/lessons/order', { quarter, ids }, token)
  const of5 = async (quarter: number) =>
    (await ctx.api.get('/api/lessons?grade=5', admin)).body.filter((l: any) => l.quarter === quarter).map((l: any) => `${l.order}:${l.id}`)

  assert.equal((await put(1, ['l-5-1-3', 'l-5-1-1', 'l-5-1-2', 'l-5-1-4'], teacher)).status, 204)
  assert.deepEqual(await of5(1), ['1:l-5-1-3', '2:l-5-1-1', '3:l-5-1-2', '4:l-5-1-4'])

  assert.equal((await put(1, ['l-5-1-3', 'l-5-2-2', 'l-5-1-1', 'l-5-1-2'])).status, 204)
  assert.deepEqual(await of5(1), ['1:l-5-1-3', '2:l-5-2-2', '3:l-5-1-1', '4:l-5-1-2', '5:l-5-1-4'])
  assert.deepEqual(await of5(2), ['1:l-5-2-1', '2:l-5-2-3', '3:l-5-2-4'])

  assert.equal((await put(1, ['l-5-1-1'], other)).status, 403)
  assert.equal((await put(1, ['l-5-1-1', 'yo‘q'])).status, 409)
  assert.equal((await put(1, ['l-5-1-1', 'l-7-1-1'])).status, 400)
  assert.equal((await put(5, ['l-5-1-1'])).status, 400)
})

test('a topic held in the journal stays in its quarter', async () => {
  await ctx.api.post('/api/journal/columns', { classId: 'c-5a', date: '2026-12-01', lessonId: 'l-5-2-1', quarter: 2 }, ctx.tokens.admin)
  const res = await ctx.api.put('/api/lessons/order', { quarter: 3, ids: ['l-5-2-1', 'l-5-3-1'] }, ctx.tokens.admin)
  assert.equal(res.status, 400)
  assert.match(res.body.detail, /jurnalda o‘tilgan/)
})

test('subjects are put in a new order', async () => {
  const ids = (await ctx.api.get('/api/subjects', ctx.tokens.admin)).body.map((s: any) => s.id)
  const turned = [...ids].reverse()
  assert.equal((await ctx.api.put('/api/subjects/order', { ids: turned }, ctx.tokens.teacher)).status, 403)
  assert.equal((await ctx.api.put('/api/subjects/order', { ids: turned.slice(1) }, ctx.tokens.admin)).status, 409)
  assert.equal((await ctx.api.put('/api/subjects/order', { ids: turned }, ctx.tokens.admin)).status, 204)
  assert.deepEqual((await ctx.api.get('/api/subjects', ctx.tokens.admin)).body.map((s: any) => s.id), turned)
})
