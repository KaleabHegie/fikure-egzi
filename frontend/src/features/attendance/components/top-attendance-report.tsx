import { useQuery } from '@tanstack/react-query'
import { Trophy } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PrintButton, PrintHeader } from '@/components/common/print'
import { EmptyState, ErrorState } from '@/components/common/states'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAuth } from '@/features/auth/use-auth'
import { useClassTypes } from '@/features/classes/api'
import { useGradeLabel, useLocalizedName } from '@/features/classes/use-localized'
import { MemberAvatar } from '@/features/members/components/member-avatar'
import { memberFullName } from '@/features/members/utils'
import { useServiceGroups, useServiceTerms } from '@/features/service-groups/api'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { attendanceApi, attendanceKeys, useSessions } from '../api'
import { PeriodFilter, type PeriodPreset, presetRange } from './period-filter'
import { useAudienceLabel } from '../audience'
import { formatDuration, sessionDate, sessionTimes } from '../time'
import { SESSION_KINDS, type SessionKind } from '../types'
import { MemberLink } from './member-link'

const ALL = '__all__'
// Gold, silver, bronze rank chips.
const RANKS = [
  'bg-gold/20 text-gilt-ink ring-gold/60',
  'bg-neutral-400/15 text-neutral-500 ring-neutral-400/50 dark:text-neutral-300',
  'bg-[#a26a42]/15 text-[#a26a42] ring-[#a26a42]/50 dark:text-[#c89272]',
]

/**
 * Top attendance: pick the sessions (events) to count, then see who came
 * most — ranked by sessions attended, then rate, then time attended.
 */
export function TopAttendanceReport() {
  const { t } = useTranslation()
  const audience = useAudienceLabel()
  const [preset, setPreset] = useState<PeriodPreset>('month')
  const [range, setRange] = useState(() => presetRange('month'))
  const [kind, setKind] = useState<SessionKind | undefined>()
  // Narrow by class (and level) or by service group, depending on the kind.
  const [classTypeId, setClassTypeId] = useState<number | undefined>()
  const [classGradeId, setClassGradeId] = useState<number | undefined>()
  const [serviceGroupId, setServiceGroupId] = useState<number | undefined>()
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const name = useLocalizedName()
  const gradeLabel = useGradeLabel()
  const { inDepartment } = useAuth()
  const { data: classTypes } = useClassTypes()
  const { data: terms } = useServiceTerms()
  const { data: groups } = useServiceGroups(terms?.find((x) => x.isCurrent)?.id)
  const ownTypes = (classTypes ?? []).filter((type) => inDepartment(type.departmentId))
  const typeDepartment = new Map((classTypes ?? []).map((type) => [type.id, type.departmentId]))
  const ownGroups = (groups ?? []).filter((g) =>
    inDepartment(g.classGrade ? typeDepartment.get(g.classGrade.classType.id) : null),
  )
  // With only one class (or one group) to choose from, it is chosen already.
  const onlyType = ownTypes.length === 1 ? ownTypes[0]!.id : undefined
  const onlyGroup = ownGroups.length === 1 ? ownGroups[0]!.id : undefined
  const typeFilter = classTypeId ?? onlyType
  const groupFilter = serviceGroupId ?? onlyGroup
  const grades = ownTypes.find((type) => type.id === typeFilter)?.grades ?? []
  // A different filter is a different list: start the selection again.
  const narrow = (apply: () => void) => {
    apply()
    setSelected(new Set())
  }
  const [shown, setShown] = useState<number[] | null>(null)

  const sessions = useSessions({
    page: 1,
    pageSize: 100,
    from: range.from || undefined,
    to: range.to || undefined,
    kind,
    classTypeId: kind === 'CLASS' && !classGradeId ? typeFilter : undefined,
    classGradeId: kind === 'CLASS' ? classGradeId : undefined,
    serviceGroupId: kind === 'SERVICE_GROUP' ? groupFilter : undefined,
  })
  const list = sessions.data?.data ?? []
  const allSelected = list.length > 0 && list.every((s) => selected.has(s.id))
  const report = useQuery({
    queryKey: [...attendanceKeys.all, 'top', shown],
    queryFn: () => attendanceApi.topAttendance(shown!),
    enabled: Boolean(shown?.length),
  })

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4 print:hidden">
        <header className="mb-3 flex items-start gap-2.5 border-b border-dashed pb-3">
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-accent text-brand" aria-hidden>
            <Trophy className="size-3.5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold">{t('attendance.top.chooseTitle')}</h2>
            <p className="text-xs text-muted-foreground">{t('attendance.top.chooseBody')}</p>
          </div>
        </header>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <PeriodFilter preset={preset} range={range} onPreset={setPreset} onRange={setRange} />
          <Select
            value={kind ?? ALL}
            onValueChange={(v) =>
              narrow(() => {
                setKind(v === ALL ? undefined : (v as SessionKind))
                setClassTypeId(undefined)
                setClassGradeId(undefined)
                setServiceGroupId(undefined)
              })
            }
          >
            <SelectTrigger className="w-44" aria-label={t('attendance.fields.kind')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t('attendance.filters.allKinds')}</SelectItem>
              {SESSION_KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {t(`attendance.kinds.${k}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {kind === 'CLASS' && (
            <Select
              value={typeFilter ? String(typeFilter) : ALL}
              onValueChange={(v) =>
                narrow(() => {
                  setClassTypeId(v === ALL ? undefined : Number(v))
                  setClassGradeId(undefined)
                })
              }
            >
              <SelectTrigger className="w-44" aria-label={t('attendance.fields.classType')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {onlyType === undefined && <SelectItem value={ALL}>{t('attendance.filters.allClasses')}</SelectItem>}
                {ownTypes.map((type) => (
                  <SelectItem key={type.id} value={String(type.id)}>
                    {name(type)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {kind === 'CLASS' && typeFilter && (
            <Select
              value={classGradeId ? String(classGradeId) : ALL}
              onValueChange={(v) => narrow(() => setClassGradeId(v === ALL ? undefined : Number(v)))}
            >
              <SelectTrigger className="w-40" aria-label={t('attendance.fields.classGrade')}>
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
          )}
          {kind === 'SERVICE_GROUP' && (
            <Select
              value={groupFilter ? String(groupFilter) : ALL}
              onValueChange={(v) => narrow(() => setServiceGroupId(v === ALL ? undefined : Number(v)))}
            >
              <SelectTrigger className="w-56" aria-label={t('attendance.fields.serviceGroup')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {onlyGroup === undefined && <SelectItem value={ALL}>{t('attendance.filters.allGroups')}</SelectItem>}
                {ownGroups.map((g) => (
                  <SelectItem key={g.id} value={String(g.id)}>
                    {name(g)}
                    {g.classGrade && ` · ${gradeLabel(g.classGrade)}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {sessions.isPending ? (
          <Skeleton className="h-40" />
        ) : list.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
            {t('attendance.top.noSessions')}
          </p>
        ) : (
          <div className="rounded-lg border">
            <label className="flex items-center gap-3 border-b px-3 py-2 text-sm font-medium">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={allSelected}
                onChange={() =>
                  setSelected((prev) => {
                    const next = new Set(prev)
                    for (const s of list) {
                      if (allSelected) next.delete(s.id)
                      else next.add(s.id)
                    }
                    return next
                  })
                }
              />
              {t('attendance.top.selectAll', { count: list.length })}
            </label>
            <ul className="max-h-72 divide-y overflow-y-auto">
              {list.map((s) => (
                <li key={s.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/40">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={selected.has(s.id)}
                      onChange={() => toggle(s.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{s.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {sessionDate(s.startsAt)} · {sessionTimes(s.startsAt, s.endsAt)} · {audience(s)}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-xs text-accent-foreground">
                      {t(`attendance.kinds.${s.kind}`)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          <span className="text-sm text-muted-foreground">{t('attendance.top.selected', { count: selected.size })}</span>
          <Button onClick={() => setShown([...selected])} disabled={selected.size === 0}>
            <Trophy />
            {t('attendance.top.show')}
          </Button>
        </div>
      </section>

      {shown &&
        (report.isError ? (
          <ErrorState error={report.error} onRetry={() => void report.refetch()} />
        ) : report.isPending ? (
          <Skeleton className="h-64 rounded-xl" />
        ) : report.data.members.length === 0 ? (
          <EmptyState icon={Trophy} title={t('attendance.top.empty')} className="rounded-xl border bg-card" />
        ) : (
          <section className="print-report rounded-xl border bg-card print:border-0">
            <PrintHeader
              title={t('attendance.top.title')}
              details={[
                range.from && range.to && t('print.period', { from: formatDate(range.from), to: formatDate(range.to) }),
                kind ? t(`attendance.kinds.${kind}`) : t('attendance.filters.allKinds'),
                t('attendance.top.summary', { sessions: report.data.totalSessions, attendees: report.data.attendees }),
              ]}
            />
            <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 print:hidden">
              <div className="flex items-start gap-2.5">
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-gold/20 text-gilt-ink" aria-hidden>
                  <Trophy className="size-3.5" />
                </span>
                <div>
                  <h2 className="text-sm font-semibold">{t('attendance.top.title')}</h2>
                  <p className="text-xs text-muted-foreground">
                    {t('attendance.top.summary', {
                      sessions: report.data.totalSessions,
                      attendees: report.data.attendees,
                    })}
                  </p>
                </div>
              </div>
              <PrintButton size="sm" name={t('attendance.top.title')} />
            </header>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-14 pl-4">#</TableHead>
                    <TableHead>{t('attendance.top.member')}</TableHead>
                    <TableHead className="text-right">{t('attendance.top.attended')}</TableHead>
                    <TableHead className="text-right">{t('attendance.report.points')}</TableHead>
                    <TableHead className="hidden text-right sm:table-cell print:table-cell">{t('attendance.statuses.LATE')}</TableHead>
                    <TableHead className="hidden text-right sm:table-cell print:table-cell">{t('attendance.statuses.ABSENT')}</TableHead>
                    <TableHead className="hidden text-right sm:table-cell print:table-cell">{t('attendance.statuses.EXCUSED')}</TableHead>
                    <TableHead className="hidden text-right sm:table-cell print:table-cell" title={t('attendance.top.noRecordHint')}>
                      {t('attendance.top.noRecord')}
                    </TableHead>
                    <TableHead className="text-right">{t('attendance.member.rate')}</TableHead>
                    <TableHead className="hidden pr-4 text-right md:table-cell print:table-cell">{t('attendance.member.timeAttended')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.data.members.map((r) => (
                    <TableRow key={r.member.id} className={cn(r.rank <= 3 && 'bg-accent/30')}>
                      <TableCell className="pl-4">
                        {r.rank <= 3 ? (
                          <span
                            className={cn(
                              'tabular grid size-7 place-items-center rounded-full font-record text-sm font-bold ring-1',
                              RANKS[r.rank - 1],
                            )}
                          >
                            {r.rank}
                          </span>
                        ) : (
                          <span className="tabular pl-2.5 text-muted-foreground">{r.rank}</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <MemberLink memberId={r.member.id} className="flex items-center gap-3">
                          <MemberAvatar member={r.member} className="print:hidden" />
                          <span>
                            <span className="block font-medium">{memberFullName(r.member)}</span>
                            <span className="block font-mono text-xs text-muted-foreground">{r.member.memberCode}</span>
                          </span>
                        </MemberLink>
                      </TableCell>
                      <TableCell className="tabular text-right font-semibold">
                        {r.attended} / {report.data.totalSessions}
                      </TableCell>
                      <TableCell className="tabular text-right font-semibold">{r.points}</TableCell>
                      <TableCell className="tabular hidden text-right sm:table-cell print:table-cell">{r.late}</TableCell>
                      <TableCell className="tabular hidden text-right sm:table-cell print:table-cell">{r.absent}</TableCell>
                      <TableCell className="tabular hidden text-right sm:table-cell print:table-cell">
                        <Dim n={r.excused} />
                      </TableCell>
                      <TableCell className="tabular hidden text-right sm:table-cell print:table-cell">
                        <Dim n={report.data.totalSessions - r.present - r.late - r.absent - r.excused} />
                      </TableCell>
                      <TableCell className="text-right">
                        {r.rate === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className="flex items-center justify-end gap-2">
                            <span className="h-1 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
                              <span className="block h-full rounded-full bg-chart-1" style={{ width: `${r.rate}%` }} />
                            </span>
                            <span className="tabular w-10 font-medium">{r.rate}%</span>
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="tabular hidden pr-4 text-right md:table-cell print:table-cell">
                        {formatDuration(r.minutesAttended, t)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">{t('attendance.report.pointsNote')}</p>
          </section>
        ))}
    </div>
  )
}

/** A count, faded when it is zero so the non-zero ones stand out. */
function Dim({ n }: { n: number }) {
  return <span className={cn(n === 0 && 'text-muted-foreground/60')}>{n}</span>
}
