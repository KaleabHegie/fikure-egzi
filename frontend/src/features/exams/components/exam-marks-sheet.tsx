import { CopyCheck, Loader2, Plus, RotateCcw, Save, Search, Trash2, UserMinus, UserPlus, Users, UserX, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MemberAvatar } from '@/features/members/components/member-avatar'
import { memberFullName } from '@/features/members/utils'
import { getErrorMessage } from '@/lib/api/errors'
import { formatDate } from '@/lib/format'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { matchesFilter, type ExamFilter } from '../exam-filter'
import type { ExamCandidateRow, ExamGroup, ExamGroupMarkInput, ExamMarkInput, ExamMember, ExamPart, ExamSheet } from '../types'
import { ExamResultBadge } from './exam-result-badge'

const cell = (partId: number, memberId: number) => `${partId}:${memberId}`
const SCORE = /^\d{0,3}(\.\d{0,2})?$/

/**
 * The exam's mark sheet: one row per candidate, one column per part, each part
 * marked out of its weight. Candidates examined together are first made into a
 * group (tick them, «Create group»); the group is then given its marks at once.
 * People can be put in or taken out of a group at any time and stay on the exam.
 * Anyone's mark can still be typed on its own and saved.
 */
export function ExamMarksSheet({
  sheet,
  editable,
  onSave,
  onRemove,
  filter = 'all',
  group = null,
  onGroup,
  onCreateGroup,
  onChangeGroup,
  onGroupMarks,
  onDeleteGroup,
}: {
  sheet: ExamSheet
  /** Narrows the rows, e.g. only candidates still missing marks (chosen from the figures). */
  filter?: ExamFilter
  /** Only the candidates of this group. */
  group?: number | null
  onGroup: (groupId: number | null) => void
  editable: boolean
  onSave: (marks: ExamMarkInput[]) => Promise<void>
  onRemove: (member: ExamMember) => void
  /** Makes a group of these candidates; resolves to its id. */
  onCreateGroup: (memberIds: number[]) => Promise<number>
  onChangeGroup: (groupId: number, change: { add?: number[]; remove?: number[] }) => Promise<void>
  onGroupMarks: (groupId: number, marks: ExamGroupMarkInput[]) => Promise<void>
  onDeleteGroup: (group: ExamGroup) => void
}) {
  const { t } = useTranslation()
  const { parts, passMark, totalWeight } = sheet.exam
  // Phones get one card per candidate instead of a table that scrolls sideways.
  const phone = useMediaQuery('(max-width: 639px)')
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  /** The group the ticked are being added to («Add members» on a group). */
  const [addingTo, setAddingTo] = useState<number | null>(null)
  const [grouping, setGrouping] = useState(false)

  const saved = useMemo(() => {
    const map: Record<string, number> = {}
    for (const c of sheet.candidates) for (const [p, v] of Object.entries(c.marks)) map[cell(Number(p), c.member.id)] = v
    return map
  }, [sheet])
  const weight = useMemo(() => new Map(parts.map((p) => [p.id, p.weight])), [parts])

  const valueOf = (p: number, m: number) => draft[cell(p, m)] ?? (saved[cell(p, m)] !== undefined ? String(saved[cell(p, m)]) : '')
  const invalid = (p: number, m: number) => {
    const v = draft[cell(p, m)]
    return v !== undefined && v !== '' && (Number.isNaN(Number(v)) || Number(v) > (weight.get(p) ?? 0))
  }
  const changes = Object.entries(draft).filter(([key, v]) => {
    const before = saved[key]
    return v === '' ? before !== undefined : Number(v) !== before
  })
  const hasInvalid = Object.keys(draft).some((key) => {
    const [p, m] = key.split(':').map(Number) as [number, number]
    return invalid(p, m)
  })
  const groupById = useMemo(() => new Map(sheet.groups.map((g) => [g.id, g])), [sheet.groups])
  const shownGroup = group === null ? undefined : groupById.get(group)
  const addingGroup = addingTo === null ? undefined : groupById.get(addingTo)
  const term = search.trim().toLocaleLowerCase()
  const matches = (c: ExamCandidateRow) => {
    if (!matchesFilter(c, parts, filter)) return false
    if (shownGroup && c.groupId !== shownGroup.id) return false
    if (!term) return true
    const m = c.member
    return [m.memberCode, m.firstName, m.fatherName, m.grandfatherName, m.christianName]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase()
      .includes(term)
  }
  // The ticked come first and stay shown while searching for the next one.
  const rows = [
    ...sheet.candidates.filter((c) => selected.has(c.member.id)),
    ...sheet.candidates.filter((c) => !selected.has(c.member.id) && matches(c)),
  ]

  const shownIds = rows.map((c) => c.member.id)
  const allShown = shownIds.length > 0 && shownIds.every((id) => selected.has(id))
  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggleShown = () =>
    setSelected((s) => {
      const next = new Set(s)
      for (const id of shownIds) {
        if (allShown) next.delete(id)
        else next.add(id)
      }
      return next
    })
  const clearSelection = () => {
    setSelected(new Set())
    setAddingTo(null)
  }

  /** Runs a group change, reporting a failure; resolves to whether it worked. */
  const run = async (work: () => Promise<void>) => {
    setGrouping(true)
    try {
      await work()
      return true
    } catch (error) {
      toast.error(getErrorMessage(error))
      return false
    } finally {
      setGrouping(false)
    }
  }
  const createGroup = () =>
    run(async () => {
      const count = selected.size
      const id = await onCreateGroup([...selected])
      clearSelection()
      setSearch('')
      onGroup(id)
      toast.success(t('exams.marks.groups.created', { count }))
    })
  const addTo = (g: ExamGroup) =>
    run(async () => {
      const count = selected.size
      await onChangeGroup(g.id, { add: [...selected] })
      clearSelection()
      setSearch('')
      onGroup(g.id)
      toast.success(t('exams.marks.groups.added', { count, number: g.number }))
    })
  const takeOut = (g: ExamGroup, member: ExamMember) =>
    run(async () => {
      await onChangeGroup(g.id, { remove: [member.id] })
      toast.success(t('exams.marks.groups.takenOut', { name: memberFullName(member), number: g.number }))
    })
  const giveGroupMarks = (g: ExamGroup, marks: ExamGroupMarkInput[]) =>
    run(async () => {
      await onGroupMarks(g.id, marks)
      // Typed but unsaved marks of the group's members give way to the group's.
      setDraft((d) => {
        const next = { ...d }
        for (const m of g.memberIds) for (const p of marks) delete next[cell(p.partId, m)]
        return next
      })
      toast.success(t('exams.marks.groups.marksGiven', { count: g.memberIds.length, number: g.number }))
    })

  const discard = () => setDraft({})
  const save = async () => {
    setPending(true)
    try {
      await onSave(
        changes.map(([key, v]) => {
          const [partId, memberId] = key.split(':').map(Number) as [number, number]
          return { partId, memberId, score: v === '' ? null : Number(v) }
        }),
      )
      discard()
      toast.success(t('exams.marks.saved', { count: changes.length }))
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setPending(false)
    }
  }

  const scoreInput = (c: ExamCandidateRow, p: (typeof parts)[number], className: string) => {
    const key = cell(p.id, c.member.id)
    const bad = invalid(p.id, c.member.id)
    return (
      <input
        value={valueOf(p.id, c.member.id)}
        onChange={(e) => {
          const v = e.target.value.trim()
          if (SCORE.test(v)) setDraft((d) => ({ ...d, [key]: v }))
        }}
        inputMode="decimal"
        aria-label={t('exams.marks.cellLabel', { name: memberFullName(c.member), part: p.name })}
        aria-invalid={bad || undefined}
        className={cn(
          'tabular rounded-md border bg-background px-2 text-right outline-none transition-colors',
          'focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40',
          key in draft && !bad && 'border-primary/50 bg-primary/5',
          bad && 'border-destructive bg-destructive/5',
          className,
        )}
      />
    )
  }

  /** "Group 2" on a candidate: shows everyone in that group. */
  const groupChip = (c: ExamCandidateRow) => {
    const g = c.groupId === null ? undefined : groupById.get(c.groupId)
    if (!g) return null
    return (
      <button
        type="button"
        onClick={() => onGroup(shownGroup?.id === g.id ? null : g.id)}
        title={t('exams.marks.groups.open', { number: g.number })}
        className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-brand/30 bg-brand/10 px-1.5 font-sans text-[11px] font-medium text-brand hover:bg-brand/20"
      >
        <Users className="size-3" aria-hidden />
        {t('exams.marks.groups.name', { number: g.number })}
      </button>
    )
  }

  // In a group's view the row's button takes them out of the group, not off the exam.
  const rowAction = (c: ExamCandidateRow) =>
    shownGroup ? (
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={grouping}
        onClick={() => void takeOut(shownGroup, c.member)}
        aria-label={t('exams.marks.groups.takeOutName', { name: memberFullName(c.member), number: shownGroup.number })}
        title={t('exams.marks.groups.takeOut')}
      >
        <UserX className="size-4" />
      </Button>
    ) : (
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => onRemove(c.member)}
        aria-label={t('exams.candidates.removeName', { name: memberFullName(c.member) })}
        title={t('exams.candidates.remove')}
      >
        <UserMinus className="size-4" />
      </Button>
    )

  const cards = (
    <ul className="divide-y">
      {editable && rows.length > 0 && (
        <li className="flex items-center gap-2.5 px-3 py-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={allShown}
            onChange={toggleShown}
            aria-label={t('exams.marks.group.selectAll')}
            className="size-5 accent-primary"
          />
          {t('exams.marks.group.selectAll')}
        </li>
      )}
      {rows.map((c) => (
        <li key={c.member.id} className={cn('space-y-3 px-3 py-3', selected.has(c.member.id) && 'bg-accent')}>
          <div className="flex items-center gap-2.5">
            {editable && (
              <input
                type="checkbox"
                checked={selected.has(c.member.id)}
                onChange={() => toggle(c.member.id)}
                aria-label={t('exams.marks.group.select', { name: memberFullName(c.member) })}
                className="size-5 shrink-0 accent-primary"
              />
            )}
            <MemberAvatar member={c.member} />
            <div className="min-w-0 flex-1">
              <p className="leading-snug font-medium">{memberFullName(c.member)}</p>
              <p className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
                {c.member.memberCode}
                {groupChip(c)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span className="tabular text-base font-semibold">
                {c.total ?? '—'}
                <span className="text-xs font-normal text-muted-foreground">/{totalWeight}</span>
              </span>
              <ExamResultBadge result={c.result} />
            </div>
            {editable && rowAction(c)}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {parts.map((p) => (
              <label key={p.id} className="flex items-center justify-between gap-2 rounded-lg border bg-background/60 px-2.5 py-1.5">
                <span className="min-w-0 text-xs">
                  <span className="block truncate">{p.name}</span>
                  <span className="tabular text-muted-foreground">/ {p.weight}</span>
                </span>
                {editable ? (
                  scoreInput(c, p, 'h-10 w-16 shrink-0 text-base')
                ) : (
                  <span className="tabular font-medium">{valueOf(p.id, c.member.id) || '—'}</span>
                )}
              </label>
            ))}
          </div>
        </li>
      ))}
      {rows.length === 0 && (
        <li className="px-4 py-8 text-center text-sm text-muted-foreground">
          {shownGroup && shownGroup.memberIds.length === 0 ? t('exams.marks.groups.empty') : t('exams.marks.noMatch')}
        </li>
      )}
    </ul>
  )

  return (
    <div className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:p-4">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('exams.marks.search')}
            aria-label={t('exams.marks.search')}
            className="pl-8"
          />
        </div>
        <span className="text-xs text-muted-foreground">{t('exams.marks.showing', { shown: rows.length, total: sheet.candidates.length })}</span>
      </div>

      {(sheet.groups.length > 0 || editable) && (
        <div className="border-b px-3 py-2 sm:px-4">
          {sheet.groups.length > 0 ? (
            <div role="group" aria-label={t('exams.marks.groups.show')} className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 py-0.5">
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                <Users className="size-3.5" aria-hidden />
                {t('exams.marks.groups.show')}
              </span>
              {[null, ...sheet.groups].map((g) => {
                const on = (shownGroup?.id ?? null) === (g?.id ?? null)
                return (
                  <button
                    key={g?.id ?? 'all'}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onGroup(g && !on ? g.id : null)}
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors',
                      on ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:border-primary/40',
                    )}
                  >
                    {g ? t('exams.marks.groups.name', { number: g.number }) : t('exams.marks.groups.all')}
                    {g && <span className={cn('tabular', on ? 'opacity-80' : 'text-muted-foreground')}>{g.memberIds.length}</span>}
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Users className="size-3.5 shrink-0" aria-hidden />
              {t('exams.marks.groups.howTo')}
            </p>
          )}
        </div>
      )}

      {shownGroup && (
        <GroupPanel
          key={shownGroup.id}
          group={shownGroup}
          parts={parts}
          candidates={sheet.candidates}
          editable={editable}
          busy={grouping}
          onAddMembers={() => {
            setAddingTo(shownGroup.id)
            onGroup(null)
          }}
          onDelete={() => onDeleteGroup(shownGroup)}
          onGive={(marks) => giveGroupMarks(shownGroup, marks)}
        />
      )}

      {editable && (selected.size > 0 || addingGroup) && (
        <div className="space-y-2 border-b bg-primary/5 px-3 py-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">
              {addingGroup
                ? t('exams.marks.groups.addingTo', { number: addingGroup.number })
                : t('exams.marks.group.selected', { count: selected.size })}
            </p>
            <Button variant="ghost" size="sm" onClick={clearSelection}>
              <X />
              {addingGroup ? t('common.cancel') : t('exams.marks.group.clear')}
            </Button>
          </div>
          {addingGroup ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="flex-1 text-xs text-muted-foreground">{t('exams.marks.groups.addingHint')}</p>
              <Button size="sm" onClick={() => void addTo(addingGroup)} disabled={grouping || selected.size === 0}>
                {grouping ? <Loader2 className="animate-spin" /> : <UserPlus />}
                {t('exams.marks.groups.addCount', { count: selected.size, number: addingGroup.number })}
              </Button>
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">{t('exams.marks.group.hint')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => void createGroup()} disabled={grouping}>
                  {grouping ? <Loader2 className="animate-spin" /> : <Plus />}
                  {t('exams.marks.groups.create', { count: selected.size })}
                </Button>
                {sheet.groups.length > 0 && (
                  <select
                    value=""
                    disabled={grouping}
                    onChange={(e) => {
                      const g = groupById.get(Number(e.target.value))
                      if (g) void addTo(g)
                    }}
                    aria-label={t('exams.marks.groups.addToGroup')}
                    className="h-8 rounded-md border bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <option value="" disabled>
                      {t('exams.marks.groups.addToGroup')}
                    </option>
                    {sheet.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {t('exams.marks.groups.name', { number: g.number })} ({g.memberIds.length})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {phone ? cards : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="sticky left-0 z-10 bg-card py-2.5 pr-3 pl-4 font-medium">
                <div className="flex items-center gap-2.5">
                  {editable && (
                    <input
                      type="checkbox"
                      checked={allShown}
                      onChange={toggleShown}
                      disabled={rows.length === 0}
                      aria-label={t('exams.marks.group.selectAll')}
                      title={t('exams.marks.group.selectAll')}
                      className="size-4 accent-primary"
                    />
                  )}
                  {t('exams.marks.candidate')}
                </div>
              </th>
              {parts.map((p) => (
                <th key={p.id} className="px-2 py-2.5 text-center font-medium">
                  <span className="block text-foreground">{p.name}</span>
                  <span className="tabular">/ {p.weight}</span>
                </th>
              ))}
              <th className="px-3 py-2.5 text-right font-medium">
                <span className="block text-foreground">{t('exams.marks.total')}</span>
                <span className="tabular">/ {totalWeight}</span>
              </th>
              <th className="py-2.5 pr-2 pl-2 text-left font-medium">{t('exams.marks.result')}</th>
              {editable && <th className="w-10 pr-3" aria-label={shownGroup ? t('exams.marks.groups.takeOut') : t('exams.candidates.remove')} />}
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.member.id} className={cn('border-b last:border-0', selected.has(c.member.id) && 'bg-accent')}>
                <td className={cn('sticky left-0 z-10 py-2 pr-3 pl-4', selected.has(c.member.id) ? 'bg-accent' : 'bg-card')}>
                  <div className="flex items-center gap-2.5">
                    {editable && (
                      <input
                        type="checkbox"
                        checked={selected.has(c.member.id)}
                        onChange={() => toggle(c.member.id)}
                        aria-label={t('exams.marks.group.select', { name: memberFullName(c.member) })}
                        className="size-4 shrink-0 accent-primary"
                      />
                    )}
                    <MemberAvatar member={c.member} />
                    <div className="min-w-0">
                      <p className="max-w-32 truncate font-medium sm:max-w-56">{memberFullName(c.member)}</p>
                      <p className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                        {c.member.memberCode}
                        {groupChip(c)}
                      </p>
                    </div>
                  </div>
                </td>
                {parts.map((p) => (
                  <td key={p.id} className="px-2 py-2 text-center">
                    {editable ? (
                      scoreInput(c, p, 'h-8 w-16')
                    ) : (
                      <span className="tabular">{valueOf(p.id, c.member.id) || '—'}</span>
                    )}
                  </td>
                ))}
                <td className="tabular px-3 py-2 text-right font-semibold">{c.total ?? '—'}</td>
                <td className="py-2 pr-2 pl-2">
                  <ExamResultBadge result={c.result} />
                </td>
                {editable && <td className="py-2 pr-3">{rowAction(c)}</td>}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={parts.length + 4} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {shownGroup && shownGroup.memberIds.length === 0 ? t('exams.marks.groups.empty') : t('exams.marks.noMatch')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      )}
      {editable && (
        <div className="sticky bottom-[var(--tabs-h,0px)] z-20 flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t bg-card/95 px-4 py-3 backdrop-blur">
          <p className="text-sm text-muted-foreground">
            {hasInvalid
              ? t('exams.marks.fixInvalid')
              : changes.length > 0
                ? t('exams.marks.unsaved', { count: changes.length })
                : t('exams.marks.passMark', { mark: passMark })}
          </p>
          <div className="flex gap-2">
            {Object.keys(draft).length > 0 && (
              <Button variant="ghost" size="sm" onClick={discard} disabled={pending}>
                <RotateCcw />
                {t('exams.marks.discard')}
              </Button>
            )}
            <Button size="sm" onClick={() => void save()} disabled={pending || hasInvalid || changes.length === 0}>
              {pending ? <Loader2 className="animate-spin" /> : <Save />}
              {t('exams.marks.save')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The group being looked at: who made it, and (to those who may change the
 * exam) its marks, given to everyone in it at once, adding members and deleting it.
 */
function GroupPanel({
  group,
  parts,
  candidates,
  editable,
  busy,
  onAddMembers,
  onDelete,
  onGive,
}: {
  group: ExamGroup
  parts: ExamPart[]
  candidates: ExamCandidateRow[]
  editable: boolean
  busy: boolean
  onAddMembers: () => void
  onDelete: () => void
  onGive: (marks: ExamGroupMarkInput[]) => Promise<boolean>
}) {
  const { t } = useTranslation()
  // Starts from the marks everyone in the group already shares.
  const [marks, setMarks] = useState<Record<number, string>>(() => {
    const inGroup = candidates.filter((c) => c.groupId === group.id)
    const out: Record<number, string> = {}
    for (const p of parts) {
      const values = new Set(inGroup.map((c) => c.marks[p.id]))
      const [only] = values
      if (values.size === 1 && only !== undefined) out[p.id] = String(only)
    }
    return out
  })
  const bad = (p: ExamPart) => {
    const v = marks[p.id]
    return v !== undefined && v !== '' && Number(v) > p.weight
  }
  const filled = parts.filter((p) => (marks[p.id] ?? '') !== '')
  const empty = group.memberIds.length === 0
  const canGive = editable && !empty && filled.length > 0 && !parts.some(bad)

  return (
    <div className="space-y-3 border-b bg-brand/5 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <Users className="size-4 text-brand" aria-hidden />
            {t('exams.marks.groups.name', { number: group.number })}
          </p>
          <p className="text-xs text-muted-foreground">
            <GroupLine group={group} />
          </p>
        </div>
        {editable && (
          <div className="flex gap-1.5">
            <Button variant="outline" size="sm" onClick={onAddMembers} disabled={busy}>
              <UserPlus />
              {t('exams.marks.groups.addMembers')}
            </Button>
            <Button variant="ghost" size="sm" onClick={onDelete} disabled={busy} aria-label={t('exams.marks.groups.delete')}>
              <Trash2 />
              <span className="max-sm:sr-only">{t('exams.marks.groups.delete')}</span>
            </Button>
          </div>
        )}
      </div>
      {editable && !empty && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t('exams.marks.groups.marksHint', { count: group.memberIds.length })}</p>
          <div className="flex flex-wrap items-end gap-3">
            {parts.map((p) => (
              <label key={p.id} className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>
                  <span className="text-foreground">{p.name}</span> <span className="tabular">/ {p.weight}</span>
                </span>
                <input
                  value={marks[p.id] ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.trim()
                    if (SCORE.test(v)) setMarks((m) => ({ ...m, [p.id]: v }))
                  }}
                  inputMode="decimal"
                  aria-label={t('exams.marks.groups.markLabel', { number: group.number, part: p.name })}
                  aria-invalid={bad(p) || undefined}
                  className={cn(
                    'tabular h-10 w-20 rounded-md border bg-background px-2 text-right text-base text-foreground outline-none sm:h-8 sm:text-sm',
                    'focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40',
                    bad(p) && 'border-destructive bg-destructive/5',
                  )}
                />
              </label>
            ))}
            <Button
              size="sm"
              onClick={() => void onGive(filled.map((p) => ({ partId: p.id, score: Number(marks[p.id]) })))}
              disabled={!canGive || busy}
            >
              {busy ? <Loader2 className="animate-spin" /> : <CopyCheck />}
              {t('exams.marks.groups.give', { count: group.memberIds.length })}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** "5 members · Made 9 Hidar 2019 by Abebe" */
function GroupLine({ group }: { group: ExamGroup }) {
  const { t } = useTranslation()
  const date = formatDate(group.createdAt)
  return (
    <>
      {t('exams.marks.groups.members', { count: group.memberIds.length })} ·{' '}
      {group.createdBy
        ? t('exams.marks.groups.madeBy', { date, name: group.createdBy })
        : t('exams.marks.groups.made', { date })}
    </>
  )
}
