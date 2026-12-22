import { useClassTypes } from '@/features/classes/api'
import type { SessionKind } from './types'

/** The Mezmur class and its active levels (Ge'ez, Ezel, Araray): the reports' classes for now. */
export function useMezmurClass() {
  const { data } = useClassTypes()
  const type = data?.find((t) => t.code === 'MEZMUR')
  return { typeId: type?.id, grades: (type?.grades ?? []).filter((g) => g.isActive) }
}

/**
 * What a report counts: a Mezmur level (or all of them) first, then one or
 * more kinds of session — its class sessions, the sessions of service groups
 * drawn from it (one group or all), and other gatherings, which belong to no level.
 */
export interface ReportScope {
  classGradeId?: number
  kinds: SessionKind[]
  serviceGroupId?: number
}

/** Classes wait for the Mezmur class to load, so they never briefly mean every class. */
export const scopeReady = (scope: ReportScope, kind: SessionKind, mezmurTypeId: number | undefined) =>
  kind !== 'CLASS' || Boolean(scope.classGradeId) || mezmurTypeId !== undefined

/** The session filters one kind of the scope stands for. */
export function scopeParams(scope: ReportScope, kind: SessionKind, mezmurTypeId: number | undefined) {
  if (kind === 'CLASS') {
    return {
      kind,
      classTypeId: scope.classGradeId ? undefined : mezmurTypeId,
      classGradeId: scope.classGradeId,
    }
  }
  if (kind === 'SERVICE_GROUP') {
    return scope.serviceGroupId
      ? { kind, serviceGroupId: scope.serviceGroupId }
      : { kind, serviceGroupGradeId: scope.classGradeId }
  }
  return { kind }
}
