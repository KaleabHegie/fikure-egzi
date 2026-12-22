import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/layout/page-header'
import { TopAttendanceReport } from '../components/top-attendance-report'

/**
 * Attendance report: every member marked at the chosen sessions, highest or
 * lowest first. The route needs the report permission (attendance takers don't have it).
 */
export function AttendanceReportsPage() {
  const { t } = useTranslation()
  return (
    <>
      <PageHeader title={t('nav.attendanceReports')} description={t('attendance.reportsDescription')} className="print:hidden" />
      <TopAttendanceReport />
    </>
  )
}
