import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useGradeLabel, useLocalizedName } from '@/features/classes/use-localized'
import { ageFrom, formatDate } from '@/lib/format'
import { formatPhone } from '@/lib/phone'
import { useMemberLabels } from './labels'
import type { Member } from './types'
import { memberFullName } from './utils'

/** Every column the member list can be printed or downloaded with, in the order they appear. */
export const EXPORT_COLUMNS = [
  'memberCode',
  'fullName',
  'firstName',
  'fatherName',
  'grandfatherName',
  'christianName',
  'gender',
  'dateOfBirth',
  'age',
  'placeOfBirth',
  'maritalStatus',
  'phone',
  'alternatePhone',
  'email',
  'address',
  'city',
  'subCity',
  'woreda',
  'kebele',
  'houseNumber',
  'educationLevel',
  'occupation',
  'spiritualFatherName',
  'classes',
  'departments',
  'agreements',
  'status',
  'joinedAt',
  'emergencyContactName',
  'emergencyContactRelation',
  'emergencyContactPhone',
  'hasHealthCondition',
  'healthConditionNote',
  'selfRegistered',
  'hasPhoto',
  'completion',
  'notes',
  'createdAt',
] as const
export type ExportColumn = (typeof EXPORT_COLUMNS)[number]

/** What the list printed before columns could be chosen. */
export const DEFAULT_COLUMNS: ExportColumn[] = ['memberCode', 'fullName', 'gender', 'classes', 'phone', 'status']

/** The picker's sections. */
export const COLUMN_GROUPS: { key: string; columns: ExportColumn[] }[] = [
  {
    key: 'person',
    columns: [
      'memberCode',
      'fullName',
      'firstName',
      'fatherName',
      'grandfatherName',
      'christianName',
      'gender',
      'dateOfBirth',
      'age',
      'placeOfBirth',
      'maritalStatus',
    ],
  },
  { key: 'contact', columns: ['phone', 'alternatePhone', 'email', 'address', 'city', 'subCity', 'woreda', 'kebele', 'houseNumber'] },
  { key: 'church', columns: ['classes', 'departments', 'agreements', 'status', 'joinedAt', 'spiritualFatherName', 'educationLevel', 'occupation'] },
  {
    key: 'care',
    columns: ['emergencyContactName', 'emergencyContactRelation', 'emergencyContactPhone', 'hasHealthCondition', 'healthConditionNote'],
  },
  { key: 'record', columns: ['selfRegistered', 'hasPhoto', 'completion', 'notes', 'createdAt'] },
]

const STORAGE_KEY = 'fe.memberExportColumns'

/** The columns last chosen on this device (in list order), else the defaults. */
export function loadColumns(): ExportColumn[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (Array.isArray(saved)) {
      const chosen = EXPORT_COLUMNS.filter((c) => saved.includes(c))
      if (chosen.length > 0) return chosen
    }
  } catch {
    // Storage blocked or garbled: start from the defaults.
  }
  return DEFAULT_COLUMNS
}

export function saveColumns(columns: ExportColumn[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(columns))
  } catch {
    // Remembering the choice is a convenience; the export works without it.
  }
}

/** Puts chosen columns in list order. */
export const ordered = (columns: Iterable<ExportColumn>) => {
  const set = new Set(columns)
  return EXPORT_COLUMNS.filter((c) => set.has(c))
}

/** Each column's heading and a member's value in it, as text, in the current language. */
export function useExportColumns() {
  const { t, i18n } = useTranslation()
  const labels = useMemberLabels()
  const name = useLocalizedName()
  const gradeLabel = useGradeLabel()
  return useMemo(() => {
    const sep = i18n.language === 'am' ? '፣ ' : ', '
    const yesNo = (v: boolean | null) => (v === null ? '' : v ? t('audit.entry.yes') : t('audit.entry.no'))
    const date = (iso: string | null) => (iso ? formatDate(iso) : '')
    const heading: Record<ExportColumn, string> = {
      memberCode: t('members.table.code'),
      fullName: t('members.export.fullName'),
      firstName: t('members.fields.firstName'),
      fatherName: t('members.fields.fatherName'),
      grandfatherName: t('members.fields.grandfatherName'),
      christianName: t('members.fields.christianName'),
      gender: t('members.fields.gender'),
      dateOfBirth: t('members.fields.dateOfBirth'),
      age: t('members.export.age'),
      placeOfBirth: t('members.fields.placeOfBirth'),
      maritalStatus: t('members.fields.maritalStatus'),
      phone: t('members.fields.phone'),
      alternatePhone: t('members.fields.alternatePhone'),
      email: t('members.fields.email'),
      address: t('members.fields.address'),
      city: t('members.fields.city'),
      subCity: t('members.fields.subCity'),
      woreda: t('members.fields.woreda'),
      kebele: t('members.fields.kebele'),
      houseNumber: t('members.fields.houseNumber'),
      educationLevel: t('members.fields.educationLevel'),
      occupation: t('members.fields.occupation'),
      spiritualFatherName: t('members.fields.spiritualFather'),
      classes: t('members.table.classes'),
      departments: t('members.export.departments'),
      agreements: t('members.export.agreements'),
      status: t('members.table.status'),
      joinedAt: t('members.fields.joinedAt'),
      emergencyContactName: t('members.export.emergencyName'),
      emergencyContactRelation: t('members.export.emergencyRelation'),
      emergencyContactPhone: t('members.export.emergencyPhone'),
      hasHealthCondition: t('members.fields.hasHealthCondition'),
      healthConditionNote: t('members.export.healthNote'),
      selfRegistered: t('members.export.selfRegistered'),
      hasPhoto: t('members.fields.photo'),
      completion: t('members.export.completion'),
      notes: t('members.fields.notes'),
      createdAt: t('members.export.createdAt'),
    }
    const value = (m: Member, c: ExportColumn): string => {
      switch (c) {
        case 'fullName':
          return memberFullName(m)
        case 'gender':
          return labels.gender(m.gender)
        case 'dateOfBirth':
          return date(m.dateOfBirth)
        case 'age':
          return String(ageFrom(m.dateOfBirth) ?? '')
        case 'maritalStatus':
          return m.maritalStatus ? labels.maritalStatus(m.maritalStatus) : ''
        case 'phone':
        case 'alternatePhone':
        case 'emergencyContactPhone':
          return m[c] ? formatPhone(m[c]) : ''
        case 'address':
          return [m.city, m.subCity, m.woreda && `${t('members.fields.woreda')} ${m.woreda}`, m.kebele && `${t('members.fields.kebele')} ${m.kebele}`, m.houseNumber]
            .filter(Boolean)
            .join(sep)
        case 'educationLevel':
          return m.educationLevel ? labels.education(m.educationLevel) : ''
        case 'classes':
          return m.classes.map((cl) => `${name(cl.classType)} · ${gradeLabel(cl.classGrade)}`).join(sep)
        case 'departments':
          return m.departments.map((d) => `${name(d.department)} (${t(`departments.roles.${d.role}`)})`).join(sep)
        case 'agreements':
          return m.agreements.map((a) => (i18n.language === 'am' ? a.titleAm : a.titleEn || a.titleAm)).join(sep)
        case 'status':
          return labels.status(m.status)
        case 'joinedAt':
        case 'createdAt':
          return date(m[c])
        case 'hasHealthCondition':
          return yesNo(m.hasHealthCondition)
        case 'selfRegistered':
        case 'hasPhoto':
          return yesNo(m[c])
        case 'completion':
          return `${m.completion.percent}%`
        default:
          return m[c] ?? ''
      }
    }
    return { heading, value }
  }, [t, i18n.language, labels, name, gradeLabel])
}

/** A CSV file Excel opens with the Amharic intact (UTF-8 with a byte-order mark). */
export function toCsv(rows: string[][]): Blob {
  const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const text = rows.map((r) => r.map(quote).join(',')).join('\r\n')
  return new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' })
}
