import compression from 'compression'
import cors from 'cors'
import express from 'express'
import rateLimit from 'express-rate-limit'
import helmet from 'helmet'
import mongoose from 'mongoose'
import { errorHandler } from './middleware/error.js'
import { authRouter, profileRouter } from './routes/auth.js'
import { backupsRouter } from './routes/backups.js'
import { badgesRouter } from './routes/badges.js'
import { classesRouter } from './routes/classes.js'
import { journalRouter } from './routes/journal.js'
import { leaderboardRouter } from './routes/leaderboard.js'
import { lessonsRouter } from './routes/lessons.js'
import { publicRouter } from './routes/public.js'
import { quartersRouter } from './routes/quarters.js'
import { scheduleRouter } from './routes/schedule.js'
import { studentsRouter } from './routes/students.js'
import { subjectsRouter } from './routes/subjects.js'
import { teachersRouter } from './routes/teachers.js'

export const app = express()

// Gzip/deflate compression for all responses
app.use(compression())

// Security headers with helmet
app.use(
  helmet({
    crossOriginResourcePolicy: false, // allows images/photos to load in cross-origin environments
    crossOriginOpenerPolicy: false,
  })
)

// Requests arrive through two proxies: Vercel's /api rewrite, then Render's load balancer.
// Trusting both makes req.ip the user's address, so the rate limiters count each user apart.
app.set('trust proxy', 2)
// Mongo's internal _id/__v never leave the API; every model has its own string `id`.
app.set('json replacer', (key: string, value: unknown) => (key === '_id' || key === '__v' ? undefined : value))

// Auth is a Bearer token (no cookies), so CORS only decides which sites may call the API.
const allowedOrigins = (process.env.CLIENT_URL || '*')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)

app.use(
  cors({
    origin: (origin, callback) => {
      if (
        !origin ||
        allowedOrigins.includes('*') ||
        allowedOrigins.includes(origin) ||
        /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
      ) {
        callback(null, true)
        return
      }
      callback(null, false)
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    maxAge: 86400,
  })
)

// Response time and request monitoring middleware
app.use((req, res, next) => {
  const start = Date.now()
  res.on('finish', () => {
    const duration = Date.now() - start
    if (req.originalUrl !== '/api/health' && process.env.NODE_ENV !== 'test') {
      console.log(`[API] ${req.method} ${req.originalUrl} ${res.statusCode} - ${duration}ms`)
    }
  })
  next()
})

// Avatars arrive as ~30 KB base64 JPEGs (see the frontend's fileToAvatarDataURL)
app.use(express.json({ limit: '1mb' }))

// Rate limiting for login (brute force protection)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 60, // max 60 login attempts per 15 min per IP
  message: { detail: 'Juda ko‘p noto‘g‘ri urinishlar qilindi. Iltimos, bir ozdan so‘ng qayta urinib ko‘ring.' },
  standardHeaders: true,
  legacyHeaders: false,
})
app.use('/api/auth/login', loginLimiter)

// Health check & root status for Render / monitoring
app.get('/', (_req, res) => {
  const isDbReady = mongoose.connection.readyState === 1
  res.json({
    name: 'MetodikaIT Backend API',
    status: 'online',
    database: isDbReady ? 'connected' : 'connecting',
    version: '1.0.0',
    health: '/api/health',
  })
})

app.get('/api/health', (_req, res) => {
  const isDbReady = mongoose.connection.readyState === 1
  res.json({
    status: 'ok',
    database: isDbReady ? 'connected' : 'connecting',
    uptime: Math.floor(process.uptime()),
    time: new Date().toISOString(),
  })
})

// Guard against DB queries while connection is establishing
app.use((req, res, next) => {
  if (req.path === '/' || req.path === '/api/health') {
    return next()
  }
  if (req.path.startsWith('/api') && mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      detail: 'Ma’lumotlar bazasiga ulanish o‘rnatilmoqda. Iltimos, bir necha soniyadan so‘ng qayta urinib ko‘ring.',
      dbStatus: 'connecting',
    })
  }
  next()
})

// Mount routers
app.use('/api/auth', authRouter)
app.use('/api/profile', profileRouter)
app.use('/api/teachers', teachersRouter)
app.use('/api/classes', classesRouter)
app.use('/api/lessons', lessonsRouter)
app.use('/api/quarters', quartersRouter)
app.use('/api/students', studentsRouter)
app.use('/api/journal', journalRouter)
app.use('/api/leaderboard', leaderboardRouter)
app.use('/api/badges', badgesRouter)
app.use('/api/subjects', subjectsRouter)
app.use('/api/schedule', scheduleRouter)
app.use('/api/backups', backupsRouter)
app.use('/api/public', publicRouter)

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ detail: 'Bunday sahifa yoki API marshrut topilmadi' })
})

// Global error handler
app.use(errorHandler)
