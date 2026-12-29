import { useQuery } from '@tanstack/react-query'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Printer, Trophy } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PrintHeader } from '@/components/common/print'
import { EmptyState, ErrorState } from '@/components/common/states'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { MemberAvatar } from '@/features/members/components/member-avatar'
import { memberFullName } from '@/features/members/utils'
import { formatDate } from '@/lib/format'
import { printPage } from '@/lib/print'
import { cn } from '@/lib/utils'
import { attendanceApi, attendanceKeys, useSessions } from '../api'
import { PeriodFilter, type PeriodPreset, presetRange } from './period-filter'
import { useAudienceLabel } from '../audience'
import { formatDuration, sessionDate, sessionTimes } from '../time'
import type { AttendanceTally, SessionKind } from '../types'
import { MemberLink } from './member-link'
import { ReportScopeFilter } from './report-scope-filter'
import { type ReportScope, scopeParams, scopeReady, useMezmurClass } from '../use-mezmur-class'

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
  // Classes are the Mezmur class for now (pick a level); or a service group, or other gatherings.
  const { typeId } = useMezmurClass()
  const [scope, setScope] = useState<ReportScope>({ kinds: ['CLASS'] })
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [shown, setShown] = useState<number[] | null>(null)
  // Highest points first, or lowest first (for follow-up); ranks stay the same either way.
  const [order, setOrder] = useState<'desc' | 'asc'>('desc')
  // The columns on paper, chosen when Print is pressed; the screen keeps its usual columns.
  const [cols, setCols] = useColumns()
  const vis = (c: Column) => colClass(c, cols)
  // The member cell holds the name and the member ID: on paper when either is ticked.
  const memberVis = cols.has('name') || cols.has('code') ? '' : 'print:hidden!'

  // One list per chosen kind, merged newest first.
  const base = { page: 1, pageSize: 100, from: range.from || undefined, to: range.to || undefined }
  const on = (k: SessionKind) => scope.kinds.includes(k)
  const byKind = [
    { kind: 'CLASS', q: useSessions({ ...base, ...scopeParams(scope, 'CLASS', typeId) }, on('CLASS') && scopeReady(scope, 'CLASS', typeId)) },
    { kind: 'SERVICE_GROUP', q: useSessions({ ...base, ...scopeParams(scope, 'SERVICE_GROUP', typeId) }, on('SERVICE_GROUP')) },
    { kind: 'OTHER', q: useSessions({ ...base, ...scopeParams(scope, 'OTHER', typeId) }, on('OTHER')) },
  ] as const
  const chosen = byKind.filter((p) => on(p.kind))
  const sessionsPending = chosen.some((p) => p.q.isPending)
  const list = chosen.flatMap((p) => p.q.data?.data ?? []).sort((a, b) => b.startsAt.localeCompare(a.startsAt))
  const allSelected = list.length > 0 && list.every((s) => selected.has(s.id))
  const report = useQuery({
    queryKey: [...attendanceKeys.all, 'top', shown],
    queryFn: () => attendanceApi.topAttendance(shown!),
    enabled: Boolean(shown?.length),
  })

  // More than one kind among the chosen sessions: each member gets a row per kind and a total.
  const split = (report.data?.kinds.length ?? 0) > 1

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
          <ReportScopeFilter
            value={scope}
            onChange={(next) => {
              setScope(next)
              setSelected(new Set())
            }}
          />
        </div>

        {sessionsPending ? (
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
                scope.kinds.map((k) => t(`attendance.kinds.${k}`)).join(' + '),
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
              <div className="flex items-center gap-2">
                <div role="radiogroup" aria-label={t('attendance.top.order')} className="flex rounded-md border p-0.5">
                  {(
                    [
                      ['desc', ArrowDownWideNarrow, t('attendance.top.highFirst')],
                      ['asc', ArrowUpNarrowWide, t('attendance.top.lowFirst')],
                    ] as const
                  ).map(([value, Icon, label]) => (
                    <Button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={order === value}
                      size="sm"
                      variant={order === value ? 'secondary' : 'ghost'}
                      className="h-7 px-2.5"
                      onClick={() => setOrder(value)}
                    >
                      <Icon />
                      {label}
                    </Button>
                  ))}
                </div>
                <PrintWithColumns cols={cols} onChange={setCols} name={t('attendance.top.title')} />
              </div>
            </header>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className={cn('w-14 pl-4', vis('rank'))}>#</TableHead>
                    <TableHead className={memberVis}>{t('attendance.top.member')}</TableHead>
                    <TableHead className={vis('christianName')}>{t('attendance.top.cols.christianName')}</TableHead>
                    <TableHead className={vis('phone')}>{t('attendance.top.cols.phone')}</TableHead>
                    {split && <TableHead>{t('attendance.fields.kind')}</TableHead>}
                    <TableHead className={cn('text-right', vis('attended'))}>{t('attendance.top.attended')}</TableHead>
                    <TableHead className={cn('text-right', vis('points'))}>{t('attendance.report.points')}</TableHead>
                    <TableHead className={cn('text-right', vis('late'))}>{t('attendance.statuses.LATE')}</TableHead>
                    <TableHead className={cn('text-right', vis('absent'))}>{t('attendance.statuses.ABSENT')}</TableHead>
                    <TableHead className={cn('text-right', vis('excused'))}>{t('attendance.statuses.EXCUSED')}</TableHead>
                    <TableHead className={cn('text-right', vis('noRecord'))} title={t('attendance.top.noRecordHint')}>
                      {t('attendance.top.noRecord')}
                    </TableHead>
                    <TableHead className={cn('text-right', vis('rate'))}>{t('attendance.member.rate')}</TableHead>
                    <TableHead className={cn('text-right', vis('time'))}>{t('attendance.member.timeAttended')}</TableHead>
                    <TableHead className={cn('w-36', vis('signature'))}>{t('attendance.top.cols.signature')}</TableHead>
                    <TableHead className="w-0 p-0 pr-4" aria-hidden />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(order === 'desc' ? report.data.members : [...report.data.members].reverse()).map((r) => {
                    // One row per kind, then the total; a single kind is one row.
                    const lines = split
                      ? [
                          ...r.byKind.map((k) => ({ key: k.kind, label: t(`attendance.kinds.${k.kind}`), tally: k, sessions: k.sessions, rate: RATED.has(k.kind), total: false })),
                          { key: 'total', label: t('attendance.top.total'), tally: r, sessions: report.data.totalSessions, rate: false, total: true },
                        ]
                      : [{ key: 'total', label: '', tally: r, sessions: report.data.totalSessions, rate: RATED.has(report.data.kinds[0]?.kind ?? 'OTHER'), total: true }]
                    return lines.map((line, i) => (
                      <TableRow
                        key={`${r.member.id}:${line.key}`}
                        className={cn(r.rank <= 3 && 'bg-accent/30', i < lines.length - 1 && 'border-b-0', line.total && split && 'font-semibold')}
                      >
                        {i === 0 && (
                          <>
                            <TableCell rowSpan={lines.length} className={cn('pl-4 align-top', vis('rank'))}>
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
                            <TableCell rowSpan={lines.length} className={cn('align-top', memberVis)}>
                              <MemberLink memberId={r.member.id} className="flex items-center gap-3">
                                <MemberAvatar member={r.member} className="print:hidden" />
                                <span>
                                  <span className={cn('block font-medium', !cols.has('name') && 'print:hidden!')}>{memberFullName(r.member)}</span>
                                  <span className={cn('block font-mono text-xs text-muted-foreground', !cols.has('code') && 'print:hidden!')}>{r.member.memberCode}</span>
                                </span>
                              </MemberLink>
                            </TableCell>
                            <TableCell rowSpan={lines.length} className={cn('align-top', vis('christianName'))}>
                              {r.member.christianName || <span className="text-muted-foreground">—</span>}
                            </TableCell>
                            <TableCell rowSpan={lines.length} className={cn('tabular align-top whitespace-nowrap', vis('phone'))}>
                              {r.member.phone || <span className="text-muted-foreground">—</span>}
                            </TableCell>
                          </>
                        )}
                        {split && (
                          <TableCell className={cn('py-1.5 text-sm', line.total ? 'border-t border-dashed' : 'text-muted-foreground')}>
                            {line.label}
                          </TableCell>
                        )}
                        <TallyCells tally={line.tally} sessions={line.sessions} showRate={line.rate} compact={split} divided={split && line.total} cols={cols} />
                        {i === 0 && <TableCell rowSpan={lines.length} className={cn('border-b align-top', vis('signature'))} />}
                        {i === 0 && <TableCell rowSpan={lines.length} className="w-0 p-0 pr-4" aria-hidden />}
                      </TableRow>
                    ))
                  })}
                </TableBody>
              </Table>
            </div>
            <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
              {t('attendance.report.pointsNote')} {t('attendance.top.rateNote')}
            </p>
          </section>
        ))}
    </div>
  )
}

/** The kinds a rate is shown for: classes and service groups, not other gatherings or the total. */
const RATED = new Set<SessionKind>(['CLASS', 'SERVICE_GROUP'])

/** One line of a member's figures over `sessions` sessions. */
function TallyCells({
  tally: r,
  sessions,
  showRate,
  compact,
  divided,
  cols,
}: {
  tally: AttendanceTally
  sessions: number
  showRate: boolean
  compact: boolean
  divided: boolean
  cols: Set<Column>
}) {
  const { t } = useTranslation()
  const cell = cn(compact && 'py-1.5', divided && 'border-t border-dashed')
  const vis = (c: Column) => colClass(c, cols)
  return (
    <>
      <TableCell className={cn(cell, 'tabular text-right font-semibold', vis('attended'))}>
        {r.attended} / {sessions}
      </TableCell>
      <TableCell className={cn(cell, 'tabular text-right font-semibold', vis('points'))}>{r.points}</TableCell>
      <TableCell className={cn(cell, 'tabular text-right', vis('late'))}>{r.late}</TableCell>
      <TableCell className={cn(cell, 'tabular text-right', vis('absent'))}>{r.absent}</TableCell>
      <TableCell className={cn(cell, 'tabular text-right', vis('excused'))}>
        <Dim n={r.excused} />
      </TableCell>
      <TableCell className={cn(cell, 'tabular text-right', vis('noRecord'))}>
        <Dim n={sessions - r.present - r.late - r.absent - r.excused} />
      </TableCell>
      <TableCell className={cn(cell, 'text-right', vis('rate'))}>
        {!showRate ? null : r.rate === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className="flex items-center justify-end gap-2">
            <span className="h-1 w-12 overflow-hidden rounded-full bg-muted print:hidden" aria-hidden>
              <span className="block h-full rounded-full bg-chart-1" style={{ width: `${r.rate}%` }} />
            </span>
            <span className="tabular w-10 font-medium">{r.rate}%</span>
          </span>
        )}
      </TableCell>
      <TableCell className={cn(cell, 'tabular text-right', vis('time'))}>{formatDuration(r.minutesAttended, t)}</TableCell>
    </>
  )
}

/** A count, faded when it is zero so the non-zero ones stand out. */
function Dim({ n }: { n: number }) {
  return <span className={cn(n === 0 && 'text-muted-foreground/60')}>{n}</span>
}

/** The columns that can go on paper, in table order. The type (when split) always prints. */
const COLUMNS = ['rank', 'name', 'code', 'christianName', 'phone', 'attended', 'points', 'late', 'absent', 'excused', 'noRecord', 'rate', 'time', 'signature'] as const
type Column = (typeof COLUMNS)[number]
const DEFAULT_COLUMNS: Column[] = ['rank', 'name', 'code', 'attended', 'points', 'late', 'absent', 'excused', 'noRecord', 'rate', 'time']
// v2: rank and name became choices; older saved choices did not list them.
const COLUMNS_KEY = 'fe.attendance.top.columns.v2'

/** The columns chosen for printing, kept on this device between visits. */
function useColumns() {
  const [cols, setCols] = useState<Set<Column>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null') as unknown
      if (Array.isArray(saved)) return new Set(saved.filter((c): c is Column => (COLUMNS as readonly string[]).includes(c)))
    } catch {
      // A bad saved value falls back to the default.
    }
    return new Set(DEFAULT_COLUMNS)
  })
  const save = (next: Set<Column>) => {
    setCols(next)
    try {
      localStorage.setItem(COLUMNS_KEY, JSON.stringify([...next]))
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
  }
  return [cols, save] as const
}

/**
 * How a column shows: on screen as it always has (some only on wider screens,
 * the extra ones never), and on paper only when it was ticked for printing.
 */
const SCREEN: Record<Column, string> = {
  rank: '',
  name: '',
  code: '',
  christianName: 'hidden',
  phone: 'hidden',
  attended: '',
  points: '',
  late: 'hidden sm:table-cell',
  absent: 'hidden sm:table-cell',
  excused: 'hidden sm:table-cell',
  noRecord: 'hidden sm:table-cell',
  rate: '',
  time: 'hidden md:table-cell',
  signature: 'hidden',
}
function colClass(c: Column, printed: Set<Column>) {
  return cn(SCREEN[c], printed.has(c) ? 'print:table-cell' : 'print:hidden!')
}

/** Print: first tick the columns to put on paper, then print. */
function PrintWithColumns({ cols, onChange, name }: { cols: Set<Column>; onChange: (next: Set<Column>) => void; name: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const label = (c: Column) =>
    ({
      rank: t('attendance.top.cols.rank'),
      name: t('attendance.top.cols.name'),
      code: t('attendance.top.cols.code'),
      christianName: t('attendance.top.cols.christianName'),
      phone: t('attendance.top.cols.phone'),
      attended: t('attendance.top.attended'),
      points: t('attendance.report.points'),
      late: t('attendance.statuses.LATE'),
      absent: t('attendance.statuses.ABSENT'),
      excused: t('attendance.statuses.EXCUSED'),
      noRecord: t('attendance.top.noRecord'),
      rate: t('attendance.member.rate'),
      time: t('attendance.member.timeAttended'),
      signature: t('attendance.top.cols.signature'),
    })[c]
  const toggle = (c: Column) => {
    const next = new Set(cols)
    if (next.has(c)) next.delete(c)
    else next.add(c)
    onChange(next)
  }
  const print = () => {
    setOpen(false)
    // Let the window close before the page is printed, so it is not on the paper.
    window.setTimeout(() => void printPage(name), 300)
  }
  return (
    <>
      <Button size="sm" variant="outline" className="print:hidden" onClick={() => setOpen(true)}>
        <Printer />
        {t('print.print')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('attendance.top.columns')}</DialogTitle>
            <DialogDescription>{t('attendance.top.columnsHint')}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {COLUMNS.map((c) => (
              <label key={c} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
                <input type="checkbox" className="size-4 accent-primary" checked={cols.has(c)} onChange={() => toggle(c)} />
                {label(c)}
              </label>
            ))}
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="ghost" onClick={() => onChange(new Set(DEFAULT_COLUMNS))}>
              {t('attendance.top.columnsReset')}
            </Button>
            <Button onClick={print}>
              <Printer />
              {t('print.print')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
