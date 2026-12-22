import { useTranslation } from 'react-i18next'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useMezmurClass } from '@/features/attendance/use-mezmur-class'
import { useGradeLabel } from '@/features/classes/use-localized'
import { useMemberListParams } from '../use-member-list-params'

const ALL = 'all'
const MEZMUR = 'mezmur'

/**
 * Who a print sheet covers, chosen on the sheet itself: a Mezmur level (or
 * every level, or everyone) and whether only self-registered members.
 * They are the member-list filters, so the list and the sheet agree.
 */
export function PrintFilters() {
  const { t } = useTranslation()
  const gradeLabel = useGradeLabel()
  const { typeId, grades } = useMezmurClass()
  const { params, update } = useMemberListParams()
  const level = params.classGradeId
    ? String(params.classGradeId)
    : params.classTypeId && params.classTypeId === typeId
      ? MEZMUR
      : ALL

  const setLevel = (v: string) =>
    update(
      v === ALL
        ? { classGradeId: undefined, classTypeId: undefined }
        : v === MEZMUR
          ? { classGradeId: undefined, classTypeId: typeId }
          : { classGradeId: Number(v), classTypeId: undefined },
    )

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={level} onValueChange={setLevel}>
        <SelectTrigger className="w-48" aria-label={t('members.print.level')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{t('members.print.everyone')}</SelectItem>
          {typeId !== undefined && <SelectItem value={MEZMUR}>{t('members.print.allMezmur')}</SelectItem>}
          {grades.map((g) => (
            <SelectItem key={g.id} value={String(g.id)}>
              {gradeLabel(g)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={params.selfRegistered ? 'true' : ALL}
        onValueChange={(v) => update({ selfRegistered: v === 'true' ? 'true' : undefined })}
      >
        <SelectTrigger className="w-52" aria-label={t('members.filters.source')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{t('members.filters.allSources')}</SelectItem>
          <SelectItem value="true">{t('members.filters.selfRegistered')}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}
