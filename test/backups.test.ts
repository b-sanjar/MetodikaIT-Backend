import assert from 'node:assert/strict'
import { gunzipSync, gzipSync } from 'node:zlib'
import { after, before, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'
import { BackupModel } from '../src/models/Backup.js'
import { JournalEntryModel } from '../src/models/JournalEntry.js'
import { StudentModel } from '../src/models/Student.js'
import { TeacherModel } from '../src/models/Teacher.js'
import { createBackup, dailyBackup } from '../src/services/backup.js'

let ctx: TestContext
before(async () => {
  ctx = await startTestApp({ replicaSet: true })
})
after(() => ctx.stop())

const upload = (data: Uint8Array, token = ctx.tokens.admin) =>
  fetch(`${ctx.base}/api/backups/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/gzip', Authorization: `Bearer ${token}` },
    body: data as BodyInit,
  })

test('only an administrator sees and restores copies', async () => {
  assert.equal((await ctx.api.get('/api/backups', ctx.tokens.teacher)).status, 403)
  assert.equal((await ctx.api.post('/api/backups', {}, ctx.tokens.teacher)).status, 403)
  assert.equal((await upload(gzipSync('{}'), ctx.tokens.teacher)).status, 403)
  assert.equal((await ctx.api.get('/api/backups')).status, 401)
})

test('the daily copy is taken once a day and old ones are thinned out', async () => {
  assert.ok(await dailyBackup())
  assert.equal(await dailyBackup(), null)

  const day = (i: number) => new Date(Date.UTC(2026, 5, 1) + i * 86400_000)
  await BackupModel.insertMany(
    Array.from({ length: 40 }, (_, i) => ({
      id: `old-${i}`,
      kind: 'auto',
      day: day(i).toISOString().slice(0, 10),
      size: 1,
      data: Buffer.from('x'),
      createdAt: day(i),
    }))
  )
  await BackupModel.deleteOne({ id: { $regex: '^b-auto' } })
  await dailyBackup()
  const kept = (await BackupModel.find({ kind: 'auto' }).sort({ createdAt: 1 }).lean()).map((b) => b.day)
  assert.equal(kept.length, 15)
  assert.equal(kept[0], '2026-06-01')
  await BackupModel.deleteMany({})
})

test('a restore brings back what was deleted, changed and added since, and can be undone', async () => {
  const { admin, teacher } = ctx.tokens
  const column = (await ctx.api.post('/api/journal/columns', { classId: 'c-5a', date: '2026-12-01', lessonId: 'l-5-2-1', quarter: 2 }, teacher)).body
  await ctx.api.put('/api/journal/cell', { classId: 'c-5a', studentId: 's-1', date: '2026-12-01', columnId: column.id, grade: 5, attendance: 'keldi' }, teacher)
  const before = await StudentModel.find().sort({ id: 1 }).lean()
  const entries = await JournalEntryModel.countDocuments()
  assert.equal(entries, 14)

  const { id } = (await ctx.api.post('/api/backups', {}, admin)).body
  assert.equal((await ctx.api.delete('/api/classes/c-5a', admin)).status, 204)
  await ctx.api.patch('/api/students/s-20', { name: 'Boshqa Ism' }, admin)
  await ctx.api.post('/api/students', { name: 'Yangi O‘quvchi', classId: 'c-5b' }, admin)
  assert.equal(await JournalEntryModel.countDocuments(), 0)

  const compared = (await ctx.api.get(`/api/backups/${id}/compare`, admin)).body
  assert.deepEqual(compared.students, { back: 14, changed: 1, gone: 1 })
  assert.deepEqual(compared.journalEntries, { back: 14, changed: 0, gone: 0 })
  assert.deepEqual(compared.lessons, { back: 0, changed: 0, gone: 0 })

  const restored = await ctx.api.post(`/api/backups/${id}/restore`, {}, admin)
  assert.equal(restored.status, 200)
  assert.deepEqual(await StudentModel.find().sort({ id: 1 }).lean(), before)
  assert.equal(await JournalEntryModel.countDocuments(), entries)
  const board = (await ctx.api.get('/api/journal/board?classId=c-5a&quarter=2&year=2026', teacher)).body
  assert.equal(board.entries.find((e: any) => e.studentId === 's-1').grade, 5)
  assert.equal((await ctx.api.post('/api/auth/login', { login: 'teacher@test.local', password: 'teacher12345' })).status, 200)

  // Deleting the class kept a copy, and so did the restore itself.
  const list = (await ctx.api.get('/api/backups', admin)).body
  assert.equal(list.filter((b: any) => b.kind === 'safety').length, 2)
  assert.ok(list.every((b: any) => b.data === undefined))

  await ctx.api.post(`/api/backups/${restored.body.safetyId}/restore`, {}, admin)
  assert.equal(await StudentModel.countDocuments({ classId: 'c-5a' }), 0)
  await ctx.api.post(`/api/backups/${id}/restore`, {}, admin)
})

test('an interrupted restore changes nothing', async () => {
  const id = await createBackup('manual')
  await StudentModel.updateMany({ classId: 'c-7a' }, { points: 999 })
  const changed = () => StudentModel.countDocuments({ points: 999 })
  const { collection } = StudentModel
  const insert = collection.insertMany
  // The changed students are already removed when the connection breaks.
  collection.insertMany = (() => Promise.reject(new Error('uzildi'))) as any
  assert.equal((await ctx.api.post(`/api/backups/${id}/restore`, {}, ctx.tokens.admin)).status, 500)
  collection.insertMany = insert
  assert.equal(await changed(), 8)
  assert.equal((await ctx.api.post(`/api/backups/${id}/restore`, {}, ctx.tokens.admin)).status, 200)
  assert.equal(await changed(), 0)
  assert.equal(await StudentModel.countDocuments(), 36)
})

test('a downloaded file can be brought back; anything else is refused', async () => {
  const id = await createBackup('manual')
  const res = await fetch(`${ctx.base}/api/backups/${id}/file`, { headers: { Authorization: `Bearer ${ctx.tokens.admin}` } })
  assert.match(res.headers.get('content-disposition')!, /metodika-\d{4}-\d\d-\d\d\.json\.gz/)
  const file = new Uint8Array(await res.arrayBuffer())
  const content = JSON.parse(gunzipSync(file).toString())
  assert.equal(content.collections.students.length, 36)
  assert.equal(content.collections.users, undefined)

  const uploaded = await upload(file)
  assert.equal(uploaded.status, 201)
  const compared = (await ctx.api.get(`/api/backups/${((await uploaded.json()) as any).id}/compare`, ctx.tokens.admin)).body
  assert.ok(Object.values(compared).every((c: any) => c.back + c.changed + c.gone === 0))

  await TeacherModel.updateOne({ id: 't-test' }, { name: 'Boshqacha' })
  for (const bad of [new TextEncoder().encode('salom'), gzipSync('{}'), gzipSync(JSON.stringify({ format: 'metodika-backup', collections: { students: [{ id: 'x' }] } }))]) {
    assert.equal((await upload(bad)).status, 400)
  }
})
