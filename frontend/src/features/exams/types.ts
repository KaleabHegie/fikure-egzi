/** Mirrors the API's exams (a department's own exams, not tied to a course). */

export type ExamResult = 'PASS' | 'FAIL'

/** One scored part, e.g. እንቅስቃሴ 40 / ዜማ 60. Marks are given out of its weight. */
export interface ExamPart {
  id: number
  name: string
  weight: number
  sortOrder: number
}

/** The class that holds an exam, and optionally the one level of it. */
export interface ExamClass {
  id: number
  nameAm: string
  nameEn: string
}
export interface ExamLevel extends ExamClass {
  shortLabel: string | null
}

export interface Exam {
  id: number
  classTypeId: number
  /** null = the whole class. */
  classGradeId: number | null
  classType: ExamClass & { departmentId: number }
  classGrade: ExamLevel | null
  /** The department that runs the class, and so manages the exam. */
  departmentId: number
  nameAm: string
  nameEn: string | null
  description: string | null
  heldOn: string | null
  passMark: number
  department: { id: number; nameAm: string; nameEn: string }
  parts: ExamPart[]
  /** Sum of the weights; results are given once it is exactly 100. */
  totalWeight: number
  candidateCount: number
  /** Candidates with every part marked. */
  markedCount: number
  passedCount: number
  /** The actor may change it: the department's exam takers until editableUntil; heads, the ፅህፈት ቤት and office admins any time. */
  canManage: boolean
  /** The last day ('YYYY-MM-DD') exam takers may change it: 5 days after the exam (or its creation). */
  editableUntil: string
  createdById: number | null
  createdAt: string
  updatedAt: string
}

export interface ExamInput {
  classTypeId: number
  classGradeId: number | null
  nameAm: string
  nameEn: string | null
  description: string | null
  heldOn: string | null
  passMark: number
}

export interface ExamPartInput {
  id?: number
  name: string
  weight: number
}

export interface ExamMember {
  id: number
  memberCode: string
  firstName: string
  fatherName: string
  grandfatherName: string | null
  christianName: string | null
  hasPhoto: boolean
  updatedAt: string
}

export interface ExamCandidateRow {
  member: ExamMember
  /** The group they were examined with, if any. */
  groupId: number | null
  /** partId → mark */
  marks: Record<number, number>
  total: number | null
  result: ExamResult | null
}

/** Candidates examined together: made first, then given the same marks at once. */
export interface ExamGroup {
  id: number
  /** 1, 2, 3… in the order the groups were made. */
  number: number
  createdAt: string
  /** Who made the group (a user's name). */
  createdBy: string | null
  memberIds: number[]
}

export interface ExamSheet {
  exam: Exam
  candidates: ExamCandidateRow[]
  groups: ExamGroup[]
}

export interface ExamMarkInput {
  partId: number
  memberId: number
  score: number | null
}

export interface ExamGroupMarkInput {
  partId: number
  score: number | null
}

export interface CandidateSearchResult extends ExamMember {
  isCandidate: boolean
}

/** GET /exams/member/:id — a member's exams with their marks. */
export interface MemberExam {
  id: number
  nameAm: string
  nameEn: string | null
  heldOn: string | null
  passMark: number
  classType: ExamClass
  classGrade: ExamLevel | null
  department: { id: number; nameAm: string; nameEn: string }
  parts: (ExamPart & { score: number | null })[]
  total: number | null
  result: ExamResult | null
}

export interface ExamListParams {
  search?: string
  classTypeId?: number
}
