import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'
import { currentSchoolYear, schoolYearOf } from '../src/utils/schoolYear.js'
import { computeYearGrade } from '../src/services/yearGrades.js'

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

describe('quarter grade', () => {
  test('counts an oraliq nazorat twice and rounds half up', async () => {
    const { computeQuarterGrade } = await import('../src/services/quarterGrade.js')
    assert.equal(computeQuarterGrade([]), null)
    assert.deepEqual(computeQuarterGrade([{ grade: 4 }, { grade: 5 }]), { grade: 5, average: 4.5, count: 2 })
    assert.deepEqual(computeQuarterGrade([{ grade: 5 }, { grade: 3, lessonType: 'control' }]), { grade: 4, average: 3.67, count: 2 })
    assert.equal(computeQuarterGrade([{ grade: 3 }, { grade: null }, { grade: 4, lessonType: 'control' }])!.grade, 4)
    assert.equal(computeQuarterGrade([{ grade: 2 }, { grade: 2 }, { grade: 3 }])!.grade, 2)
  })

  test('a teacher can set and clear their own quarter grade', async () => {
    const [student] = await studentsOf('c-5a')
    const put = (grade: unknown, token = ctx.tokens.teacher) =>
      ctx.api.put('/api/journal/quarter-grade', { studentId: student.id, subjectId: 'sub-it', quarter: 3, schoolYear: 2026, grade }, token)

    assert.equal((await put(6)).status, 400)
    assert.equal((await put(5, ctx.tokens.other)).status, 403)
    assert.equal((await put(5)).body.grade, 5)
    assert.equal((await put(4)).body.grade, 4)

    const board = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=3&year=2026', ctx.tokens.teacher)).body
    assert.deepEqual(
      board.quarterGrades.filter((g: any) => g.studentId === student.id).map((g: any) => g.grade),
      [4]
    )
    assert.equal((await put(null)).status, 200)
    const after = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=3&year=2026', ctx.tokens.teacher)).body
    assert.equal(after.quarterGrades.length, 0)
  })
})

describe('journal board', () => {
  test('returns only the requested quarter, with lesson titles and subjects', async () => {
    await openLesson({ date: '2027-01-15', lessonId: 'l-5-3-1', quarter: 3, lessonType: 'control' })
    const board = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=3&year=2026', ctx.tokens.teacher)).body
    assert.ok(board.columns.length >= 1)
    assert.ok(board.columns.every((c: any) => c.quarter === 3 && c.subjectId === 'sub-it' && c.lessonTitle))
    assert.equal(board.students.length, (await studentsOf('c-5a')).length)
    assert.ok(board.entries.every((e: any) => board.columns.some((c: any) => c.id === e.columnId)))
    assert.ok(board.lessons.length > 0 && !('theory' in board.lessons[0]))
    assert.ok(board.lessons.every((l: any) => typeof l.createdAt === 'string'))
  })

  test('a school year runs from September to August', () => {
    assert.equal(schoolYearOf('2026-09-01'), 2026)
    assert.equal(schoolYearOf('2027-05-25'), 2026)
    assert.equal(schoolYearOf('2026-08-31'), 2025)
  })

  test('keeps school years apart', async () => {
    const lastYear = (await openLesson({ date: '2025-11-12', lessonId: 'l-5-2-1', quarter: 2 })).body
    const [student] = await studentsOf('c-5a')
    await setCell(lastYear.id, student.id, { grade: 2 })
    const set = (body: object) =>
      ctx.api.put('/api/journal/quarter-grade', { studentId: student.id, subjectId: 'sub-it', quarter: 2, ...body }, ctx.tokens.teacher)
    assert.equal((await set({ grade: 3, schoolYear: 2025 })).status, 200)
    assert.equal((await set({ grade: 5, schoolYear: 2026 })).status, 200)

    const board = (y: string) => ctx.api.get(`/api/journal/board?classId=c-5a&quarter=2${y}`, ctx.tokens.teacher)
    assert.equal((await board('')).body.schoolYear, currentSchoolYear())
    const current = (await board('&year=2026')).body
    assert.ok(!current.columns.some((c: any) => c.id === lastYear.id))
    assert.equal(current.quarterGrades.find((g: any) => g.studentId === student.id).grade, 5)

    assert.ok(current.schoolYears.includes(2025) && current.schoolYears.includes(2026))
    const old = (await board('&year=2025')).body
    assert.deepEqual(old.columns.map((c: any) => c.id), [lastYear.id])
    assert.equal(old.quarterGrades.find((g: any) => g.studentId === student.id).grade, 3)
    assert.equal((await board('&year=abc')).status, 400)
  })

  test('is closed to a teacher of another class', async () => {
    assert.equal((await ctx.api.get('/api/journal/board?classId=c-5a&quarter=1', ctx.tokens.other)).status, 403)
    assert.equal((await ctx.api.get('/api/journal/board?classId=c-5a&quarter=9', ctx.tokens.teacher)).status, 400)
  })
})

describe('moving a student to another class', () => {
  test('takes their grades and points along and frees the old class', async () => {
    const col = (await openLesson({ date: '2027-01-20', lessonId: 'l-5-3-2', quarter: 3 })).body
    const [student] = await studentsOf('c-5b')
    const [classmate] = await studentsOf('c-5a')
    const colB = (await openLesson({ classId: 'c-5b', date: '2027-01-21', lessonId: 'l-5-3-2', quarter: 3 })).body
    await setCell(colB.id, student.id, { grade: 5 })
    const points = (await studentsOf('c-5b')).find((s: any) => s.id === student.id).points

    const moved = await ctx.api.patch(`/api/students/${student.id}`, { classId: 'c-5a' }, ctx.tokens.teacher)
    assert.equal(moved.status, 200)
    assert.equal(moved.body.classId, 'c-5a')
    assert.equal(moved.body.points, points)

    const board = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=3&year=2026', ctx.tokens.teacher)).body
    assert.ok(board.students.some((s: any) => s.id === student.id))
    assert.ok(board.otherColumns.some((c: any) => c.id === colB.id))
    assert.equal(board.entries.find((e: any) => e.columnId === colB.id && e.studentId === student.id).grade, 5)
    assert.ok(!board.entries.some((e: any) => e.columnId === colB.id && e.studentId !== student.id))
    assert.ok(board.columns.some((c: any) => c.id === col.id))

    const oldBoard = (await ctx.api.get('/api/journal/board?classId=c-5b&quarter=3&year=2026', ctx.tokens.teacher)).body
    assert.ok(!oldBoard.students.some((s: any) => s.id === student.id))
    // The old lesson can no longer be graded for them, but classmates of the new class still can.
    assert.equal((await setCell(colB.id, student.id, { grade: 4 })).status, 400)
    assert.equal((await setCell(col.id, classmate.id, { grade: 4 })).status, 200)
  })
})

describe('annual grades', () => {
  test('the annual grade is the average of the quarter grades so far, rounded half up', () => {
    assert.equal(computeYearGrade([5, 4, null, null])?.grade, 5)
    assert.equal(computeYearGrade([4, 3])?.grade, 4)
    assert.deepEqual(computeYearGrade([3, 3, 4]), { grade: 3, average: 3.33, quarters: 3 })
    assert.equal(computeYearGrade([null, null]), null)
  })

  test('a class’s year counts only that year’s quarters, overrides included', async () => {
    const student = (await studentsOf('c-5b')).at(-1)
    const q1 = (await openLesson({ classId: 'c-5b', date: '2026-10-06', lessonId: 'l-5-1-1', quarter: 1 })).body
    const q2 = (await openLesson({ classId: 'c-5b', date: '2026-11-24', lessonId: 'l-5-2-1', quarter: 2 })).body
    const old = (await openLesson({ classId: 'c-5b', date: '2025-10-07', lessonId: 'l-5-1-1', quarter: 1 })).body
    await setCell(q1.id, student.id, { grade: 5 })
    await setCell(q2.id, student.id, { grade: 4 })
    await setCell(old.id, student.id, { grade: 2 })

    const year = (y = 2026) => ctx.api.get(`/api/journal/year?classId=c-5b&year=${y}`, ctx.tokens.teacher)
    const own = (body: any) => body.grades[student.id].find((g: any) => g.subjectId === 'sub-it')
    let it = own((await year()).body)
    assert.deepEqual(it.quarters.map((q: any) => q.grade), [5, 4, null, null])
    assert.deepEqual(it.year, { grade: 5, average: 4.5, quarters: 2 })

    await ctx.api.put(
      '/api/journal/quarter-grade',
      { studentId: student.id, subjectId: 'sub-it', quarter: 2, schoolYear: 2026, grade: 3 },
      ctx.tokens.teacher,
    )
    it = own((await year()).body)
    assert.equal(it.quarters[1].override, 3)
    assert.equal(it.year.grade, 4)

    const last = own((await year(2025)).body)
    assert.deepEqual(last.quarters.map((q: any) => q.grade), [2, null, null, null])
    assert.equal((await ctx.api.get('/api/journal/year?classId=c-5b', ctx.tokens.other)).status, 403)

    const report = (await ctx.api.get(`/api/students/${student.id}/year?year=2026`, ctx.tokens.teacher)).body
    assert.ok(report.entries.every((e: any) => e.date >= '2026-09-01' && e.quarter && e.subjectId !== undefined))
    assert.ok(report.entries.some((e: any) => e.columnId === q2.id && e.quarter === 2 && e.lessonTitle))
    assert.ok(report.schoolYears.includes(2025) && report.schoolYears.includes(2026))
    assert.equal(report.grades[0].year.grade, 4)
  })

  test('a parent sees only their own child’s year', async () => {
    const [child, other] = await studentsOf('c-5b')
    const parent = (await ctx.api.post('/api/public/verify', { code: child.code })).body.token
    const res = await ctx.api.get(`/api/public/year?year=2026&studentId=${other.id}`, parent)
    assert.equal(res.status, 200)
    assert.equal(res.body.studentId, child.id)
    assert.equal((await ctx.api.get(`/api/public/year?studentId=${other.id}`, ctx.tokens.teacher)).body.studentId, other.id)
    assert.equal((await ctx.api.get('/api/public/year?year=x', parent)).status, 400)
  })
})

describe('home page overview', () => {
  const overview = async (query = 'quarter=4&year=2026', token = ctx.tokens.teacher) =>
    ctx.api.get(`/api/journal/overview?${query}`, token)

  test('sums up a class’s quarter, weighing oraliq nazorat double', async () => {
    const [a, b] = await studentsOf('c-5a')
    const standard = (await openLesson({ date: '2027-04-12', quarter: 4 })).body
    const control = (await openLesson({ date: '2027-04-19', quarter: 4, lessonType: 'control' })).body
    await setCell(standard.id, a.id, { grade: 5, attendance: 'keldi' })
    await setCell(control.id, a.id, { grade: 3, attendance: 'keldi' })
    await setCell(control.id, b.id, { attendance: 'sababsiz' })

    const { body } = await overview()
    const own = body.classes.find((c: any) => c.classId === 'c-5a')
    const marked = standard.entries.length + control.entries.length
    assert.equal(own.lessons, 2)
    assert.equal(own.average, 3.67)
    assert.deepEqual(own.counts, { 5: 1, 4: 0, 3: 1, 2: 0 })
    assert.deepEqual(own.trend, [5, 3])
    assert.equal(own.attendancePct, Math.round(((marked - 1) / marked) * 100))
    assert.equal(body.recent[0].id, control.id)
    assert.equal(body.recent[0].absent, 1)
  })

  test('lists teaching days and the students who need attention', async () => {
    const [, , , , , weak, fine] = await studentsOf('c-5b')
    for (const [i, [low, high]] of [[4, 4], [4, 5], [3, 4], [2, 4], [2, 5]].entries()) {
      const { body: column } = await openLesson({ classId: 'c-5b', lessonId: 'l-5-3-1', date: `2027-02-0${i + 1}`, quarter: 3 })
      await setCell(column.id, weak.id, { grade: low })
      await setCell(column.id, fine.id, { grade: high })
    }
    const { body } = await overview('quarter=3&year=2026')
    const listed = body.attention.find((a: any) => a.studentId === weak.id)
    assert.deepEqual(listed, { studentId: weak.id, classId: 'c-5b', average: 3, absences: 0, reasons: ['low', 'falling'] })
    assert.ok(!body.attention.some((a: any) => a.studentId === fine.id))
    assert.deepEqual(body.activity.find((d: any) => d.date === '2027-02-03'), { date: '2027-02-03', lessons: 1, grades: 2, absences: 0 })
  })

  test('shows a teacher only their own classes and an admin all of them', async () => {
    const ids = async (token: string) => (await overview('quarter=4&year=2026', token)).body.classes.map((c: any) => c.classId).sort()
    assert.deepEqual(await ids(ctx.tokens.other), ['c-7a'])
    assert.deepEqual(await ids(ctx.tokens.admin), ['c-5a', 'c-5b', 'c-7a'])
  })

  test('is empty where nothing was taught and refuses a bad quarter', async () => {
    const { body } = await overview('quarter=4&year=2020')
    assert.deepEqual(body.recent, [])
    assert.ok(body.classes.every((c: any) => c.average === null && c.attendancePct === null))
    assert.equal((await overview('quarter=9')).status, 400)
  })
})
