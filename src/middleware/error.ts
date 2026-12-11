import { NextFunction, Request, Response } from 'express'
import mongoose from 'mongoose'

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

function classify(err: any): { status: number; detail: string } {
  if (err instanceof HttpError) return { status: err.status, detail: err.message }
  if (err instanceof mongoose.Error.ValidationError || err instanceof mongoose.Error.CastError) {
    return { status: 400, detail: 'Kiritilgan ma’lumotlar noto‘g‘ri' }
  }
  if (err?.code === 11000) return { status: 409, detail: 'Bunday yozuv allaqachon mavjud' }
  if (err?.type === 'entity.too.large') return { status: 413, detail: 'Yuborilgan ma’lumot hajmi juda katta' }
  if (err?.type === 'entity.parse.failed') return { status: 400, detail: 'So‘rov formati noto‘g‘ri' }
  return { status: 500, detail: 'Ichki server xatoligi yuz berdi' }
}

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction): void {
  const { status, detail } = classify(err)
  if (status >= 500) console.error('[Server Error]:', err)
  res.status(status).json({ detail })
}
