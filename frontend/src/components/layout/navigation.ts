import {
  BarChart3,
  BookOpen,
  Building2,
  CalendarCheck,
  ClipboardCheck,
  FileCheck2,
  GraduationCap,
  LayoutDashboard,
  Package,
  type LucideIcon,
  ScrollText,
  Settings,
  ShieldCheck,
  Users,
  UsersRound,
} from 'lucide-react'
import { PERMISSIONS, type PermissionCode } from '@/lib/permissions'

type NavKey =
  | 'dashboard'
  | 'members'
  | 'classes'
  | 'departments'
  | 'attendance'
  | 'attendanceSessions'
  | 'attendanceReports'
  | 'attendancePermissions'
  | 'attendanceReportsFull'
  | 'attendancePermissionsFull'
  | 'courses'
  | 'exams'
  | 'serviceGroups'
  | 'assets'
  | 'users'
  | 'audit'
  | 'settings'

export interface NavChild {
  /** Translation key under `nav.` */
  key: NavKey
  to: string
  permission?: PermissionCode
  /** Shown when the child stands alone (the app's «More» sheet). */
  icon?: LucideIcon
  /** Label when shown outside its group, e.g. "Attendance reports" rather than "Reports". */
  fullKey?: NavKey
}

export interface NavItem {
  /** Translation key under `nav.` */
  key: NavKey
  icon: LucideIcon
  /** Omitted for modules that are planned but not built yet. */
  to?: string
  permission?: PermissionCode
  /** Sub-pages: the item renders as a collapsible group instead of one link. */
  children?: NavChild[]
}

export interface NavSection {
  /** Translation key under `nav.groups.`; the opening group has no heading. */
  titleKey?: 'people' | 'operations' | 'administration'
  items: NavItem[]
}

/**
 * Sidebar structure. Adding a module = adding its route in app/router.tsx,
 * its label in the locale files (nav.*), and giving its entry here a `to`
 * and a permission.
 */
export const NAVIGATION: NavSection[] = [
  {
    items: [
      // Attendance takers and admins, exam takers and teachers only get their own pages.
      { key: 'dashboard', icon: LayoutDashboard, to: '/', permission: PERMISSIONS.DASHBOARD_READ },
    ],
  },
  {
    titleKey: 'people',
    items: [
      {
        key: 'departments',
        icon: Building2,
        to: '/departments',
        permission: PERMISSIONS.DEPARTMENTS_READ,
      },
      { key: 'members', icon: Users, to: '/members', permission: PERMISSIONS.MEMBERS_READ },
      { key: 'classes', icon: BookOpen, to: '/classes', permission: PERMISSIONS.CLASSES_READ },
      {
        key: 'serviceGroups',
        icon: UsersRound,
        to: '/service-groups',
        // Attendance admins and exam takers view classes but not service groups.
        permission: PERMISSIONS.SERVICE_GROUPS_MANAGE,
      },
    ],
  },
  {
    titleKey: 'operations',
    items: [
      {
        key: 'attendance',
        icon: CalendarCheck,
        // Shown when any of its pages is: report viewers get only the reports.
        children: [
          { key: 'attendanceSessions', to: '/attendance', permission: PERMISSIONS.ATTENDANCE_READ },
          // The reports list members, so attendance takers don't get them.
          {
            key: 'attendanceReports',
            to: '/attendance/reports',
            permission: PERMISSIONS.ATTENDANCE_REPORTS,
            icon: BarChart3,
            fullKey: 'attendanceReportsFull',
          },
          {
            key: 'attendancePermissions',
            to: '/attendance/permissions',
            permission: PERMISSIONS.ATTENDANCE_PERMISSIONS,
            icon: FileCheck2,
            fullKey: 'attendancePermissionsFull',
          },
        ],
      },
      { key: 'courses', icon: GraduationCap, to: '/courses', permission: PERMISSIONS.COURSES_READ },
      { key: 'exams', icon: ClipboardCheck, to: '/exams', permission: PERMISSIONS.EXAMS_READ },
      { key: 'assets', icon: Package, to: '/assets', permission: PERMISSIONS.ASSETS_READ },
    ],
  },
  {
    titleKey: 'administration',
    items: [
      { key: 'users', icon: ShieldCheck, to: '/users', permission: PERMISSIONS.USERS_MANAGE },
      { key: 'audit', icon: ScrollText, to: '/audit', permission: PERMISSIONS.AUDIT_READ },
      { key: 'settings', icon: Settings, to: '/settings', permission: PERMISSIONS.SETTINGS_MANAGE },
    ],
  },
]
