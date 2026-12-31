import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'

let ctx: TestContext
before(async () => {
  ctx = await startTestApp()
})
after(() => ctx.stop())

const add = (body: object, token = ctx.tokens.admin) => ctx.api.post('/api/schedule', body, token)
const slots = async () => (await ctx.api.get('/api/schedule', ctx.tokens.teacher)).body.slots

test('bells start with a default day and must follow each other', async () => {
  const { bells } = (await ctx.api.get('/api/schedule', ctx.tokens.teacher)).body
  assert.deepEqual(bells[1], { start: '09:20', end: '10:05' })

  const put = (times: unknown, token = ctx.tokens.admin) => ctx.api.put('/api/schedule/bells', { times }, token)
  assert.equal((await put([{ start: '08:00', end: '08:45' }], ctx.tokens.teacher)).status, 403)
  assert.equal((await put([{ start: '08:00', end: '07:45' }])).status, 400)
  assert.equal((await put([{ start: '08:00', end: '08:45' }, { start: '08:40', end: '09:25' }])).status, 400)
  assert.equal((await put([{ start: '8:00', end: '08:45' }])).status, 400)
  const day = (count: number) => Array.from({ length: count }, (_, i) => ({ start: `${String(i + 8).padStart(2, '0')}:00`, end: `${String(i + 8).padStart(2, '0')}:45` }))
  assert.equal((await put(day(9))).status, 400)
  assert.equal((await put(day(8))).status, 200)
  assert.equal((await put([{ start: '08:00', end: '08:45' }, { start: '08:55', end: '09:40' }])).status, 200)
  assert.equal((await ctx.api.get('/api/schedule', ctx.tokens.teacher)).body.bells.length, 2)
})

test('a class and a teacher have one lesson at a time', async () => {
  const first = await add({ classId: 'c-5a', weekday: 1, lesson: 1, subjectId: 'sub-it', teacherId: 't-test' })
  assert.equal(first.status, 201)
  assert.equal((await add({ classId: 'c-5a', weekday: 1, lesson: 1 })).status, 409)
  const busy = await add({ classId: 'c-5b', weekday: 1, lesson: 1, teacherId: 't-test' })
  assert.equal(busy.status, 409)
  assert.match(busy.body.detail, /dushanba kuni 1-soat vaqtida 5-«A»/)
  assert.equal((await add({ classId: 'c-5b', weekday: 1, lesson: 1 })).status, 201)
  assert.equal((await add({ classId: 'c-5b', weekday: 6, lesson: 1 })).status, 400)
  assert.equal((await add({ classId: 'c-5b', weekday: 1, lesson: 9 })).status, 400)
  assert.equal((await add({ classId: 'c-yo‘q', weekday: 1, lesson: 1 })).status, 404)
})

test('a teacher changes only their own lessons', async () => {
  const { teacher, other } = ctx.tokens
  assert.equal((await add({ classId: 'c-7a', weekday: 2, lesson: 1 }, teacher)).status, 403)
  const own = await add({ classId: 'c-5a', weekday: 2, lesson: 1, teacherId: 't-other' }, teacher)
  assert.equal(own.body.teacherId, 't-test')
  assert.equal((await ctx.api.patch(`/api/schedule/${own.body.id}`, { lesson: 2 }, other)).status, 403)
  assert.equal((await ctx.api.delete(`/api/schedule/${own.body.id}`, other)).status, 403)
  assert.equal((await ctx.api.patch(`/api/schedule/${own.body.id}`, { lesson: 2, room: '12' }, teacher)).status, 200)
  assert.deepEqual(
    (await slots()).find((s: any) => s.id === own.body.id),
    { id: own.body.id, classId: 'c-5a', weekday: 2, lesson: 2, subjectId: null, teacherId: 't-test', room: '12' }
  )
  assert.equal((await ctx.api.delete(`/api/schedule/${own.body.id}`, teacher)).status, 204)
})

test('two lessons change places', async () => {
  const a = (await add({ classId: 'c-5a', weekday: 3, lesson: 1, teacherId: 't-test' })).body
  const b = (await add({ classId: 'c-5a', weekday: 3, lesson: 2, teacherId: 't-other' })).body
  await add({ classId: 'c-7a', weekday: 3, lesson: 3, teacherId: 't-other' })
  assert.equal((await ctx.api.patch(`/api/schedule/${a.id}`, { swapWith: b.id }, ctx.tokens.admin)).status, 200)
  const now = await slots()
  assert.equal(now.find((s: any) => s.id === a.id).lesson, 2)
  assert.equal(now.find((s: any) => s.id === b.id).lesson, 1)
  // The other teacher already has a lesson at the third hour.
  assert.equal((await ctx.api.patch(`/api/schedule/${b.id}`, { lesson: 3 }, ctx.tokens.admin)).status, 409)
})

test('a deleted class leaves the timetable, a deleted teacher leaves the lesson open', async () => {
  await ctx.api.delete('/api/classes/c-7a', ctx.tokens.admin)
  assert.ok((await slots()).every((s: any) => s.classId !== 'c-7a'))
  await ctx.api.delete('/api/teachers/t-other', ctx.tokens.admin)
  assert.ok((await slots()).every((s: any) => s.teacherId !== 't-other'))
})
