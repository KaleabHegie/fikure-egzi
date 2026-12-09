import { Columns3, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { COLUMN_GROUPS, DEFAULT_COLUMNS, EXPORT_COLUMNS, type ExportColumn, ordered, useExportColumns } from '../export-columns'

/**
 * Which member fields the printed list and the download have: ticked in
 * sections (person, contact, church, care, record), kept in list order.
 */
export function ExportColumnsPicker({
  value,
  onChange,
}: {
  value: ExportColumn[]
  onChange: (columns: ExportColumn[]) => void
}) {
  const { t } = useTranslation()
  const { heading } = useExportColumns()
  const chosen = new Set(value)
  const toggle = (c: ExportColumn) => {
    const next = new Set(chosen)
    if (next.has(c)) next.delete(c)
    else next.add(c)
    // At least one column, or there is nothing to print.
    if (next.size > 0) onChange(ordered(next))
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">
          <Columns3 />
          {t('members.export.columns', { count: value.length })}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[min(70svh,34rem)] w-[min(92vw,34rem)] overflow-y-auto p-0">
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-popover px-4 py-3">
          <p className="text-sm font-semibold">{t('members.export.chooseColumns')}</p>
          <div className="flex gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => onChange([...EXPORT_COLUMNS])}>
              {t('members.export.all')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onChange(DEFAULT_COLUMNS)}>
              <RotateCcw />
              {t('members.export.defaults')}
            </Button>
          </div>
        </div>
        <div className="space-y-4 p-4">
          {COLUMN_GROUPS.map((g) => (
            <fieldset key={g.key}>
              <legend className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t(`members.export.groups.${g.key}` as never)}
              </legend>
              <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {g.columns.map((c) => (
                  <label key={c} className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-accent">
                    <input
                      type="checkbox"
                      checked={chosen.has(c)}
                      onChange={() => toggle(c)}
                      disabled={chosen.has(c) && chosen.size === 1}
                      className="size-4 shrink-0 accent-primary"
                    />
                    {heading[c]}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
