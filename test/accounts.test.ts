import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { TEST_ADMIN } from '../dev/fixtures.js'
import { startTestApp, type TestContext } from './helpers.js'

let ctx: TestContext
before(async () => {
  ctx = await startTestApp()
})
after(() => ctx.stop())

describe('startup seed', () => {
  test('keeps a password changed through the profile and never removes users', async () => {
    const { ensureAdminUser } = await import('../src/services/seedService.js')
    const { UserModel } = await import('../src/models/User.js')
    await UserModel.create({ id: 'u-viewer', name: 'Kuzatuvchi', login: 'viewer@test.local', passwordHash: 'x', role: 'viewer' })

    assert.equal((await ctx.api.patch('/api/profile', { password: 'new-password-1' }, ctx.tokens.admin)).status, 200)
    await ensureAdminUser()

    assert.equal((await ctx.api.post('/api/auth/login', { login: TEST_ADMIN.login, password: 'new-password-1' })).status, 200)
    assert.equal((await ctx.api.post('/api/auth/login', { login: TEST_ADMIN.login, password: TEST_ADMIN.password })).status, 401)
    assert.ok(await UserModel.exists({ login: 'viewer@test.local' }))
  })
})

describe('students', () => {
  test('creating a student ignores client-supplied points, badges and code', async () => {
    const res = await ctx.api.post(
      '/api/students',
      { name: '  Yangi O‘quvchi ', classId: 'c-5a', points: 9999, badges: ['star'], code: 'AA-00000' },
      ctx.tokens.teacher
    )
    assert.equal(res.status, 201)
    assert.equal(res.body.name, 'Yangi O‘quvchi')
    assert.equal(res.body.points, 0)
    assert.deepEqual(res.body.badges, [])
    assert.match(res.body.code, /^[A-Z]{2}-\d{5}$/)
    assert.notEqual(res.body.code, 'AA-00000')
  })

  test('editing a student cannot set points, badges or a chosen code', async () => {
    const [student] = (await ctx.api.get('/api/students?classId=c-5a', ctx.tokens.teacher)).body
    const res = await ctx.api.patch(`/api/students/${student.id}`, { points: 500, badges: ['project'], code: 'ZZ-11111' }, ctx.tokens.teacher)
    assert.equal(res.status, 200)
    assert.equal(res.body.points, student.points)
    assert.deepEqual(res.body.badges, student.badges)
    assert.equal(res.body.code, student.code)
  })

  test('rewards are bounded, use known badges and need a teacher of the class', async () => {
    const [student] = (await ctx.api.get('/api/students?classId=c-5a', ctx.tokens.teacher)).body
    const reward = (body: unknown, token = ctx.tokens.teacher) => ctx.api.post(`/api/students/${student.id}/points`, body, token)

    assert.equal((await reward({ points: 1000 })).status, 400)
    assert.equal((await reward({ points: 2.5 })).status, 400)
    assert.equal((await reward({ points: 5, badgeId: 'hacker' })).status, 400)
    assert.equal((await reward({ points: 5 }, ctx.tokens.other)).status, 403)

    const ok = await reward({ points: 5, badgeId: 'helper' })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.points, student.points + 5)
    assert.ok(ok.body.badges.includes('helper'))
  })
})

describe('errors', () => {
  test('a malformed id is a 4xx, not a server error', async () => {
    const res = await ctx.api.post('/api/classes', { grade: 'abc', letter: 'Z' }, ctx.tokens.admin)
    assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`)
  })

  test('an oversized body is rejected with 413', async () => {
    const res = await ctx.api.patch('/api/profile', { name: 'x'.repeat(2_000_000) }, ctx.tokens.admin)
    assert.equal(res.status, 413)
  })
})

describe('profile', () => {
  test('saving a teacher profile keeps their subjects, classes and title', async () => {
    const res = await ctx.api.patch('/api/profile', { name: 'Yangi Ism' }, ctx.tokens.teacher)
    assert.equal(res.status, 200)
    assert.equal(res.body.name, 'Yangi Ism')
    assert.deepEqual(res.body.subjectIds, ['sub-it'])
    assert.ok(res.body.classIds.includes('c-5a'))
    assert.ok(!res.body.title.includes('IT va dasturlash') || res.body.subjectNames?.length)
    assert.ok(!('kind' in res.body))
  })

  test('only small JPEG, PNG or WEBP avatars are accepted', async () => {
    const patch = (photo: unknown) => ctx.api.patch('/api/profile', { photo }, ctx.tokens.teacher)
    assert.equal((await patch('javascript:alert(1)')).status, 400)
    assert.equal((await patch('data:image/svg+xml;base64,PHN2Zz4=')).status, 400)
    assert.equal((await patch(`data:image/jpeg;base64,${'A'.repeat(500_000)}`)).status, 400)
    assert.equal((await patch('data:image/png;base64,iVBORw0KGgo=')).status, 200)
    assert.equal((await patch('none')).body.photo, '')
  })
})

test('API responses never carry Mongo’s internal _id or __v', async () => {
  for (const path of ['/api/students?classId=c-5a', '/api/classes', '/api/journal/columns?classId=c-5a', '/api/subjects']) {
    const body = JSON.stringify((await ctx.api.get(path, ctx.tokens.admin)).body)
    assert.ok(!body.includes('"_id"') && !body.includes('"__v"'), path)
  }
})
