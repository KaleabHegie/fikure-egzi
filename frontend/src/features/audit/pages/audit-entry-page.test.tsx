import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { AuditDetail } from '../types'
import { AuditEntryPage } from './audit-entry-page'

let entry: AuditDetail
const memberEntry: AuditDetail = {
  id: '42',
  userId: 1,
  user: { id: 1, fullName: 'Office Admin', email: 'admin@example.com' },
  action: 'UPDATE',
  entity: 'Member',
  entityId: '7',
  target: { am: 'Abebe Kebede', en: 'Abebe Kebede', code: 'FE-00007' },
  changes: {
    fields: ['phone', 'departmentIds', 'agreementIds'],
    diff: {
      phone: { from: '0911000000', to: '0922000000' },
      departmentIds: { from: [2], to: [4] },
      agreementIds: { to: [3] },
    },
  },
  refs: { departmentIds: { 2: { am: 'ልማት', en: 'Development' }, 4: { am: 'መዝሙር', en: 'Mezmur' } } },
  ipAddress: '10.0.0.1',
  createdAt: '2026-11-20T07:30:00.000Z',
}

entry = memberEntry

/** A closing that marked three members: each row with its status before and after. */
const closing: AuditDetail = {
  ...memberEntry,
  id: '43',
  entity: 'AttendanceSession',
  entityId: '21',
  target: null,
  changes: {
    diff: { status: { from: 'OPEN', to: 'CLOSED' } },
    rows: [
      { row: 'FE-00004 · Kalkidan Assefa', change: 'added', diff: { status: { from: null, to: 'ABSENT' } } },
      { row: 'FE-00032 · Natnael Shiferaw', diff: { status: { from: 'PRESENT', to: 'LATE' } } },
      { row: 'FE-00037 · Samuel Mulugeta', change: 'removed', diff: { status: { from: 'EXCUSED', to: null } } },
    ],
  },
  refs: {},
}

vi.mock('../api', () => ({
  useAuditEntry: () => ({ isPending: false, isError: false, data: entry, refetch: vi.fn() }),
}))

const show = () =>
  render(
    <MemoryRouter initialEntries={['/audit/42']}>
      <Routes>
        <Route path="/audit/:id" element={<AuditEntryPage />} />
      </Routes>
    </MemoryRouter>,
  )

describe('AuditEntryPage', () => {
  beforeEach(() => {
    entry = memberEntry
  })

  it('lists every record an action changed, each with its values before and after', () => {
    entry = closing
    show()
    expect(screen.getByText('Every record changed')).toBeInTheDocument()
    expect(screen.getByText('3 records · 1 added · 1 removed')).toBeInTheDocument()
    expect(screen.getByText('FE-00032 · Natnael Shiferaw')).toBeInTheDocument()
    // Present → Late for Natnael, nothing → Absent for Kalkidan, Excused → nothing for Samuel.
    expect(screen.getAllByText('Present')).toHaveLength(1)
    expect(screen.getAllByText('Late')).toHaveLength(1)
    expect(screen.getByText('Absent')).toBeInTheDocument()
    expect(screen.getByText('Excused')).toBeInTheDocument()
    expect(screen.getByText('Added')).toBeInTheDocument()
    expect(screen.getByText('Removed')).toBeInTheDocument()
  })

  it('shows who, the record and each field from before to after, with ids named', () => {
    render(
      <MemoryRouter initialEntries={['/audit/42']}>
        <Routes>
          <Route path="/audit/:id" element={<AuditEntryPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByText('Office Admin')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Abebe Kebede' })).toHaveAttribute('href', '/members/7')
    expect(screen.getByText('0911000000')).toBeInTheDocument()
    expect(screen.getByText('0922000000')).toBeInTheDocument()
    expect(screen.getByText('Development')).toBeInTheDocument()
    expect(screen.getByText('Mezmur')).toBeInTheDocument()
    expect(screen.getByText('not recorded')).toBeInTheDocument()
  })
})
