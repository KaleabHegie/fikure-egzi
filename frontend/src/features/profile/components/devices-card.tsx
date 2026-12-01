import { Loader2, LogOut, Monitor, Smartphone } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { ErrorState } from '@/components/common/states'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { getErrorMessage } from '@/lib/api/errors'
import { formatDateTime } from '@/lib/format'
import { profileApi, type SignedInDevice, useDeviceMutation, useDevices } from '../api'
import { describeDevice } from '../device'

/**
 * Where this account is signed in (like Telegram's active sessions): this
 * device first, then the others, each of which can be signed out — or all at once.
 */
export function DevicesCard() {
  const { t } = useTranslation()
  const devices = useDevices()
  const [confirm, setConfirm] = useState<SignedInDevice | 'others' | null>(null)
  const signOutOne = useDeviceMutation(profileApi.signOutDevice)
  const signOutOthers = useDeviceMutation(profileApi.signOutOtherDevices)

  const name = (d: SignedInDevice) => {
    const info = describeDevice(d.userAgent)
    if (info.app === 'androidApp') return t('profile.devices.androidApp')
    if (info.browser && info.system) return t('profile.devices.browserOn', { browser: info.browser, system: info.system })
    return info.browser ?? info.system ?? t('profile.devices.unknown')
  }

  if (devices.isError) return <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />
  if (devices.isPending) return <Skeleton className="h-32 rounded-lg" />
  const others = devices.data.filter((d) => !d.current)

  return (
    <div className="space-y-4">
      <ul className="divide-y rounded-lg border">
        {devices.data.map((d) => {
          const Icon = describeDevice(d.userAgent).kind === 'phone' ? Smartphone : Monitor
          return (
            <li key={d.id} className="flex items-center gap-3 px-3 py-3 sm:px-4">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
                <Icon className="size-4 text-muted-foreground" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
                  {name(d)}
                  {d.current && (
                    <span className="rounded-full bg-success/12 px-2 text-[11px] font-medium text-success">
                      {t('profile.devices.thisDevice')}
                    </span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {d.current
                    ? t('profile.devices.signedInAt', { date: formatDateTime(d.startedAt) })
                    : t('profile.devices.lastActive', { date: formatDateTime(d.lastActiveAt) })}
                  {d.ipAddress && <span className="font-mono"> · {d.ipAddress}</span>}
                </p>
              </div>
              {!d.current && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirm(d)}
                  aria-label={t('profile.devices.signOutName', { name: name(d) })}
                >
                  <LogOut />
                  <span className="max-sm:sr-only">{t('profile.devices.signOut')}</span>
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {others.length > 0 ? (
        <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setConfirm('others')}>
          {signOutOthers.isPending ? <Loader2 className="animate-spin" /> : <LogOut />}
          {t('profile.devices.signOutOthers', { count: others.length })}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">{t('profile.devices.onlyThis')}</p>
      )}

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={confirm === 'others' ? t('profile.devices.othersTitle', { count: others.length }) : t('profile.devices.oneTitle')}
        description={
          confirm === 'others'
            ? t('profile.devices.othersBody')
            : confirm
              ? t('profile.devices.oneBody', { name: name(confirm) })
              : ''
        }
        confirmLabel={t('profile.devices.signOut')}
        destructive
        pending={signOutOne.isPending || signOutOthers.isPending}
        onConfirm={() => {
          if (confirm === 'others') {
            signOutOthers.mutate(undefined, {
              onSuccess: () => {
                setConfirm(null)
                toast.success(t('profile.devices.othersDone'))
              },
              onError: (e) => toast.error(getErrorMessage(e)),
            })
          } else if (confirm) {
            signOutOne.mutate(confirm.id, {
              onSuccess: () => {
                setConfirm(null)
                toast.success(t('profile.devices.oneDone'))
              },
              onError: (e) => toast.error(getErrorMessage(e)),
            })
          }
        }}
      />
    </div>
  )
}
