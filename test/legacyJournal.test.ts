import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'
import { JournalColumnModel } from '../src/models/JournalColumn.js'
import { JournalEntryModel } from '../src/models/JournalEntry.js'
import { PointsEventModel } from '../src/models/PointsEvent.js'
import { attachLegacyJournal } from '../src/services/legacyJournal.js'
import { cellPoints } from '../src/services/pointsService.js'

let ctx: TestContext
before(async () => {
  ctx = await startTestApp()
})
after(() => ctx.stop())

const DATE = '2026-10-05'
const COLUMN = `jc-c-5a-${DATE}`

describe('cells saved before lessons had columns (until 23 November)', () => {
  test('come back to the journal with their points, once', async () => {
    const students = (await ctx.api.get('/api/students?classId=c-5a', ctx.tokens.admin)).body
    const [graded, absent, reentered] = students.map((s: any) => s.id)

    // What the old journal wrote: one column a day, cells and points keyed by class and date.
    await JournalColumnModel.collection.insertOne({ id: COLUMN, classId: 'c-5a', date: DATE, lessonId: 'l-5-1-1', quarter: 1 })
    await JournalEntryModel.collection.insertMany([
      { id: `j-${graded}-${DATE}`, classId: 'c-5a', studentId: graded, date: DATE, grade: 5, attendance: 'keldi' },
      { id: `j-${absent}-${DATE}`, classId: 'c-5a', studentId: absent, date: DATE, grade: null, attendance: 'sababsiz' },
      { id: `j-${reentered}-${DATE}`, classId: 'c-5a', studentId: reentered, date: DATE, grade: 2, attendance: 'keldi' },
      // Re-entered by the teacher after the change, when the old cell looked empty.
      { id: `j-${reentered}-${COLUMN}`, classId: 'c-5a', studentId: reentered, date: DATE, columnId: COLUMN, grade: 4, attendance: 'keldi' },
    ])
    await PointsEventModel.collection.insertOne({
      id: `pe-${graded}-${DATE}-sub-it`,
      studentId: graded,
      date: DATE,
      delta: cellPoints(5, 'keldi'),
      source: 'journal',
      subjectId: 'sub-it',
      classId: 'c-5a',
      columnId: null,
    })

    const empty = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=1', ctx.tokens.teacher)).body
    assert.equal(empty.entries.length, 1)

    assert.deepEqual(await attachLegacyJournal(), { entries: 2, events: 1 })
    assert.deepEqual(await attachLegacyJournal(), { entries: 0, events: 0 })

    const board = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=1', ctx.tokens.teacher)).body
    const cell = (id: string) => board.entries.find((e: any) => e.studentId === id && e.columnId === COLUMN)
    assert.equal(cell(graded).grade, 5)
    assert.equal(cell(absent).attendance, 'sababsiz')
    assert.equal(cell(reentered).grade, 4)
    assert.equal(board.entries.length, 3)

    // Changing an old grade replaces its points instead of adding a second event.
    const pointsBefore = students.find((s: any) => s.id === graded).points
    const res = await ctx.api.put('/api/journal/cell', { columnId: COLUMN, studentId: graded, grade: 4 }, ctx.tokens.teacher)
    assert.equal(res.status, 200)
    const events = await PointsEventModel.find({ studentId: graded, date: DATE }).lean()
    assert.equal(events.length, 1)
    assert.equal(res.body.student.points - pointsBefore, cellPoints(4, 'keldi') - cellPoints(5, 'keldi'))
    assert.equal(events[0].delta, cellPoints(4, 'keldi'))
  })
})
