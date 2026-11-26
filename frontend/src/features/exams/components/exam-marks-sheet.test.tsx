import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { Exam, ExamMarkInput, ExamSheet } from '../types'
import { ExamMarksSheet } from './exam-marks-sheet'

const member = (id: number, firstName: string) => ({
  member: {
    id,
    memberCode: `FE-0000${id}`,
    firstName,
    fatherName: 'Kebede',
    grandfatherName: null,
    christianName: null,
    hasPhoto: false,
    updatedAt: '2026-11-01T00:00:00Z',
  },
  groupId: null,
  marks: {},
  total: null,
  result: null,
})

const sheet = {
  exam: {
    id: 9,
    passMark: 60,
    totalWeight: 100,
    parts: [
      { id: 1, name: 'Movement', weight: 40, sortOrder: 0 },
      { id: 2, name: 'Melody', weight: 60, sortOrder: 1 },
    ],
  } as unknown as Exam,
  candidates: [member(1, 'Abebe'), member(2, 'Bereket'), member(3, 'Chaltu')],
  groups: [],
} as ExamSheet

type OnSave = (marks: ExamMarkInput[]) => Promise<void>

function renderSheet(
  data: ExamSheet = sheet,
  handlers: Partial<Parameters<typeof ExamMarksSheet>[0]> = {},
) {
  const client = new QueryClient()
  const props = {
    sheet: data,
    editable: true,
    onSave: vi.fn<OnSave>().mockResolvedValue(),
    onGroup: vi.fn(),
    onRemove: vi.fn(),
    onCreateGroup: vi.fn().mockResolvedValue(5),
    onChangeGroup: vi.fn().mockResolvedValue(undefined),
    onGroupMarks: vi.fn().mockResolvedValue(undefined),
    onDeleteGroup: vi.fn(),
    ...handlers,
  }
  render(
    <QueryClientProvider client={client}>
      <ExamMarksSheet {...props} />
    </QueryClientProvider>,
  )
  return props
}

/** The candidates' names in the order the sheet shows them. */
const shownNames = () =>
  screen.getAllByRole('checkbox', { name: /^Select (?!everyone)/ }).map((c) => c.getAttribute('aria-label'))

const grouped = {
  ...sheet,
  candidates: [
    { ...member(1, 'Abebe'), groupId: 5, marks: { 1: 35, 2: 50 }, total: 85, result: 'PASS' },
    { ...member(2, 'Bereket'), groupId: 5, marks: { 1: 35, 2: 55 }, total: 90, result: 'PASS' },
    member(3, 'Chaltu'),
  ],
  groups: [{ id: 5, number: 1, createdAt: '2026-11-18T08:00:00Z', createdBy: 'Exam Taker', memberIds: [1, 2] }],
} as ExamSheet

describe('ExamMarksSheet', () => {
  it('saves marks typed one by one', async () => {
    const user = userEvent.setup()
    const { onSave } = renderSheet()
    await user.type(screen.getByLabelText('Abebe Kebede — Movement'), '30')
    await user.click(screen.getByRole('button', { name: 'Save marks' }))
    expect(onSave).toHaveBeenCalledWith([{ partId: 1, memberId: 1, score: 30 }])
  })

  it('makes a group of the ticked first, then shows it', async () => {
    const user = userEvent.setup()
    const { onCreateGroup, onGroup } = renderSheet()
    expect(screen.getByText(/press «Create group»/)).toBeInTheDocument()

    await user.click(screen.getByLabelText('Select Abebe Kebede'))
    await user.click(screen.getByLabelText('Select Bereket Kebede'))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    // No marks are given from the selection: the group comes first.
    expect(screen.queryByRole('button', { name: /Give/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Create group (2)' }))
    expect(onCreateGroup).toHaveBeenCalledWith([1, 2])
    expect(onGroup).toHaveBeenCalledWith(5)
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument()
  })

  it('adds the ticked to a group already made', async () => {
    const user = userEvent.setup()
    const { onChangeGroup } = renderSheet(grouped)
    await user.click(screen.getByLabelText('Select Chaltu Kebede'))
    await user.selectOptions(screen.getByLabelText('Add to a group…'), '5')
    expect(onChangeGroup).toHaveBeenCalledWith(5, { add: [3] })
  })

  it("gives the group's marks to everyone in it, starting from the marks they share", async () => {
    const user = userEvent.setup()
    const { onGroupMarks } = renderSheet(grouped, { group: 5 })

    expect(screen.getByLabelText('Group 1 — Movement')).toHaveValue('35')
    expect(screen.getByLabelText('Group 1 — Melody')).toHaveValue('')

    await user.type(screen.getByLabelText('Group 1 — Melody'), '70')
    expect(screen.getByRole('button', { name: 'Give to the group (2)' })).toBeDisabled()
    await user.clear(screen.getByLabelText('Group 1 — Melody'))
    await user.type(screen.getByLabelText('Group 1 — Melody'), '52')
    await user.click(screen.getByRole('button', { name: 'Give to the group (2)' }))
    expect(onGroupMarks).toHaveBeenCalledWith(5, [
      { partId: 1, score: 35 },
      { partId: 2, score: 52 },
    ])
  })

  it('takes someone out of the group, not off the exam', async () => {
    const user = userEvent.setup()
    const { onChangeGroup, onRemove } = renderSheet(grouped, { group: 5 })
    expect(shownNames()).toEqual(['Select Abebe Kebede', 'Select Bereket Kebede'])
    expect(screen.queryByRole('button', { name: /from the exam/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Take Bereket Kebede out of group 1' }))
    expect(onChangeGroup).toHaveBeenCalledWith(5, { remove: [2] })
    expect(onRemove).not.toHaveBeenCalled()
  })

  it('adds members to the group being looked at', async () => {
    const user = userEvent.setup()
    const onChangeGroup = vi.fn().mockResolvedValue(undefined)
    // The page keeps which group is shown.
    function Page() {
      const [group, setGroup] = useState<number | null>(5)
      return (
        <ExamMarksSheet
          sheet={grouped}
          editable
          group={group}
          onGroup={setGroup}
          onSave={vi.fn()}
          onRemove={vi.fn()}
          onCreateGroup={vi.fn()}
          onChangeGroup={onChangeGroup}
          onGroupMarks={vi.fn()}
          onDeleteGroup={vi.fn()}
        />
      )
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Add members' }))
    expect(screen.getByText('Adding to group 1')).toBeInTheDocument()
    await user.click(screen.getByLabelText('Select Chaltu Kebede'))
    await user.click(screen.getByRole('button', { name: 'Add 1 to group 1' }))
    expect(onChangeGroup).toHaveBeenCalledWith(5, { add: [3] })
  })

  it('asks before deleting a group', async () => {
    const user = userEvent.setup()
    const { onDeleteGroup } = renderSheet(grouped, { group: 5 })
    await user.click(screen.getByRole('button', { name: 'Delete group' }))
    expect(onDeleteGroup).toHaveBeenCalledWith(grouped.groups[0])
  })

  it('shows the groups and opens one', async () => {
    const user = userEvent.setup()
    const { onGroup } = renderSheet(grouped)
    expect(screen.getAllByRole('button', { name: 'Group 1' })).toHaveLength(2)
    const filter = screen.getByRole('group', { name: 'Groups' })
    expect(filter).toHaveTextContent('AllGroup 12')
    await user.click(within(filter).getByRole('button', { name: /Group 1/ }))
    expect(onGroup).toHaveBeenCalledWith(5)
  })

  it('puts the ticked on top and keeps them shown while searching for the next one', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.click(screen.getByLabelText('Select Chaltu Kebede'))
    expect(shownNames()).toEqual(['Select Chaltu Kebede', 'Select Abebe Kebede', 'Select Bereket Kebede'])
    await user.type(screen.getByLabelText('Find a candidate'), 'Abe')
    expect(shownNames()).toEqual(['Select Chaltu Kebede', 'Select Abebe Kebede'])
  })
})
