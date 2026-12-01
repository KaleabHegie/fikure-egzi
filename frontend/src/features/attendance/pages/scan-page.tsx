import { useQueryClient } from '@tanstack/react-query'
import { CalendarClock, Clock, Maximize2, Minimize2, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { EmptyState, ErrorState } from '@/components/common/states'
import { PageHeader } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { MemberAvatar } from '@/features/members/components/member-avatar'
import { memberFullName } from '@/features/members/utils'
import { getErrorMessage, toApiError } from '@/lib/api/errors'
import { cn } from '@/lib/utils'
import { attendanceApi, attendanceKeys, useRunningSessions } from '../api'
import { useAudienceLabel } from '../audience'
import { Scanner } from '../components/scanner'
import { AttendanceStatusBadge } from '../components/status-badge'
import { beep } from '../feedback'
import { sessionTimes } from '../time'
import type { MultiScanResult } from '../types'

interface Feed {
  key: number
  result?: MultiScanResult
  error?: string
}

/**
 * One scanner for every attendance running now: a scanned member is marked in
 * the session of their own class or group, so the scanner at the door never
 * has to pick a class first. Someone in none of them is only reported.
 */
export function ScanPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const audience = useAudienceLabel()
  const running = useRunningSessions()
  const [feed, setFeed] = useState<Feed[]>([])
  const [scanning, setScanning] = useState(false)
  // Like the session page: a phone or tablet at the door can give the scanner the whole screen.
  const [fullscreen, setFullscreen] = useState(false)
  const enterFullscreen = () => {
    setFullscreen(true)
    void document.documentElement.requestFullscreen?.().catch(() => undefined)
  }
  const exitFullscreen = () => {
    setFullscreen(false)
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
  }
  useEffect(() => {
    if (!fullscreen) return
    const onChange = () => {
      if (!document.fullscreenElement) setFullscreen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [fullscreen])

  const onCode = async (code: string) => {
    setScanning(true)
    try {
      const result = await attendanceApi.scanAny(code)
      const recorded = result.marks.some((m) => !m.alreadyRecorded && m.record.status !== 'ABSENT')
      beep(recorded)
      setFeed((f) => [{ key: Date.now(), result }, ...f].slice(0, 15))
      if (result.marks.length > 0) {
        // The sessions' figures (here and on their pages) move on.
        void qc.invalidateQueries({ queryKey: attendanceKeys.all })
      }
    } catch (e) {
      beep(false)
      const err = toApiError(e)
      const message = err.status === 404 ? t('attendance.scan.unknown', { code }) : getErrorMessage(e)
      setFeed((f) => [{ key: Date.now(), error: message }, ...f].slice(0, 15))
    } finally {
      setScanning(false)
    }
  }

  if (running.isError) return <ErrorState error={running.error} onRetry={() => void running.refetch()} />
  const sessions = running.data ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        back={{ to: '/attendance', label: t('attendance.title') }}
        title={t('attendance.scanAll.title')}
        description={t('attendance.scanAll.description')}
      />

      {sessions.length > 0 && (
        <section
          className={cn(
            fullscreen ? 'fixed inset-0 z-50 overflow-y-auto bg-background p-4 sm:p-8' : 'rounded-xl border bg-card p-4',
          )}
          aria-label={t('attendance.scan.title')}
          data-back-closes={fullscreen || undefined}
        >
          <div className={cn('grid gap-4', fullscreen ? 'mx-auto max-w-2xl' : 'lg:grid-cols-[minmax(0,26rem)_1fr]')}>
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className={cn('font-semibold', fullscreen && 'text-xl')}>{t('attendance.scan.title')}</h2>
                  <p className="text-sm text-muted-foreground">{t('attendance.scanAll.covers', { count: sessions.length })}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={fullscreen ? exitFullscreen : enterFullscreen}
                  aria-pressed={fullscreen}
                >
                  {fullscreen ? <Minimize2 /> : <Maximize2 />}
                  {fullscreen ? t('attendance.scan.exitFullscreen') : t('attendance.scan.fullscreen')}
                </Button>
              </div>
              <Scanner onCode={(c) => void onCode(c)} busy={scanning} />
            </div>

            <div>
              <h3 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('attendance.scan.recent')}</h3>
              {feed.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
                  {t('attendance.scanAll.nothingYet')}
                </p>
              ) : (
                <ul className="space-y-1.5" aria-live="polite">
                  {feed.map((f) =>
                    f.error ? (
                      <li key={f.key} className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                        {f.error}
                      </li>
                    ) : (
                      <li
                        key={f.key}
                        className={cn(
                          'flex items-start gap-3 rounded-md px-3 py-2',
                          f.result!.marks.length > 0 ? 'bg-muted/50' : 'border border-warning/40 bg-warning/10',
                        )}
                      >
                        <MemberAvatar member={f.result!.member} />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="truncate text-sm font-medium">
                            {memberFullName(f.result!.member)}{' '}
                            <span className="font-mono text-xs font-normal text-muted-foreground">{f.result!.member.memberCode}</span>
                          </p>
                          {f.result!.marks.length === 0 ? (
                            <p className="text-xs font-medium text-[oklch(0.45_0.1_70)] dark:text-warning">
                              {t('attendance.scanAll.inNone')}
                            </p>
                          ) : (
                            f.result!.marks.map((m) => (
                              <p key={m.session.id} className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="min-w-0 truncate text-muted-foreground">{m.session.title}</span>
                                <AttendanceStatusBadge status={m.record.status} />
                                {m.alreadyRecorded && <span className="text-muted-foreground">{t('attendance.scan.already')}</span>}
                              </p>
                            ))
                          )}
                        </div>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}
      <section aria-label={t('attendance.scanAll.running')} className="space-y-2">
        <h2 className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
          <CalendarClock className="size-4" aria-hidden />
          {t('attendance.scanAll.running')}
        </h2>
        {running.isPending ? (
          <Skeleton className="h-20 rounded-xl" />
        ) : sessions.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title={t('attendance.scanAll.noneTitle')}
            description={t('attendance.scanAll.noneBody')}
            className="rounded-xl border bg-card"
          />
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {sessions.map((s) => (
              <li key={s.id}>
                <Link
                  to={`/attendance/${s.id}`}
                  className="block rounded-xl border bg-card px-4 py-3 transition-colors hover:border-primary/40"
                >
                  <p className="truncate font-medium">{s.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="tabular flex items-center gap-1">
                      <Clock className="size-3 shrink-0" aria-hidden />
                      {sessionTimes(s.startsAt, s.endsAt)}
                    </span>
                    <span className="flex min-w-0 items-center gap-1">
                      <Users className="size-3 shrink-0" aria-hidden />
                      <span className="truncate">{audience(s)}</span>
                    </span>
                  </p>
                  <p className="tabular mt-1.5 text-sm">
                    {t('attendance.scanAll.came', { count: s.counts.present + s.counts.late, total: s.rosterSize })}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

    </div>
  )
}
