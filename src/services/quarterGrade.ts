/** An oraliq nazorat grade counts this many times in the quarter average. */
export const CONTROL_WEIGHT = 2

export interface GradedCell {
  grade: number | null | undefined
  lessonType?: string | null
}

export interface QuarterGradeResult {
  grade: number
  average: number
  count: number
}

/**
 * Weighted average of the quarter's grades, rounded half up (4.5 → 5).
 * Keep in sync with the frontend's utils/quarterGrade.ts.
 */
export function computeQuarterGrade(cells: GradedCell[]): QuarterGradeResult | null {
  let sum = 0
  let weight = 0
  let count = 0
  for (const c of cells) {
    if (!c.grade) continue
    const w = c.lessonType === 'control' ? CONTROL_WEIGHT : 1
    sum += c.grade * w
    weight += w
    count++
  }
  if (!count) return null
  const average = Math.round((sum / weight) * 100) / 100
  return { grade: Math.min(5, Math.max(2, Math.floor(average + 0.5))), average, count }
}
