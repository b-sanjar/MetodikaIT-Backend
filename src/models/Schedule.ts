import mongoose, { Schema } from 'mongoose'

/** One lesson of the weekly timetable: a class at a weekday and lesson number. */
export interface IScheduleSlot {
  id: string
  classId: string
  /** 1 Monday … 6 Saturday */
  weekday: number
  /** 1 is the first lesson of the day; its hours are in the bells */
  lesson: number
  subjectId: string | null
  teacherId: string | null
  room: string
}

const ScheduleSlotSchema = new Schema<IScheduleSlot>(
  {
    id: { type: String, required: true, unique: true },
    classId: { type: String, required: true },
    weekday: { type: Number, required: true, min: 1, max: 5 },
    lesson: { type: Number, required: true, min: 1, max: 12 },
    subjectId: { type: String, default: null },
    teacherId: { type: String, default: null },
    room: { type: String, default: '', trim: true, maxlength: 20 },
  },
  { timestamps: true }
)

ScheduleSlotSchema.index({ classId: 1, weekday: 1, lesson: 1 })
ScheduleSlotSchema.index({ teacherId: 1 })

export const ScheduleSlotModel = mongoose.model<IScheduleSlot>('ScheduleSlot', ScheduleSlotSchema)

export interface BellTime {
  start: string
  end: string
}

/** A single document: the hours of every lesson of the day. */
export interface IBells {
  id: string
  times: BellTime[]
}

const BellsSchema = new Schema<IBells>(
  {
    id: { type: String, required: true, unique: true },
    times: { type: [{ _id: false, start: String, end: String }], default: [] },
  },
  { timestamps: true }
)

export const BellsModel = mongoose.model<IBells>('Bells', BellsSchema)
