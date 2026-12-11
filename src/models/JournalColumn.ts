import mongoose, { Document, Schema } from 'mongoose'

export interface IJournalColumn extends Document {
  id: string
  classId: string
  date: string
  lessonId: string
  quarter?: number
  lessonType?: string
  subjectId?: string | null
}

const JournalColumnSchema = new Schema<IJournalColumn>(
  {
    id: { type: String, required: true, unique: true },
    classId: { type: String, required: true, index: true },
    date: { type: String, required: true },
    lessonId: { type: String, required: true },
    quarter: { type: Number, min: 1, max: 4, default: 1 },
    lessonType: { type: String, enum: ['standard', 'control', 'practical'], default: 'standard' },
    subjectId: { type: String, default: null },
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

JournalColumnSchema.index({ classId: 1, date: 1 })
JournalColumnSchema.index({ classId: 1, date: 1, lessonId: 1 })
JournalColumnSchema.index({ lessonId: 1 })

export const JournalColumnModel = mongoose.model<IJournalColumn>('JournalColumn', JournalColumnSchema)
