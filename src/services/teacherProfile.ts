import { ClassGroupModel } from '../models/ClassGroup.js'
import { SubjectModel } from '../models/Subject.js'
import type { Role, SessionUser } from '../types/index.js'

interface TeacherFields {
  id: string
  name: string
  login: string
  photo?: string | null
  subjectId?: string | null
  subjectIds?: string[] | null
  classIds?: string[] | null
}

/** A teacher's subjects; older records keep a single `subjectId`. */
export function subjectIdsOf(teacher: Pick<TeacherFields, 'subjectId' | 'subjectIds'>): string[] {
  if (teacher.subjectIds?.length) return teacher.subjectIds
  return teacher.subjectId ? [teacher.subjectId] : []
}

/** A teacher's subjects with names, and every class they teach: assigned ones plus those they lead or tutor. */
export async function loadTeacherProfile(teacher: TeacherFields) {
  const subjectIds = subjectIdsOf(teacher)
  const [subjects, ledClasses] = await Promise.all([
    SubjectModel.find({ id: { $in: subjectIds } }).select('id name').lean(),
    ClassGroupModel.find({ $or: [{ teacherId: teacher.id }, { tutorId: teacher.id }] }).select('id').lean(),
  ])
  const nameById = new Map(subjects.map((s) => [s.id, s.name]))
  const subjectNames = subjectIds.map((id) => nameById.get(id)).filter((n): n is string => Boolean(n))
  const classIds = [...new Set([...(teacher.classIds ?? []), ...ledClasses.map((c) => c.id)])]
  return {
    subjectId: subjectIds[0] || null,
    subjectIds,
    subjectName: subjectNames.join(', '),
    subjectNames,
    classIds,
  }
}

export async function teacherSession(teacher: TeacherFields): Promise<SessionUser> {
  const profile = await loadTeacherProfile(teacher)
  return {
    id: teacher.id,
    name: teacher.name,
    login: teacher.login,
    role: 'teacher',
    title: profile.subjectNames.length ? `${profile.subjectName} o‘qituvchisi` : 'Fan o‘qituvchisi',
    photo: teacher.photo || '',
    ...profile,
  }
}

export function userSession(user: { id: string; name: string; login: string; role: Role; title?: string | null; photo?: string | null }): SessionUser {
  return {
    id: user.id,
    name: user.name,
    login: user.login,
    role: user.role,
    title: user.title || (user.role === 'admin' ? 'Platforma administratori' : 'Kuzatuvchi'),
    photo: user.photo || '',
  }
}
