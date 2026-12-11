// Local development against a throwaway in-memory MongoDB, filled with test data.
// Never touches the database configured in .env.
import mongoose from 'mongoose'
import { OTHER_TEACHER, seedFixtures, startMemoryMongo, TEST_ADMIN, TEST_TEACHER, useTestEnv } from './fixtures.js'

const mongo = await startMemoryMongo()
useTestEnv(mongo.getUri('metodika-dev'))
process.env.NODE_ENV = 'development'

const { connectDB } = await import('../src/config/db.js')
await connectDB()
await seedFixtures()

const { app } = await import('../src/app.js')
const port = Number(process.env.PORT) || 8000
const server = app.listen(port, () => {
  console.log(`[Dev] API http://localhost:${port} — in-memory MongoDB, test ma’lumotlari bilan`)
  console.log(`[Dev] Admin: ${TEST_ADMIN.login} / ${TEST_ADMIN.password}`)
  console.log(`[Dev] O‘qituvchi: ${TEST_TEACHER.login} / ${TEST_TEACHER.password} · ${OTHER_TEACHER.login} / ${OTHER_TEACHER.password}`)
})

const shutdown = async () => {
  server.close()
  await mongoose.disconnect().catch(() => {})
  await mongo.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
