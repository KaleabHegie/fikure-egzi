import { memberScopeWhere, type DepartmentScope } from '../../common/auth/department-scope.js';
import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ValidationFailedException } from '../../common/filters/all-exceptions.filter.js';
import { Paginated } from '../../common/pagination/paginated.js';
import { auditDiff, auditSnapshot } from '../../common/utils/audit-diff.js';
import { detectImageType, MIME_BY_EXT } from '../../common/utils/image-type.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import {
  closeClassPeriods,
  closeServicePeriods,
  openClassPeriods,
} from '../history/history.writer.js';
import { FileStorageService } from '../storage/file-storage.service.js';
import { dateOnly, today, todayIso } from '../../common/utils/dates.js';
import { CreateMemberDto } from './dto/create-member.dto.js';
import { type MemberCompletionFilter, QueryMembersDto } from './dto/query-members.dto.js';
import { UpdateMemberDto } from './dto/update-member.dto.js';
import { formatMemberCode } from './member-code.js';
import { COMPLETION_SELECT, memberCompletion, type MemberCompletion } from './member-completion.js';
import { memberSearchWhere } from './member-search.js';

const ENTITY = 'Member';

const MEMBER_SELECT = {
  id: true,
  memberCode: true,
  firstName: true,
  fatherName: true,
  grandfatherName: true,
  christianName: true,
  gender: true,
  dateOfBirth: true,
  placeOfBirth: true,
  maritalStatus: true,
  phone: true,
  alternatePhone: true,
  email: true,
  city: true,
  subCity: true,
  woreda: true,
  kebele: true,
  houseNumber: true,
  educationLevel: true,
  occupation: true,
  spiritualFatherName: true,
  status: true,
  joinedAt: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
  emergencyContactRelation: true,
  hasHealthCondition: true,
  healthConditionNote: true,
  selfRegistered: true,
  agreements: {
    select: {
      acceptedAt: true,
      agreement: {
        select: {
          id: true,
          titleAm: true,
          titleEn: true,
          classType: { select: { id: true, nameAm: true, nameEn: true } },
        },
      },
    },
    orderBy: { acceptedAt: 'asc' },
  },
  photoPath: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  classEnrollments: {
    select: {
      assignedAt: true,
      classType: { select: { id: true, code: true, nameEn: true, nameAm: true, sortOrder: true } },
      classGrade: {
        select: {
          id: true,
          code: true,
          nameEn: true,
          nameAm: true,
          shortLabel: true,
          isActive: true,
        },
      },
    },
  },
  departmentRoles: {
    select: {
      id: true,
      role: true,
      joinedAt: true,
      department: { select: { id: true, code: true, nameEn: true, nameAm: true, isActive: true } },
    },
    orderBy: { department: { sortOrder: 'asc' } },
  },
  createdBy: { select: { id: true, fullName: true } },
  updatedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.MemberSelect;

type MemberRow = Prisma.MemberGetPayload<{ select: typeof MEMBER_SELECT }>;

/** A member with its class and agreement links as the id lists the update form sends, for the audit diff. */
function memberAuditView(m: MemberRow) {
  return {
    ...m,
    classGradeIds: m.classEnrollments.map((e) => e.classGrade.id).sort((a, b) => a - b),
    agreementIds: m.agreements.map((a) => a.agreement.id).sort((a, b) => a - b),
  };
}

/** API shape: the storage path stays internal; clients only learn whether a photo exists. */
type MemberClass = Omit<MemberRow['classEnrollments'][number], 'classType'> & {
  classType: Omit<MemberRow['classEnrollments'][number]['classType'], 'sortOrder'>;
};

/** API shape: the storage path stays internal; clients only learn whether a photo exists. */
export type MemberRecord = Omit<
  MemberRow,
  'photoPath' | 'classEnrollments' | 'departmentRoles' | 'agreements'
> & {
  /** Class agreements the member accepted, and when. */
  agreements: {
    agreementId: number;
    titleAm: string;
    titleEn: string;
    classType: { id: number; nameAm: string; nameEn: string };
    acceptedAt: Date;
  }[];
  /** Departments the member serves in, with their role. */
  departments: MemberRow['departmentRoles'];
  hasPhoto: boolean;
  /** How much of the registration form is filled in. */
  completion: MemberCompletion;
  /** Current grade per class type, in class-type order. */
  classes: MemberClass[];
};

const toMember = ({
  photoPath,
  classEnrollments,
  departmentRoles,
  agreements,
  ...rest
}: MemberRow): MemberRecord => ({
  ...rest,
  completion: memberCompletion({ ...rest, photoPath }),
  departments: departmentRoles,
  agreements: agreements.map(({ acceptedAt, agreement: { id, ...agreement } }) => ({
    agreementId: id,
    ...agreement,
    acceptedAt,
  })),
  hasPhoto: photoPath !== null,
  classes: [...classEnrollments]
    .sort(
      (a, b) => a.classType.sortOrder - b.classType.sortOrder || a.classType.id - b.classType.id,
    )
    .map(({ classType: { sortOrder: _sortOrder, ...classType }, ...e }) => ({ ...e, classType })),
});

/** Largest accepted photo. The web app downsizes before uploading, so this is generous. */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** Fields that are NOT NULL in the database; PATCH may omit them but never null them. */
const NON_NULLABLE_FIELDS = ['firstName', 'fatherName', 'gender', 'status', 'joinedAt'] as const;

/** 'YYYY-MM-DD' → Date at UTC midnight (stored in a DATE column). */
const toDate = dateOnly;
const toOptionalDate = (value: string | null | undefined): Date | null | undefined =>
  value === undefined || value === null ? value : toDate(value);

/** A note only belongs with a "yes": answering no (or clearing the answer) drops it. */
const healthFields = (
  has: boolean | null | undefined,
  note: string | null | undefined,
): { hasHealthCondition?: boolean | null; healthConditionNote?: string | null } => {
  if (has === undefined) return note === undefined ? {} : { healthConditionNote: note };
  return { hasHealthCondition: has, healthConditionNote: has ? (note ?? null) : null };
};

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: FileStorageService,
  ) {}

  async findAll(
    query: QueryMembersDto,
    scope: DepartmentScope = null,
  ): Promise<Paginated<MemberRecord>> {
    const base: Prisma.MemberWhereInput = {
      AND: [this.buildWhere(query), memberScopeWhere(scope)],
    };
    const where = query.completion ? await this.withCompletion(base, query.completion) : base;
    const orderBy: Prisma.MemberOrderByWithRelationInput[] = [
      { [query.sortBy]: query.sortOrder },
      { id: query.sortOrder },
    ];

    const [total, items] = await this.prisma.$transaction([
      this.prisma.member.count({ where }),
      this.prisma.member.findMany({
        where,
        orderBy,
        skip: query.skip,
        take: query.pageSize,
        select: MEMBER_SELECT,
      }),
    ]);
    return Paginated.of(items.map(toMember), total, query.page, query.pageSize);
  }

  async findOne(id: number, scope: DepartmentScope = null): Promise<MemberRecord> {
    return toMember(await this.findRow(id, scope));
  }

  /** Department-scoped users get 404 for members outside their departments and classes. */
  private async findRow(id: number, scope: DepartmentScope = null): Promise<MemberRow> {
    const member = await this.prisma.member.findFirst({
      where: { id, deletedAt: null, ...memberScopeWhere(scope) },
      select: MEMBER_SELECT,
    });
    if (!member) {
      throw new NotFoundException(`Member ${id} not found`);
    }
    return member;
  }

  /**
   * Registers a member. Pass `outerTx` to run inside a caller's transaction
   * (the Excel import uses this so a whole file is all-or-nothing).
   * `userId` is null when members register themselves through the bot.
   */
  async create(
    dto: CreateMemberDto,
    userId: number | null,
    ipAddress: string | null,
    outerTx?: Prisma.TransactionClient,
    options: { selfRegistered?: boolean } = {},
  ): Promise<MemberRecord> {
    if (!dto.dateOfBirth) {
      throw new ValidationFailedException([
        { field: 'dateOfBirth', messages: ['dateOfBirth is required'] },
      ]);
    }

    const { classGradeIds, agreementIds, hasHealthCondition, healthConditionNote, ...fields } = dto;
    await this.assertUniqueName(dto, null, outerTx);
    const placements = classGradeIds ? await this.resolveClassGrades(classGradeIds) : [];
    const agreements = agreementIds ? await this.resolveAgreements(agreementIds, outerTx) : [];
    const selfRegistered = options.selfRegistered === true;

    const run = async (tx: Prisma.TransactionClient) => {
      // The code is derived from the auto-increment id, so insert with a
      // unique placeholder, then stamp the real code in the same transaction.
      const created = await tx.member.create({
        data: {
          ...fields,
          ...healthFields(hasHealthCondition, healthConditionNote),
          selfRegistered,
          memberCode: `TMP-${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          dateOfBirth: toOptionalDate(dto.dateOfBirth),
          joinedAt: toDate(dto.joinedAt ?? todayIso()),
          createdById: userId,
          updatedById: userId,
        },
        select: { id: true },
      });

      if (placements.length > 0) {
        await tx.memberClassEnrollment.createMany({
          data: placements.map((p) => ({ ...p, memberId: created.id, assignedById: userId })),
        });
        await openClassPeriods(
          tx,
          placements.map((p) => ({ ...p, memberId: created.id })),
          today(),
          userId,
        );
      }

      if (agreements.length > 0) {
        const acceptedAt = new Date();
        await tx.memberAgreement.createMany({
          data: agreements.map((agreementId) => ({
            memberId: created.id,
            agreementId,
            acceptedAt,
            recordedById: userId,
          })),
        });
      }

      const member = await tx.member.update({
        where: { id: created.id },
        data: { memberCode: formatMemberCode(created.id) },
        select: MEMBER_SELECT,
      });

      await this.audit.record(
        {
          userId,
          action: 'CREATE',
          entity: ENTITY,
          entityId: member.id,
          changes: {
            memberCode: member.memberCode,
            ...(selfRegistered && { via: 'telegram' }),
            after: auditSnapshot(member),
          },
          ipAddress,
        },
        tx,
      );
      return toMember(member);
    };
    return outerTx ? run(outerTx) : this.prisma.$transaction(run);
  }

  /**
   * Edits a member. A department-scoped user (e.g. an attendance admin) edits
   * only members of their departments, and may change only their own
   * departments' class placements.
   */
  async update(
    id: number,
    dto: UpdateMemberDto,
    userId: number,
    ipAddress: string | null,
    scope: DepartmentScope = null,
  ): Promise<MemberRecord> {
    const nulled = NON_NULLABLE_FIELDS.filter((field) => dto[field] === null);
    if (nulled.length > 0) {
      throw new ValidationFailedException(
        nulled.map((field) => ({
          field,
          messages: [`${field} cannot be empty`],
        })),
      );
    }

    const current = await this.findRow(id, scope);
    if (dto.firstName || dto.fatherName || dto.grandfatherName !== undefined) {
      await this.assertUniqueName(
        {
          firstName: dto.firstName ?? current.firstName,
          fatherName: dto.fatherName ?? current.fatherName,
          grandfatherName:
            dto.grandfatherName !== undefined ? dto.grandfatherName : current.grandfatherName,
        },
        id,
      );
    }

    const {
      dateOfBirth,
      joinedAt,
      classGradeIds,
      agreementIds,
      hasHealthCondition,
      healthConditionNote,
      ...rest
    } = dto;
    const agreements =
      agreementIds === undefined ? null : await this.resolveAgreements(agreementIds);
    const placements =
      classGradeIds === undefined || classGradeIds === null
        ? null
        : await this.resolveClassGrades(
            classGradeIds,
            current.classEnrollments.map((e) => e.classGrade.id),
          );
    if (placements && scope !== null) await this.assertOwnClasses(current, placements, scope);
    const data: Prisma.MemberUncheckedUpdateInput = {
      ...rest,
      ...(dateOfBirth !== undefined && {
        dateOfBirth: toOptionalDate(dateOfBirth),
      }),
      ...(joinedAt && { joinedAt: toDate(joinedAt) }),
      ...healthFields(hasHealthCondition, healthConditionNote),
      updatedById: userId,
    };

    return this.prisma.$transaction(async (tx) => {
      if (placements) await this.syncClasses(tx, id, current, placements, userId);
      if (agreements) {
        // Kept agreements keep their original acceptance time; new ones are stamped now.
        await tx.memberAgreement.deleteMany({
          where: { memberId: id, agreementId: { notIn: agreements } },
        });
        await tx.memberAgreement.createMany({
          data: agreements.map((agreementId) => ({
            memberId: id,
            agreementId,
            acceptedAt: new Date(),
            recordedById: userId,
          })),
          skipDuplicates: true,
        });
      }
      const member = await tx.member.update({
        where: { id },
        data,
        select: MEMBER_SELECT,
      });
      await this.audit.record(
        {
          userId,
          action: 'UPDATE',
          entity: ENTITY,
          entityId: id,
          changes: auditDiff(memberAuditView(current), memberAuditView(member), dto),
          ipAddress,
        },
        tx,
      );
      return toMember(member);
    });
  }

  /** Soft delete: the row stays for history and audit, but disappears from the API. */
  async remove(id: number, userId: number, ipAddress: string | null): Promise<void> {
    const before = await this.findRow(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.member.update({
        where: { id },
        data: { deletedAt: new Date(), updatedById: userId },
      });
      // A removed member no longer sits in any class or department: end those periods.
      await closeClassPeriods(tx, id, today());
      await closeServicePeriods(tx, id, today());
      await this.audit.record(
        {
          userId,
          action: 'DELETE',
          entity: ENTITY,
          entityId: id,
          changes: { before: auditSnapshot(before) },
          ipAddress,
        },
        tx,
      );
    });
  }

  /** Replaces the member's photo. The old file is deleted only after the DB points at the new one. */
  async setPhoto(
    id: number,
    file: { buffer: Buffer; size: number } | undefined,
    userId: number | null,
    ipAddress: string | null,
    scope: DepartmentScope = null,
  ): Promise<MemberRecord> {
    if (!file || file.size === 0) {
      throw new ValidationFailedException([
        { field: 'photo', messages: ['A photo file is required'] },
      ]);
    }
    if (file.size > MAX_PHOTO_BYTES) {
      throw new ValidationFailedException([
        { field: 'photo', messages: ['Photo must be 2 MB or smaller'] },
      ]);
    }
    const type = detectImageType(file.buffer);
    if (!type) {
      throw new ValidationFailedException([
        { field: 'photo', messages: ['Photo must be a JPEG, PNG or WebP image'] },
      ]);
    }

    const previous = (await this.findRow(id, scope)).photoPath;
    const key = `members/${id}-${randomUUID().slice(0, 8)}.${type.ext}`;
    await this.storage.save(key, file.buffer);

    try {
      const member = await this.prisma.$transaction(async (tx) => {
        const row = await tx.member.update({
          where: { id },
          data: { photoPath: key, updatedById: userId },
          select: MEMBER_SELECT,
        });
        await this.audit.record(
          {
            userId,
            action: 'UPDATE',
            entity: ENTITY,
            entityId: id,
            changes: { diff: { photo: { from: Boolean(previous), to: true } } },
            ipAddress,
          },
          tx,
        );
        return row;
      });
      if (previous) await this.storage.remove(previous);
      return toMember(member);
    } catch (err) {
      await this.storage.remove(key);
      throw err;
    }
  }

  async removePhoto(
    id: number,
    userId: number,
    ipAddress: string | null,
    scope: DepartmentScope = null,
  ): Promise<MemberRecord> {
    const previous = (await this.findRow(id, scope)).photoPath;
    const member = await this.prisma.$transaction(async (tx) => {
      const row = await tx.member.update({
        where: { id },
        data: { photoPath: null, updatedById: userId },
        select: MEMBER_SELECT,
      });
      await this.audit.record(
        {
          userId,
          action: 'UPDATE',
          entity: ENTITY,
          entityId: id,
          changes: { diff: { photo: { from: Boolean(previous), to: false } } },
          ipAddress,
        },
        tx,
      );
      return row;
    });
    if (previous) await this.storage.remove(previous);
    return toMember(member);
  }

  /**
   * A member's full name (first + father's + grandfather's) is unique among
   * current members. The database collation makes the match case-insensitive.
   */
  private async assertUniqueName(
    names: { firstName: string; fatherName: string; grandfatherName?: string | null },
    exceptId: number | null,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const twin = await tx.member.findFirst({
      where: {
        deletedAt: null,
        firstName: names.firstName.trim(),
        fatherName: names.fatherName.trim(),
        grandfatherName: names.grandfatherName?.trim() || null,
        ...(exceptId !== null && { id: { not: exceptId } }),
      },
      select: { memberCode: true },
    });
    if (twin) {
      // Key + params: the web app shows it translated (see translateMessage).
      throw new ValidationFailedException([
        {
          field: 'firstName',
          messages: [`validation.duplicateName|${JSON.stringify({ code: twin.memberCode })}`],
        },
      ]);
    }
  }

  async openPhoto(id: number, scope: DepartmentScope = null) {
    const { photoPath } = await this.findRow(id, scope);
    if (!photoPath) throw new NotFoundException('This member has no photo');
    const ext = photoPath.slice(photoPath.lastIndexOf('.') + 1);
    return {
      ...(await this.storage.open(photoPath)),
      mime: MIME_BY_EXT[ext] ?? 'application/octet-stream',
    };
  }

  /**
   * Validates requested grade ids: each must exist, at most one per class
   * type, and be active — unless the member already has it (so deactivating
   * a grade never blocks editing its current members).
   */
  /** Unique agreement ids, all of which must exist. */
  private async resolveAgreements(
    ids: number[],
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<number[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const found = await tx.classAgreement.findMany({
      where: { id: { in: unique } },
      select: { id: true },
    });
    const missing = unique.filter((id) => !found.some((a) => a.id === id));
    if (missing.length > 0) {
      throw new ValidationFailedException([
        { field: 'agreementIds', messages: [`Unknown agreement(s): ${missing.join(', ')}`] },
      ]);
    }
    return unique;
  }

  private async resolveClassGrades(
    gradeIds: number[],
    alreadyAssigned: number[] = [],
  ): Promise<{ classTypeId: number; classGradeId: number }[]> {
    const unique = [...new Set(gradeIds)];
    const grades = await this.prisma.classGrade.findMany({
      where: { id: { in: unique } },
      select: {
        id: true,
        classTypeId: true,
        isActive: true,
        classType: { select: { isActive: true } },
      },
    });
    const messages: string[] = [];
    const missing = unique.filter((id) => !grades.some((g) => g.id === id));
    if (missing.length > 0) messages.push(`Unknown class grade(s): ${missing.join(', ')}`);
    const inactive = grades.filter(
      (g) => (!g.isActive || !g.classType.isActive) && !alreadyAssigned.includes(g.id),
    );
    if (inactive.length > 0) {
      messages.push(`Class grade(s) no longer offered: ${inactive.map((g) => g.id).join(', ')}`);
    }
    const types = grades.map((g) => g.classTypeId);
    if (new Set(types).size !== types.length) {
      messages.push('A member can be in only one grade per class type');
    }
    if (messages.length > 0)
      throw new ValidationFailedException([{ field: 'classGradeIds', messages }]);
    return grades.map((g) => ({ classTypeId: g.classTypeId, classGradeId: g.id }));
  }

  /** A scoped user may add or remove only classes their departments run; other placements stay as they are. */
  private async assertOwnClasses(
    current: MemberRow,
    next: { classTypeId: number; classGradeId: number }[],
    scope: number[],
  ): Promise<void> {
    const before = current.classEnrollments.map((e) => `${e.classType.id}:${e.classGrade.id}`);
    const after = next.map((n) => `${n.classTypeId}:${n.classGradeId}`);
    const changed = [
      ...before.filter((k) => !after.includes(k)),
      ...after.filter((k) => !before.includes(k)),
    ].map((k) => Number(k.split(':')[0]));
    if (changed.length === 0) return;
    const outside = await this.prisma.classType.count({
      where: { id: { in: [...new Set(changed)] }, departmentId: { notIn: scope } },
    });
    if (outside > 0) {
      throw new ValidationFailedException([
        { field: 'classGradeIds', messages: ['members.classOutsideDepartment'] },
      ]);
    }
  }

  /** Replaces a member's class placements, keeping unchanged ones (and their assignedAt). */
  private async syncClasses(
    tx: Prisma.TransactionClient,
    memberId: number,
    current: MemberRow,
    next: { classTypeId: number; classGradeId: number }[],
    userId: number,
  ): Promise<void> {
    const before = current.classEnrollments.map((e) => ({
      classTypeId: e.classType.id,
      classGradeId: e.classGrade.id,
    }));
    const same = (a: { classTypeId: number; classGradeId: number }) => (b: typeof a) =>
      a.classTypeId === b.classTypeId && a.classGradeId === b.classGradeId;
    const removed = before.filter((b) => !next.some(same(b)));
    const added = next.filter((n) => !before.some(same(n)));
    const changedOn = today();
    if (removed.length > 0) {
      const types = removed.map((r) => r.classTypeId);
      await tx.memberClassEnrollment.deleteMany({
        where: { memberId, classTypeId: { in: types } },
      });
      await closeClassPeriods(tx, memberId, changedOn, types);
    }
    if (added.length > 0) {
      await tx.memberClassEnrollment.createMany({
        data: added.map((a) => ({ ...a, memberId, assignedById: userId })),
      });
      await openClassPeriods(
        tx,
        added.map((a) => ({ ...a, memberId })),
        changedOn,
        userId,
      );
    }
  }

  /** Every class and department period the member has had, newest first. */
  async history(id: number, scope: DepartmentScope = null) {
    await this.findRow(id, scope);
    const newestFirst = [{ startedAt: 'desc' as const }, { id: 'desc' as const }];
    const [classes, departments] = await Promise.all([
      this.prisma.classPlacementHistory.findMany({
        where: { memberId: id },
        orderBy: newestFirst,
        select: {
          id: true,
          startedAt: true,
          endedAt: true,
          classType: { select: { id: true, code: true, nameEn: true, nameAm: true } },
          classGrade: {
            select: { id: true, code: true, nameEn: true, nameAm: true, shortLabel: true },
          },
        },
      }),
      this.prisma.departmentServiceHistory.findMany({
        where: { memberId: id },
        orderBy: newestFirst,
        select: {
          id: true,
          role: true,
          startedAt: true,
          endedAt: true,
          department: { select: { id: true, code: true, nameEn: true, nameAm: true } },
        },
      }),
    ]);
    return { classes, departments };
  }

  /**
   * Dashboard numbers. `joinedByDay` covers the last ~13 months so the client
   * can bucket it into Ethiopian-calendar months (the server stays Gregorian).
   */
  async stats(scope: DepartmentScope = null) {
    const where: Prisma.MemberWhereInput = { deletedAt: null, ...memberScopeWhere(scope) };
    // For a department, "serving" and "placed" mean in its own departments and classes.
    const inDepartments = scope === null ? {} : { departmentId: { in: scope } };
    const inClasses = scope === null ? {} : { classType: { departmentId: { in: scope } } };
    const since = dateOnly(todayIso(new Date(Date.now() - 400 * 86_400_000)));
    const [total, byStatus, byGender, serving, placed, joined, details] = await Promise.all([
      this.prisma.member.count({ where }),
      this.prisma.member.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.member.groupBy({ by: ['gender'], where, _count: { _all: true } }),
      this.prisma.member.count({ where: { ...where, departmentRoles: { some: inDepartments } } }),
      this.prisma.member.count({ where: { ...where, classEnrollments: { some: inClasses } } }),
      this.prisma.member.groupBy({
        by: ['joinedAt'],
        where: { ...where, joinedAt: { gte: since } },
        _count: { _all: true },
        orderBy: { joinedAt: 'asc' },
      }),
      // ~17 short columns per member: small enough to score in memory.
      this.prisma.member.findMany({ where, select: COMPLETION_SELECT }),
    ]);
    const scores = details.map((m) => memberCompletion(m).percent);
    return {
      total,
      byStatus: byStatus.map((r) => ({ key: r.status, count: r._count._all })),
      byGender: byGender.map((r) => ({ key: r.gender, count: r._count._all })),
      /** Members serving in at least one department. */
      servingInDepartments: serving,
      /** Members placed in at least one class. */
      placedInClasses: placed,
      /** How complete members' information is. */
      completion: {
        /** Average completion, 0–100. */
        average: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
        /** Members with everything filled in. */
        complete: scores.filter((p) => p === 100).length,
        /** Members under half filled in. */
        underHalf: scores.filter((p) => p < 50).length,
        withPhoto: details.filter((m) => m.photoPath !== null).length,
      },
      joinedByDay: joined.map((r) => ({
        date: r.joinedAt.toISOString().slice(0, 10),
        count: r._count._all,
      })),
    };
  }

  /**
   * Each search word must match at least one searchable field, so
   * "Abebe Kebede" finds first name Abebe + father's name Kebede.
   * MySQL's default *_ci collation makes `contains` case-insensitive.
   */
  /**
   * Completion is scored from the record's fields (not stored), so the members
   * matching it are found the way the dashboard counts them: score each one.
   */
  private async withCompletion(
    where: Prisma.MemberWhereInput,
    completion: MemberCompletionFilter,
  ): Promise<Prisma.MemberWhereInput> {
    const rows = await this.prisma.member.findMany({
      where,
      select: { id: true, ...COMPLETION_SELECT },
    });
    const ids = rows
      .filter((m) => {
        const percent = memberCompletion(m).percent;
        return completion === 'complete' ? percent === 100 : percent < 50;
      })
      .map((m) => m.id);
    return { AND: [where, { id: { in: ids } }] };
  }

  buildWhere(query: QueryMembersDto): Prisma.MemberWhereInput {
    const terms = (query.search ?? '').split(' ').filter(Boolean).slice(0, 5);
    const classConditions: Prisma.MemberWhereInput[] = [
      ...(query.classTypeId
        ? [{ classEnrollments: { some: { classGrade: { classTypeId: query.classTypeId } } } }]
        : []),
      ...(query.placed !== undefined
        ? [{ classEnrollments: query.placed ? { some: {} } : { none: {} } }]
        : []),
    ];
    return {
      deletedAt: null,
      ...(query.gender && { gender: query.gender }),
      ...(query.status && { status: query.status }),
      ...(query.educationLevel && { educationLevel: query.educationLevel }),
      ...(query.selfRegistered && { selfRegistered: true }),
      ...(query.hasPhoto !== undefined && {
        photoPath: query.hasPhoto ? { not: null } : null,
      }),
      ...(query.classGradeId && {
        classEnrollments: { some: { classGradeId: query.classGradeId } },
      }),
      ...(query.departmentId && {
        departmentRoles: { some: { departmentId: query.departmentId } },
      }),
      ...(query.inDepartment !== undefined && {
        departmentRoles: query.inDepartment ? { some: {} } : { none: {} },
      }),
      ...(query.joinedFrom || query.joinedTo
        ? {
            joinedAt: {
              ...(query.joinedFrom && { gte: dateOnly(query.joinedFrom) }),
              ...(query.joinedTo && { lte: dateOnly(query.joinedTo) }),
            },
          }
        : {}),
      // Class filters can combine (a type and "placed"), so each is its own condition, next to the search words.
      ...(classConditions.length + terms.length > 0 && {
        AND: [...classConditions, ...terms.map((term) => memberSearchWhere(term))],
      }),
    };
  }
}
