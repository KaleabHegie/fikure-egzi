import { ArrowLeft, Loader2, Printer } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ErrorState } from '@/components/common/states'
import { Button } from '@/components/ui/button'
import { printPage } from '@/lib/print'
import { PrintFilters } from '../components/print-filters'
import { QrTile } from '../components/qr-tile'
import { usePrintMembers } from '../use-print-members'

/** QR codes per A4 page: 4 across, 5 down. */
const PER_PAGE = 20

/**
 * Printable A4 sheets of member QR codes (name + ID under each): one member
 * (?id=42) or every member matching the member-list filters, 4 × 5 per page.
 */
export function MemberCardsPage() {
  const { t } = useTranslation()
  const { singleId, data, isPending, isError, error, refetch } = usePrintMembers()

  if (isError) return <ErrorState error={error} onRetry={() => void refetch()} />

  return (
    <div className="min-h-svh bg-muted/40 print:bg-white">
      <div className="no-print sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-background/95 px-6 py-3 backdrop-blur">
        <Button asChild variant="ghost" size="sm">
          <Link to={singleId ? `/members/${singleId}` : '/members'}>
            <ArrowLeft />
            {t('nav.members')}
          </Link>
        </Button>
        <div className="flex-1">
          <h1 className="font-semibold">{t('members.qr.cardsTitle')}</h1>
          <p className="text-xs text-muted-foreground">
            {isPending ? t('members.qr.loadingCards') : t('members.qr.cardsCount', { count: data.length })}
          </p>
        </div>
        {!singleId && <PrintFilters />}
        <Button onClick={() => void printPage()} disabled={isPending || data.length === 0}>
          {isPending ? <Loader2 className="animate-spin" /> : <Printer />}
          {t('members.qr.print')}
        </Button>
      </div>

      {data && (
        <div className="flex flex-col items-center gap-6 py-6 print:block print:py-0">
          {Array.from({ length: Math.ceil(data.length / PER_PAGE) }, (_, page) => (
            // One A4 page: 190 × 277 mm inside the 10 mm print margins.
            <section
              key={page}
              className="qr-page grid h-[277mm] w-[190mm] grid-cols-4 grid-rows-5 bg-white shadow-sm print:shadow-none"
            >
              {data.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map((m) => (
                <QrTile key={m.id} member={m} />
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
