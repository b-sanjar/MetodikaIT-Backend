import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'

let ctx: TestContext
before(async () => {
  ctx = await startTestApp()
})
after(() => ctx.stop())

const studentsOf = async (classId: string) => (await ctx.api.get(`/api/students?classId=${classId}`, ctx.tokens.admin)).body

async function openLesson(body: Record<string, unknown>, token = ctx.tokens.teacher) {
  return ctx.api.post('/api/journal/columns', { classId: 'c-5a', lessonId: 'l-5-2-1', quarter: 2, ...body }, token)
}

async function setCell(columnId: string, studentId: string, body: Record<string, unknown>, token = ctx.tokens.teacher) {
  return ctx.api.put('/api/journal/cell', { columnId, studentId, ...body }, token)
}

describe('opening a lesson', () => {
  test('marks every student present (+2) and keeps the chosen lesson type', async () => {
    const before = await studentsOf('c-5a')
    const res = await openLesson({ date: '2026-11-02', lessonType: 'control' })
    assert.equal(res.status, 201)
    assert.equal(res.body.lessonType, 'control')
    assert.equal(res.body.entries.length, before.length)
    assert.ok(res.body.entries.every((e: any) => e.attendance === 'keldi'))

    const afterOpen = await studentsOf('c-5a')
    for (const s of afterOpen) {
      assert.equal(s.points, before.find((b: any) => b.id === s.id).points + 2)
    }
  })

  test('rejects malformed dates, quarters and lesson types', async () => {
    assert.equal((await openLesson({ date: 'x|.|x' })).status, 400)
    assert.equal((await openLesson({ date: '2026-11-03', quarter: 7 })).status, 400)
    assert.equal((await openLesson({ date: '2026-11-03', lessonType: 'exam' })).status, 400)
  })

  test('is refused to a teacher who does not teach the class', async () => {
    assert.equal((await openLesson({ date: '2026-11-04' }, ctx.tokens.other)).status, 403)
  })

  test('refuses the same lesson twice on one date', async () => {
    assert.equal((await openLesson({ date: '2026-11-05' })).status, 201)
    assert.equal((await openLesson({ date: '2026-11-05' })).status, 409)
  })
})

describe('grading a cell', () => {
  test('replaces the cell points instead of adding to them, and awards the star once', async () => {
    const col = (await openLesson({ date: '2026-11-09', lessonId: 'l-5-2-2' })).body
    const [student] = await studentsOf('c-5a')
    const start = student.points

    const two = await setCell(col.id, student.id, { grade: 2, attendance: 'keldi' })
    assert.equal(two.status, 200)
    assert.equal(two.body.student.points, start - 2 - 10)

    const five = await setCell(col.id, student.id, { grade: 5 })
    assert.equal(five.body.entry.grade, 5)
    assert.equal(five.body.student.points, start - 2 + 17)
    assert.ok(five.body.student.badges.includes('star'))

    const absent = await setCell(col.id, student.id, { attendance: 'sababsiz' })
    assert.equal(absent.body.entry.grade, null)
    assert.equal(absent.body.student.points, start - 2)
  })

  test('validates grade, attendance and note', async () => {
    const col = (await openLesson({ date: '2026-11-10', lessonId: 'l-5-2-3' })).body
    const [student] = await studentsOf('c-5a')
    assert.equal((await setCell(col.id, student.id, { grade: 7 })).status, 400)
    assert.equal((await setCell(col.id, student.id, { grade: '5' })).status, 400)
    assert.equal((await setCell(col.id, student.id, { attendance: 'bor' })).status, 400)
    assert.equal((await setCell(col.id, student.id, { note: 'x'.repeat(501) })).status, 400)
  })

  test('refuses a student from another class and a teacher from another class', async () => {
    const col = (await openLesson({ date: '2026-11-11', lessonId: 'l-5-2-4' })).body
    const [outsider] = await studentsOf('c-7a')
    const [student] = await studentsOf('c-5a')
    assert.equal((await setCell(col.id, outsider.id, { grade: 5 })).status, 400)
    assert.equal((await setCell(col.id, student.id, { grade: 5 }, ctx.tokens.other)).status, 403)
  })
})

describe('cancelling a lesson', () => {
  test('takes back its points and leaves another lesson on the same date intact', async () => {
    const first = (await openLesson({ date: '2026-11-16', lessonId: 'l-5-2-1' })).body
    const second = (await openLesson({ date: '2026-11-16', lessonId: 'l-5-2-2' })).body
    const [student] = await studentsOf('c-5a')
    await setCell(second.id, student.id, { grade: 4 })
    const withBoth = (await studentsOf('c-5a')).find((s: any) => s.id === student.id).points

    assert.equal((await ctx.api.delete(`/api/journal/columns/${first.id}`, ctx.tokens.teacher)).status, 200)

    const entries = (await ctx.api.get('/api/journal?classId=c-5a', ctx.tokens.teacher)).body
    assert.ok(!entries.some((e: any) => e.columnId === first.id))
    assert.equal(entries.find((e: any) => e.columnId === second.id && e.studentId === student.id).grade, 4)
    assert.equal((await studentsOf('c-5a')).find((s: any) => s.id === student.id).points, withBoth - 2)
  })

  test('is refused to a teacher who does not teach the class', async () => {
    const col = (await openLesson({ date: '2026-11-17' })).body
    assert.equal((await ctx.api.delete(`/api/journal/columns/${col.id}`, ctx.tokens.other)).status, 403)
  })
})

describe('editing a lesson', () => {
  test('moves its entries and points to the new date', async () => {
    const col = (await openLesson({ date: '2026-11-18' })).body
    const res = await ctx.api.patch(`/api/journal/columns/${col.id}`, { date: '2026-11-19', lessonType: 'control' }, ctx.tokens.teacher)
    assert.equal(res.status, 200)
    assert.equal(res.body.lessonType, 'control')
    const entries = (await ctx.api.get('/api/journal?classId=c-5a', ctx.tokens.teacher)).body.filter((e: any) => e.columnId === col.id)
    assert.ok(entries.length > 0 && entries.every((e: any) => e.date === '2026-11-19'))
  })
})
