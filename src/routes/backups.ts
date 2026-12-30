import express, { NextFunction, Request, Response, Router } from 'express'
import { requireAuth, requireRoles } from '../middleware/auth.js'
import { HttpError } from '../middleware/error.js'
import { backupFile, compareBackup, createBackup, importBackup, listBackups, restoreBackup } from '../services/backup.js'
import { seedDatabaseIfNeeded } from '../services/seedService.js'

export const backupsRouter = Router()

backupsRouter.use(requireAuth, requireRoles('admin'))

// GET /api/backups
backupsRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await listBackups())
  } catch (err) {
    next(err)
  }
})

// POST /api/backups — a copy of this moment
backupsRouter.post('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(201).json({ id: await createBackup('manual') })
  } catch (err) {
    next(err)
  }
})

// POST /api/backups/import — a downloaded file, sent as it is
backupsRouter.post(
  '/import',
  express.raw({ type: 'application/gzip', limit: '20mb' }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Fayl yuborilmadi')
      res.status(201).json({ id: await importBackup(req.body) })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/backups/:id/file
backupsRouter.get('/:id/file', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, data } = await backupFile(String(req.params.id))
    res.set({
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    })
    res.send(data)
  } catch (err) {
    next(err)
  }
})

// GET /api/backups/:id/compare
backupsRouter.get('/:id/compare', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await compareBackup(String(req.params.id)))
  } catch (err) {
    next(err)
  }
})

// POST /api/backups/:id/restore
backupsRouter.post('/:id/restore', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await restoreBackup(String(req.params.id))
    // A copy from an older version goes through the same upgrades as the database does on start.
    await seedDatabaseIfNeeded()
    res.json(result)
  } catch (err) {
    next(err)
  }
})
