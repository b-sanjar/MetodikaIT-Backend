import mongoose, { Document, Schema } from 'mongoose'
import type { Attendance } from '../types/index.js'

export interface IJournalEntry extends Document {
  id: string
  studentId: string
  classId: string
  date: string
  columnId?: string
  lessonId?: string
  grade: number | null
  attendance: Attendance
  needsWork?: boolean
  note?: string
}

const JournalEntrySchema = new Schema<IJournalEntry>(
  {
    id: { type: String, required: true, unique: true },
    studentId: { type: String, required: true, index: true },
    classId: { type: String, required: true, index: true },
    date: { type: String, required: true },
    columnId: { type: String, index: true },
    lessonId: { type: String },
    grade: { type: Number, default: null },
    attendance: { type: String, enum: ['keldi', 'kelmadi', 'kechikdi', 'sababli', 'sababsiz'], required: true, default: 'keldi' },
    needsWork: { type: Boolean, default: false },
    note: { type: String, default: '' },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as any)._id
        delete (ret as any).__v
        return ret
      },
    },
  }
)

JournalEntrySchema.index({ classId: 1, studentId: 1, columnId: 1 }, { unique: true, sparse: true })
JournalEntrySchema.index({ classId: 1, studentId: 1, date: 1 })
JournalEntrySchema.index({ classId: 1, date: 1 })
JournalEntrySchema.index({ studentId: 1, date: 1 })

export const JournalEntryModel = mongoose.model<IJournalEntry>('JournalEntry', JournalEntrySchema)
