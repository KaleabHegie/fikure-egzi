import { Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuth } from '@/features/auth/use-auth'
import { useClassTypes } from '@/features/classes/api'
import { useGradeLabel, useLocalizedName } from '@/features/classes/use-localized'
import { useServiceGroups, useServiceTerms } from '@/features/service-groups/api'
import { cn } from '@/lib/utils'
import { SESSION_KINDS, type SessionKind } from '../types'
import { type ReportScope, useMezmurClass } from '../use-mezmur-class'

const ALL = '__all__'

/**
 * The Mezmur level first, then the kinds of session — any of its class (ክፍል),
 * its service groups (ምድብ, with a group to pick) and other gatherings (ሌላ,
 * which belong to no level). At least one kind stays on.
 */
export function ReportScopeFilter({
  value,
  onChange,
  kinds = SESSION_KINDS,
}: {
  value: ReportScope
  onChange: (scope: ReportScope) => void
  kinds?: readonly SessionKind[]
}) {
  const { t } = useTranslation()
  const name = useLocalizedName()
  const gradeLabel = useGradeLabel()
  const { inDepartment } = useAuth()
  const { grades } = useMezmurClass()
  const { data: classTypes } = useClassTypes()
  const { data: terms } = useServiceTerms()
  const { data: allGroups } = useServiceGroups(terms?.find((x) => x.isCurrent)?.id)
  const typeDepartment = new Map((classTypes ?? []).map((type) => [type.id, type.departmentId]))
  const levelGroups = (allGroups ?? []).filter(
    (g) =>
      inDepartment(g.classGrade ? typeDepartment.get(g.classGrade.classType.id) : null) &&
      (!value.classGradeId || g.classGradeId === value.classGradeId),
  )
  const other = value.kinds.length > 0 && value.kinds.every((k) => k === 'OTHER')
  const groups = value.kinds.includes('SERVICE_GROUP')
  const toggleKind = (k: SessionKind) => {
    const on = value.kinds.includes(k)
    if (on && value.kinds.length === 1) return
    const next = on ? value.kinds.filter((x) => x !== k) : kinds.filter((x) => x === k || value.kinds.includes(x))
    onChange({
      ...value,
      kinds: next,
      serviceGroupId: next.includes('SERVICE_GROUP') ? value.serviceGroupId : undefined,
    })
  }

  return (
    <>
      <Select
        value={!other && value.classGradeId ? String(value.classGradeId) : ALL}
        onValueChange={(v) => onChange({ kinds: value.kinds, classGradeId: v === ALL ? undefined : Number(v) })}
        disabled={other}
      >
        <SelectTrigger className="w-44" aria-label={t('attendance.fields.classGrade')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{t('attendance.filters.allLevels')}</SelectItem>
          {grades.map((g) => (
            <SelectItem key={g.id} value={String(g.id)}>
              {gradeLabel(g)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div role="group" aria-label={t('attendance.fields.kind')} className="flex items-center gap-1 rounded-lg border bg-background p-1">
        {kinds.map((k) => {
          const on = value.kinds.includes(k)
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              onClick={() => toggleKind(k)}
              className={cn(
                'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                on ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {on && <Check className="size-3.5" aria-hidden />}
              {t(`attendance.kinds.${k}`)}
            </button>
          )
        })}
      </div>
      {groups && (
        <Select
          value={value.serviceGroupId ? String(value.serviceGroupId) : ALL}
          onValueChange={(v) =>
            onChange({ ...value, serviceGroupId: v === ALL ? undefined : Number(v) })
          }
        >
          <SelectTrigger className="w-56" aria-label={t('attendance.fields.serviceGroup')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('attendance.filters.allGroups')}</SelectItem>
            {levelGroups.map((g) => (
              <SelectItem key={g.id} value={String(g.id)}>
                {name(g)}
                {!value.classGradeId && g.classGrade && ` · ${gradeLabel(g.classGrade)}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </>
  )
}
