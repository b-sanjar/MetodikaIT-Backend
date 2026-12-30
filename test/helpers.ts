import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import mongoose from 'mongoose'
import { OTHER_TEACHER, seedFixtures, startMemoryMongo, TEST_ADMIN, TEST_TEACHER, useTestEnv } from '../dev/fixtures.js'

export interface Api {
  get(path: string, token?: string): Promise<{ status: number; body: any }>
  post(path: string, body: unknown, token?: string): Promise<{ status: number; body: any }>
  put(path: string, body: unknown, token?: string): Promise<{ status: number; body: any }>
  patch(path: string, body: unknown, token?: string): Promise<{ status: number; body: any }>
  delete(path: string, token?: string): Promise<{ status: number; body: any }>
}

export interface TestContext {
  base: string
  api: Api
  tokens: { admin: string; teacher: string; other: string }
  stop(): Promise<void>
}

/** Starts the API on a random port over a fresh in-memory database seeded with dev/fixtures.ts. */
export async function startTestApp(options: { replicaSet?: boolean } = {}): Promise<TestContext> {
  const mongo = await startMemoryMongo(options)
  useTestEnv(mongo.getUri('metodika-test'))

  const { connectDB } = await import('../src/config/db.js')
  await connectDB()
  await seedFixtures()

  const { app } = await import('../src/app.js')
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s))
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }

  const api: Api = {
    get: (p, t) => call('GET', p, undefined, t),
    post: (p, b, t) => call('POST', p, b, t),
    put: (p, b, t) => call('PUT', p, b, t),
    patch: (p, b, t) => call('PATCH', p, b, t),
    delete: (p, t) => call('DELETE', p, undefined, t),
  }

  const login = async (login: string, password: string) => {
    const res = await api.post('/api/auth/login', { login, password })
    if (res.status !== 200) throw new Error(`login ${login} failed: ${res.status}`)
    return res.body.token as string
  }

  const tokens = {
    admin: await login(TEST_ADMIN.login, TEST_ADMIN.password),
    teacher: await login(TEST_TEACHER.login, TEST_TEACHER.password),
    other: await login(OTHER_TEACHER.login, OTHER_TEACHER.password),
  }

  return {
    base,
    api,
    tokens,
    async stop() {
      await new Promise((r) => server.close(r))
      await mongoose.disconnect()
      await mongo.stop()
    },
  }
}
