// Test data shared by the local dev server (dev/memory-server.ts) and the test suite.
import { existsSync } from 'node:fs'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server'

export const TEST_ADMIN = { login: 'admin@test.local', password: 'admin12345', name: 'Test Admin' }
export const TEST_TEACHER = { id: 't-test', login: 'teacher@test.local', password: 'teacher12345' }
export const OTHER_TEACHER = { id: 't-other', login: 'other@test.local', password: 'other12345' }

// A pre-extracted binary avoids the library's non-resumable ~600 MB download (see CLAUDE.md).
const MONGO_VERSION = '7.0.14'
const cachedBinary = path.resolve(import.meta.dirname, '../node_modules/.cache/mongodb-memory-server/mongod-7.0.14.exe')

const binary = existsSync(cachedBinary) ? { systemBinary: cachedBinary, version: MONGO_VERSION } : { version: MONGO_VERSION }

/** `replicaSet`: like Atlas, with transactions; slower to start. */
export function startMemoryMongo({ replicaSet = false } = {}): Promise<MongoMemoryServer | MongoMemoryReplSet> {
  return replicaSet ? MongoMemoryReplSet.create({ binary, replSet: { count: 1 } }) : MongoMemoryServer.create({ binary })
}

/** Points process.env at the in-memory database. Must run before src/ modules are imported. */
export function useTestEnv(uri: string): void {
  process.env.MONGODB_URI = uri
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-only-jwt-secret'
  process.env.ADMIN_NAME = TEST_ADMIN.name
  process.env.ADMIN_LOGIN = TEST_ADMIN.login
  process.env.ADMIN_PASSWORD = TEST_ADMIN.password
}

const FIRST_NAMES = ['Aziz', 'Malika', 'Jasur', 'Dilnoza', 'Bekzod', 'Madina', 'Sardor', 'Nilufar', 'Otabek', 'Zarina', 'Javohir', 'Shahnoza', 'Diyor', 'Sevara', 'Temur', 'Kamola']
const FEMALE = new Set(['Malika', 'Dilnoza', 'Madina', 'Nilufar', 'Zarina', 'Shahnoza', 'Sevara', 'Kamola'])
const LAST_NAMES = ['Karimov', 'Rahimov', 'Tursunov', 'Yusupov', 'Aliyev', 'Saidov', 'Ergashev', 'Nazarov', 'Qodirov', 'Islomov']

export const CLASSES = [
  { id: 'c-5a', grade: 5, letter: 'A', teacherId: TEST_TEACHER.id, students: 14 },
  { id: 'c-5b', grade: 5, letter: 'B', teacherId: TEST_TEACHER.id, students: 14 },
  { id: 'c-7a', grade: 7, letter: 'A', teacherId: OTHER_TEACHER.id, students: 8 },
]

export async function seedFixtures(): Promise<void> {
  const { ClassGroupModel } = await import('../src/models/ClassGroup.js')
  const { TeacherModel } = await import('../src/models/Teacher.js')
  const { StudentModel, createRandomStudentCode } = await import('../src/models/Student.js')
  const { LessonModel } = await import('../src/models/Lesson.js')
  const { CURRICULUM } = await import('../src/data/curriculum.js')
  const { seedDatabaseIfNeeded } = await import('../src/services/seedService.js')

  await seedDatabaseIfNeeded()

  await TeacherModel.insertMany([
    {
      id: TEST_TEACHER.id,
      name: 'Test O‘qituvchi',
      login: TEST_TEACHER.login,
      passwordHash: await bcrypt.hash(TEST_TEACHER.password, 10),
      subjectId: 'sub-it',
      subjectIds: ['sub-it'],
      classIds: ['c-5a', 'c-5b'],
    },
    {
      id: OTHER_TEACHER.id,
      name: 'Boshqa O‘qituvchi',
      login: OTHER_TEACHER.login,
      passwordHash: await bcrypt.hash(OTHER_TEACHER.password, 10),
      subjectId: 'sub-math',
      subjectIds: ['sub-math'],
      classIds: ['c-7a'],
    },
  ])

  await ClassGroupModel.insertMany(CLASSES.map(({ students: _, ...c }) => ({ ...c, tutorId: null, leaderId: null })))

  let n = 0
  await StudentModel.insertMany(
    CLASSES.flatMap((c, ci) =>
      Array.from({ length: c.students }, (_, i) => {
        n++
        const first = FIRST_NAMES[(i * 5 + ci) % FIRST_NAMES.length]
        const last = LAST_NAMES[(i + ci * 3) % LAST_NAMES.length]
        return {
          id: `s-${n}`,
          name: `${last}${FEMALE.has(first) ? 'a' : ''} ${first}`,
          classId: c.id,
          code: createRandomStudentCode(),
        }
      })
    )
  )

  await LessonModel.insertMany(
    [5, 7].flatMap((grade) =>
      CURRICULUM[grade].flatMap((topics, qi) =>
        topics.map((title, i) => ({
          id: `l-${grade}-${qi + 1}-${i + 1}`,
          grade,
          quarter: qi + 1,
          order: i + 1,
          title,
          authorId: 'u-admin',
          authorName: TEST_ADMIN.name,
          objective: `${title} mavzusini o‘rganish`,
          status: 'ready',
          lessonType: 'standard',
          subjectId: 'sub-it',
          subjectName: 'IT va dasturlash',
        }))
      )
    )
  )
}
