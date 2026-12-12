import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startTestApp, type TestContext } from './helpers.js'

let ctx: TestContext
let child: any
let otherChild: any
let parentToken: string

before(async () => {
  ctx = await startTestApp()
  const students = (await ctx.api.get('/api/students?classId=c-5a', ctx.tokens.admin)).body
  ;[child, otherChild] = students
  const res = await ctx.api.post('/api/public/verify', { code: child.code.toLowerCase().replace('-', '') })
  assert.equal(res.status, 200)
  parentToken = res.body.token
})
after(() => ctx.stop())

test('the leaderboard never exposes other children’s codes', async () => {
  const res = await ctx.api.get('/api/public/leaderboard?scope=school', parentToken)
  assert.equal(res.status, 200)
  assert.ok(res.body.length > 1)
  assert.ok(res.body.every((e: any) => !('code' in e)))
  assert.ok(!JSON.stringify(res.body).includes(otherChild.code))
})

test('a parent only ever gets their own child', async () => {
  const res = await ctx.api.get(`/api/public/student?studentId=${otherChild.id}&code=${otherChild.code}`, parentToken)
  assert.equal(res.status, 200)
  assert.equal(res.body.id, child.id)
})

test('a code alone (without the verify step) is not accepted', async () => {
  const res = await fetch(`${ctx.base}/api/public/student?code=${otherChild.code}`, {
    headers: { 'X-Parent-Code': otherChild.code },
  })
  assert.equal(res.status, 401)
})

test('regenerating a code logs the parent out', async () => {
  await ctx.api.patch(`/api/students/${child.id}`, { code: 'regenerate' }, ctx.tokens.admin)
  assert.equal((await ctx.api.get('/api/public/student', parentToken)).status, 401)
})

test('a parent token cannot be used on staff endpoints', async () => {
  assert.equal((await ctx.api.get('/api/students', parentToken)).status, 401)
})

test('the portal gets the badges a child can earn', async () => {
  const res = await ctx.api.get('/api/public/meta', ctx.tokens.admin)
  assert.equal(res.status, 200)
  assert.ok(res.body.badges.length > 0)
  assert.ok(res.body.badges.every((b: any) => b.id && b.name && b.description))
})
