import mongoose, { Schema } from 'mongoose'

export const BACKUP_KINDS = ['auto', 'manual', 'safety', 'file'] as const
/** `safety`: taken by the server right before a restore or the deletion of a class. */
export type BackupKind = (typeof BACKUP_KINDS)[number]

export interface IBackup {
  id: string
  kind: BackupKind
  /** The school's calendar day (Tashkent) */
  day: string
  /** Why it was taken, for `safety` */
  reason: string
  counts: Record<string, number>
  size: number
  /** Gzipped EJSON, see services/backup.ts */
  data: Buffer
  createdAt: Date
}

const BackupSchema = new Schema<IBackup>(
  {
    id: { type: String, required: true, unique: true },
    kind: { type: String, enum: BACKUP_KINDS, required: true },
    day: { type: String, required: true },
    reason: { type: String, default: '' },
    counts: { type: Schema.Types.Mixed, default: {} },
    size: { type: Number, required: true },
    data: { type: Buffer, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false }
)

BackupSchema.index({ createdAt: -1 })

export const BackupModel = mongoose.model<IBackup>('Backup', BackupSchema)
