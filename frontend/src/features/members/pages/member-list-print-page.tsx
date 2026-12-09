import { ArrowLeft, Download, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'
import { PrintButton, PrintHeader } from '@/components/common/print'
import { ErrorState } from '@/components/common/states'
import { Button } from '@/components/ui/button'
import { saveBlob } from '@/lib/download'
import { addisToday } from '@/features/attendance/time'
import { ExportColumnsPicker } from '../components/export-columns-picker'
import { type ExportColumn, loadColumns, saveColumns, toCsv, useExportColumns } from '../export-columns'
import { useMemberLabels } from '../labels'
import { useMemberListParams } from '../use-member-list-params'
import { usePrintMembers } from '../use-print-members'

/** More columns than fit across A4 portrait: print it landscape. */
const LANDSCAPE_AFTER = 7

/**
 * The member list on paper (or as a PDF) or as an Excel file (CSV): every
 * member matching the list's filters, not just the page on screen, sorted by
 * member ID, with the columns chosen (remembered on this device).
 */
export function MemberListPrintPage() {
  const { t } = useTranslation()
  const { search } = useLocation()
  const labels = useMemberLabels()
  const [columns, setColumns] = useState<ExportColumn[]>(loadColumns)
  const { heading, value } = useExportColumns()
  const choose = (next: ExportColumn[]) => {
    setColumns(next)
    saveColumns(next)
  }
  const wide = columns.length > LANDSCAPE_AFTER
  const { params, hasFilters } = useMemberListParams()
  const { data, isPending, isError, error, refetch } = usePrintMembers()

  if (isError) return <ErrorState error={error} onRetry={() => void refetch()} />
  const title = t('members.listPrint.title')
  const cell = 'border border-neutral-400 px-2 py-1 align-top'
  const download = () =>
    void saveBlob(
      toCsv([['#', ...columns.map((c) => heading[c])], ...(data ?? []).map((m, i) => [String(i + 1), ...columns.map((c) => value(m, c))])]),
      `${t('members.export.fileName')}-${addisToday()}.csv`,
    )

  return (
    <div className="min-h-svh bg-muted/40 print:bg-white">
      <div className="no-print sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-background/95 px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))] backdrop-blur sm:px-6">
        <Button asChild variant="ghost" size="sm">
          <Link to={`/members${search}`}>
            <ArrowLeft />
            {t('nav.members')}
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="font-semibold">{title}</h1>
          <p className="text-xs text-muted-foreground">
            {isPending ? t('members.listPrint.loading') : t('members.listPrint.count', { count: data.length })}
          </p>
        </div>
        <ExportColumnsPicker value={columns} onChange={choose} />
        <Button variant="outline" onClick={download} disabled={isPending || data.length === 0}>
          <Download />
          {t('members.export.download')}
        </Button>
        <PrintButton variant="default" name={title} disabled={isPending || data.length === 0} />
      </div>
      {/* Many columns: the sheet turns sideways on paper. */}
      {wide && <style>{'@page { size: A4 landscape; }'}</style>}

      {isPending ? (
        <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('members.listPrint.loading')}
        </p>
      ) : (
        // On screen: a white sheet to preview; on paper: just the sheet.
        <div className="overflow-x-auto p-3 sm:p-6 print:overflow-visible print:p-0">
          <div
            className={`print-report mx-auto min-w-[640px] bg-white p-[10mm] text-black shadow-sm print:min-w-0 print:max-w-none print:p-0 print:shadow-none ${wide ? 'max-w-[297mm]' : 'max-w-[210mm]'}`}
          >
            <PrintHeader
              screen
              title={title}
              details={[
                t('members.listPrint.count', { count: data.length }),
                params.search && t('members.listPrint.search', { q: params.search }),
                params.status && labels.status(params.status),
                params.gender && labels.gender(params.gender),
                hasFilters && !params.search && !params.status && !params.gender && t('members.listPrint.filtered'),
              ]}
            />
            <table className={`w-full border-collapse ${columns.length > 10 ? 'text-[8pt]' : 'text-[10pt]'}`}>
              <thead>
                <tr className="bg-neutral-100 text-left">
                  <th className={`${cell} w-8 text-center`}>#</th>
                  {columns.map((c) => (
                    <th key={c} className={cell}>
                      {heading[c]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.map((m, i) => (
                  <tr key={m.id}>
                    <td className={`${cell} tabular text-center`}>{i + 1}</td>
                    {columns.map((c) => (
                      <td
                        key={c}
                        className={`${cell} ${c === 'memberCode' ? 'font-mono whitespace-nowrap' : ''} ${c.toLowerCase().includes('phone') ? 'tabular whitespace-nowrap' : ''}`}
                      >
                        {value(m, c)}
                        {/* As before: the Christian name under the full name, unless it has its own column. */}
                        {c === 'fullName' && m.christianName && !columns.includes('christianName') && (
                          <span className="block text-[8pt] text-neutral-600">{m.christianName}</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
