import mongoose, { Document, Schema } from 'mongoose'

/** A teacher's own quarter grade, replacing the one computed from the journal. */
export interface IQuarterGrade extends Document {
  id: string
  studentId: string
  subjectId: string
  quarter: number
  grade: number
  teacherId: string
}

const QuarterGradeSchema = new Schema<IQuarterGrade>(
  {
    id: { type: String, required: true, unique: true },
    studentId: { type: String, required: true },
    subjectId: { type: String, default: '' },
    quarter: { type: Number, required: true, min: 1, max: 4 },
    grade: { type: Number, required: true, enum: [2, 3, 4, 5] },
    teacherId: { type: String, required: true },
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

QuarterGradeSchema.index({ studentId: 1, quarter: 1, subjectId: 1 }, { unique: true })

export const QuarterGradeModel = mongoose.model<IQuarterGrade>('QuarterGrade', QuarterGradeSchema)
