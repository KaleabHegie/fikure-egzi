import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  assertInScope,
  type DepartmentScope,
  memberScopeWhere,
} from '../../common/auth/department-scope.js';
import { withinEditWindow } from '../../common/auth/edit-window.js';
import {
  AUDIT_MEMBER,
  type AuditRow,
  auditDiff,
  auditRow,
  auditRows,
  auditSnapshot,
  memberRowName,
} from '../../common/utils/audit-diff.js';
import { PERMISSIONS } from '../../common/auth/permissions.js';
import { ValidationFailedException } from '../../common/filters/all-exceptions.filter.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { Paginated } from '../../common/pagination/paginated.js';
import { dateOnly, todayIso } from '../../common/utils/dates.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  AttendanceMethod,
  AttendanceSessionKind,
  AttendanceSessionStatus,
  AttendanceStatus,
  MembershipStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import {
  addCount,
  addisDateTime,
  attendancePoints,
  attendanceRate,
  emptyCounts,
  minutesAttended,
  pointsRate,
  normalizeMemberCode,
  type StatusCounts,
  statusForCheckIn,
  closesAt,
} from './attendance-math.js';
import type {
  CreateSessionDto,
  MarkDto,
  QuerySessionsDto,
  ReportQueryDto,
  TopAttendanceQueryDto,
  UpdateSessionDto,
} from './dto/attendance.dto.js';
import {
  LatePermissionsService,
  type SessionCover,
} from './late-permissions/late-permissions.service.js';

const MEMBER_SUMMARY = {
  id: true,
  memberCode: true,
  firstName: true,
  fatherName: true,
  grandfatherName: true,
  christianName: true,
  phone: true,
  photoPath: true,
  updatedAt: true,
} satisfies Prisma.MemberSelect;

/** A member's mark as the audit trail shows it (before and after a change). */
const markAudit = (
  r: {
    status: AttendanceStatus;
    note: string | null;
    checkedInAt?: Date | null;
    method?: AttendanceMethod;
    vestmentTakenAt?: Date | null;
    vestmentReturnedAt?: Date | null;
  } | null,
) =>
  r && {
    status: r.status,
    note: r.note,
    checkedInAt: r.checkedInAt ?? null,
    method: r.method ?? null,
    vestmentTakenAt: r.vestmentTakenAt ?? null,
    vestmentReturnedAt: r.vestmentReturnedAt ?? null,
  };
type MemberRow = Prisma.MemberGetPayload<{ select: typeof MEMBER_SUMMARY }>;
const toSummary = ({ photoPath, ...m }: MemberRow) => ({ ...m, hasPhoto: photoPath !== null });

const SESSION_INCLUDE = {
  classGrade: {
    select: {
      id: true,
      nameEn: true,
      nameAm: true,
      shortLabel: true,
      classType: { select: { id: true, nameEn: true, nameAm: true, departmentId: true } },
    },
  },
  department: { select: { id: true, nameEn: true, nameAm: true } },
  organiser: { select: { id: true, nameEn: true, nameAm: true } },
  serviceGroup: {
    select: {
      id: true,
      nameEn: true,
      nameAm: true,
      term: { select: { id: true, nameEn: true, nameAm: true } },
      classGrade: { select: { classType: { select: { departmentId: true } } } },
    },
  },
} satisfies Prisma.AttendanceSessionInclude;
type SessionRow = Prisma.AttendanceSessionGetPayload<{ include: typeof SESSION_INCLUDE }>;

type Audience = Pick<
  SessionRow,
  'classGradeId' | 'departmentId' | 'serviceGroupId' | 'extraServiceGroupIds'
>;

/** Every service group a session covers: its group plus any taking it together. */
export function sessionGroupIds(s: Pick<Audience, 'serviceGroupId' | 'extraServiceGroupIds'>) {
  if (!s.serviceGroupId) return [];
  const extra = Array.isArray(s.extraServiceGroupIds)
    ? s.extraServiceGroupIds.filter((id): id is number => typeof id === 'number')
    : [];
  return [...new Set([s.serviceGroupId, ...extra])];
}
type SessionTimes = Pick<SessionRow, 'startsAt' | 'endsAt' | 'absentAfterMinutes'>;

/** A session as its update form sees it (date and times rather than timestamps), for the audit diff. */
function sessionAuditView(s: SessionRow) {
  return {
    ...s,
    date: addisDateIso(s.startsAt),
    startTime: addisTime(s.startsAt),
    endTime: addisTime(s.endsAt),
  };
}

/**
 * The department that runs a session — whose admins and attendance takers
 * handle it: the department running its class (CLASS, SERVICE_GROUP), or the
 * organiser of an OTHER session. null = the office only.
 */
export function ownerDepartmentId(s: SessionRow): number | null {
  if (s.kind === AttendanceSessionKind.CLASS) return s.classGrade?.classType.departmentId ?? null;
  if (s.kind === AttendanceSessionKind.SERVICE_GROUP) {
    return s.serviceGroup?.classGrade?.classType.departmentId ?? null;
  }
  return s.organiserId;
}

/** Sessions a department-scoped user may see (same rule as ownerDepartmentId). */
export function sessionScopeWhere(scope: DepartmentScope): Prisma.AttendanceSessionWhereInput {
  if (scope === null) return {};
  const inDepartments = { departmentId: { in: scope } };
  return {
    OR: [
      { kind: AttendanceSessionKind.CLASS, classGrade: { classType: inDepartments } },
      {
        kind: AttendanceSessionKind.SERVICE_GROUP,
        serviceGroup: { classGrade: { classType: inDepartments } },
      },
      { kind: AttendanceSessionKind.OTHER, organiserId: { in: scope } },
    ],
  };
}

/**
 * Regular sessions (classes, service groups) have a roster: check-ins after
 * the grace period are Late, and closing marks everyone unmarked Absent.
 * OTHER sessions (gatherings, events) only record who came — always Present.
 */
export const isRegular = (kind: AttendanceSessionKind) => kind !== AttendanceSessionKind.OTHER;

/** Who is expected at a session: active members matching its audience. */
export function rosterWhere(s: Audience): Prisma.MemberWhereInput {
  return {
    deletedAt: null,
    status: MembershipStatus.ACTIVE,
    ...(s.classGradeId && { classEnrollments: { some: { classGradeId: s.classGradeId } } }),
    ...(s.departmentId && { departmentRoles: { some: { departmentId: s.departmentId } } }),
    ...(s.serviceGroupId && {
      serviceGroups: { some: { groupId: { in: sessionGroupIds(s) } } },
    }),
  };
}

@Injectable()
export class AttendanceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AttendanceService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly permissions: LatePermissionsService,
  ) {}

  /** Sessions close themselves when they end; checked every minute (and on every read). */
  onModuleInit() {
    this.timer = setInterval(() => {
      this.closeOverdue().catch((e: unknown) => this.logger.error(e));
    }, 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /**
   * Closes every open session whose end time has passed and that is set to
   * close automatically. Regular sessions get Absent for unmarked roster members.
   */
  async closeOverdue(): Promise<number> {
    const now = new Date();
    const candidates = await this.prisma.attendanceSession.findMany({
      where: {
        status: AttendanceSessionStatus.OPEN,
        autoClose: true,
        OR: [
          { absentAfterMinutes: null, endsAt: { lte: now } },
          // With an absent cut-off the closing time depends on late permissions.
          { absentAfterMinutes: { not: null }, startsAt: { lte: now } },
        ],
      },
      include: SESSION_INCLUDE,
    });
    let closed = 0;
    for (const session of candidates) {
      if ((await this.closingTime(session)) > now) continue;
      await this.closeRow(session, null, true);
      closed++;
    }
    return closed;
  }

  /** What approved permissions from the session's department mean for its roster members. */
  private async coverMap(
    session: SessionRow,
    memberIds?: number[],
  ): Promise<Map<number, SessionCover>> {
    const owner = ownerDepartmentId(session);
    if (!isRegular(session.kind) || owner === null) return new Map();
    return this.permissions.coverOn(
      owner,
      {
        date: addisDateIso(session.startsAt),
        start: addisTime(session.startsAt),
        end: addisTime(session.endsAt),
      },
      rosterWhere(session),
      memberIds,
    );
  }

  /** When an open session closes itself (see closesAt in attendance-math). */
  private async closingTime(session: SessionRow): Promise<Date> {
    if (session.absentAfterMinutes === null) return session.endsAt;
    const covers = await this.coverMap(session);
    return closesAt(session, Math.max(0, ...[...covers.values()].map((c) => c.graceMinutes)));
  }

  // ── Sessions ─────────────────────────────────────────────────────────────

  async list(q: QuerySessionsDto, scope: DepartmentScope) {
    await this.closeOverdue();
    const where: Prisma.AttendanceSessionWhereInput = {
      ...sessionScopeWhere(scope),
      ...(q.search?.trim() && { title: { contains: q.search.trim() } }),
      ...(q.kind && { kind: q.kind }),
      ...(q.status && { status: q.status }),
      ...(q.classGradeId && { classGradeId: q.classGradeId }),
      ...(q.classTypeId && { classGrade: { classTypeId: q.classTypeId } }),
      ...(q.serviceGroupGradeId && { serviceGroup: { classGradeId: q.serviceGroupGradeId } }),
      ...(q.departmentId && { departmentId: q.departmentId }),
      // A group's sessions include those it took together with other groups.
      ...(q.serviceGroupId && {
        AND: [
          {
            OR: [
              { serviceGroupId: q.serviceGroupId },
              { extraServiceGroupIds: { array_contains: q.serviceGroupId } },
            ],
          },
        ],
      }),
      ...((q.from || q.to) && {
        startsAt: {
          ...(q.from && { gte: addisDateTime(q.from, '00:00') }),
          ...(q.to && { lt: new Date(addisDateTime(q.to, '00:00').getTime() + 86_400_000) }),
        },
      }),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.attendanceSession.count({ where }),
      this.prisma.attendanceSession.findMany({
        where,
        include: SESSION_INCLUDE,
        orderBy: [{ startsAt: q.sortOrder }, { id: q.sortOrder }],
        skip: q.skip,
        take: q.pageSize,
      }),
    ]);
    const items = await Promise.all(rows.map((s) => this.withCounts(s)));
    return Paginated.of(items, total, q.page, q.pageSize);
  }

  async findOne(id: number, scope: DepartmentScope) {
    return this.withCounts(await this.findRow(id, scope));
  }

  async create(
    dto: CreateSessionDto,
    userId: number,
    scope: DepartmentScope,
    access: DayAccess = 'any',
  ) {
    assertDay(dto.date, access);
    const data = await this.toSessionData(dto, dto.kind, scope);
    const session = await this.prisma.attendanceSession.create({
      // A session entered after it ended (catching up on the past) is closed by hand.
      data: {
        ...data,
        kind: dto.kind,
        createdById: userId,
        autoClose: closesAt(data as SessionTimes) > new Date(),
      },
      include: SESSION_INCLUDE,
    });
    await this.audit.record({
      userId,
      action: 'CREATE',
      entity: 'AttendanceSession',
      entityId: session.id,
      changes: { after: auditSnapshot(session) },
    });
    return this.withCounts(session);
  }

  async update(
    id: number,
    dto: UpdateSessionDto,
    userId: number,
    scope: DepartmentScope,
    access: DayAccess = 'any',
  ) {
    const current = await this.findRow(id, scope);
    assertDay(addisDateIso(current.startsAt), access);
    if (dto.date) assertDay(dto.date, access);
    const merged = {
      title: dto.title ?? current.title,
      date: dto.date ?? addisDateIso(current.startsAt),
      startTime: dto.startTime ?? addisTime(current.startsAt),
      endTime: dto.endTime ?? addisTime(current.endsAt),
      lateAfterMinutes: dto.lateAfterMinutes ?? current.lateAfterMinutes,
      absentAfterMinutes:
        dto.absentAfterMinutes !== undefined ? dto.absentAfterMinutes : current.absentAfterMinutes,
      classGradeId: dto.classGradeId !== undefined ? dto.classGradeId : current.classGradeId,
      departmentId: dto.departmentId !== undefined ? dto.departmentId : current.departmentId,
      serviceGroupId:
        dto.serviceGroupId !== undefined ? dto.serviceGroupId : current.serviceGroupId,
      extraServiceGroupIds:
        dto.extraServiceGroupIds !== undefined
          ? dto.extraServiceGroupIds
          : sessionGroupIds(current).slice(1),
      organiserId: dto.organiserId !== undefined ? dto.organiserId : current.organiserId,
      location: dto.location !== undefined ? dto.location : current.location,
      notes: dto.notes !== undefined ? dto.notes : current.notes,
      vestments: dto.vestments ?? current.vestments,
    };
    const data = await this.toSessionData(merged, current.kind, scope, id);
    const session = await this.prisma.attendanceSession.update({
      where: { id },
      data: {
        ...data,
        autoClose: current.autoClose && closesAt(data as SessionTimes) > new Date(),
      },
      include: SESSION_INCLUDE,
    });
    await this.audit.record({
      userId,
      action: 'UPDATE',
      entity: 'AttendanceSession',
      entityId: id,
      changes: auditDiff(sessionAuditView(current), sessionAuditView(session), dto),
    });
    return this.withCounts(session);
  }

  async remove(
    id: number,
    userId: number,
    scope: DepartmentScope,
    access: DayAccess = 'any',
  ): Promise<void> {
    const before = await this.findRow(id, scope);
    assertDay(addisDateIso(before.startsAt), access);
    await this.prisma.attendanceSession.delete({ where: { id } });
    await this.audit.record({
      userId,
      action: 'DELETE',
      entity: 'AttendanceSession',
      entityId: id,
      changes: { before: auditSnapshot(before) },
    });
  }

  /** Closing fills in Absent for everyone on the roster who was not marked, so the record is complete. */
  async close(id: number, userId: number, scope: DepartmentScope, access: DayAccess = 'any') {
    const session = await this.findRow(id, scope);
    assertDay(addisDateIso(session.startsAt), access);
    await this.closeRow(session, userId, false);
    return this.findOne(id, scope);
  }

  /**
   * Closing completes the record: regular sessions mark everyone on the roster
   * who wasn't marked as Absent; OTHER sessions only keep who came.
   * `userId` null = closed automatically at the end time.
   */
  private async closeRow(session: SessionRow, userId: number | null, automatic: boolean) {
    // Members away on an approved permission are Excused, not Absent.
    const excused = new Map<number, string>();
    for (const [memberId, cover] of await this.coverMap(session)) {
      if (cover.excuse) excused.set(memberId, cover.excuse.code);
    }
    await this.prisma.$transaction((tx) => this.closeInTx(tx, session, userId, automatic, excused));
  }

  /** closeRow inside a caller's transaction (the Excel import closes what it imports). */
  async closeInTx(
    tx: Prisma.TransactionClient,
    session: Audience & { id: number; kind: AttendanceSessionKind },
    userId: number | null,
    automatic: boolean,
    /** Members to mark Excused instead of Absent, with the permission's form number. */
    excused: Map<number, string> = new Map(),
  ): Promise<void> {
    // Claim the session first so two closers (a user and the timer) never both fill absences.
    const claimed = await tx.attendanceSession.updateMany({
      where: { id: session.id, status: AttendanceSessionStatus.OPEN },
      data: { status: AttendanceSessionStatus.CLOSED, closedAt: new Date() },
    });
    if (claimed.count === 0) return;
    let absent = 0;
    let excusedCount = 0;
    let unmarked: {
      id: number;
      memberCode: string;
      firstName: string;
      fatherName: string;
      grandfatherName: string | null;
    }[] = [];
    if (isRegular(session.kind)) {
      unmarked = await tx.member.findMany({
        where: { ...rosterWhere(session), attendance: { none: { sessionId: session.id } } },
        select: AUDIT_MEMBER,
      });
      excusedCount = unmarked.filter((m) => excused.has(m.id)).length;
      absent = unmarked.length - excusedCount;
      if (unmarked.length > 0) {
        await tx.attendanceRecord.createMany({
          data: unmarked.map((m) => ({
            sessionId: session.id,
            memberId: m.id,
            status: excused.has(m.id) ? AttendanceStatus.EXCUSED : AttendanceStatus.ABSENT,
            note: excused.get(m.id) ?? null,
            method: AttendanceMethod.MANUAL,
            recordedById: userId,
          })),
          skipDuplicates: true,
        });
      }
    }
    await this.audit.record(
      {
        userId,
        action: 'UPDATE',
        entity: 'AttendanceSession',
        entityId: session.id,
        changes: {
          diff: {
            status: { from: AttendanceSessionStatus.OPEN, to: AttendanceSessionStatus.CLOSED },
          },
          absent,
          ...(excusedCount > 0 && { excused: excusedCount }),
          ...(automatic && { automatic: true }),
          // Everyone the closing marked: not marked before, Absent or Excused now.
          rows: auditRows(
            unmarked.map((m) =>
              auditRow(memberRowName(m), null, {
                status: excused.has(m.id) ? AttendanceStatus.EXCUSED : AttendanceStatus.ABSENT,
                note: excused.get(m.id) ?? null,
              }),
            ),
          ),
        },
      },
      tx,
    );
  }

  async reopen(id: number, userId: number, scope: DepartmentScope, access: DayAccess = 'any') {
    assertDay(addisDateIso((await this.findRow(id, scope)).startsAt), access);
    await this.prisma.attendanceSession.update({
      where: { id },
      // Reopened to correct it: it stays open until someone closes it again.
      data: { status: AttendanceSessionStatus.OPEN, closedAt: null, autoClose: false },
    });
    await this.audit.record({
      userId,
      action: 'UPDATE',
      entity: 'AttendanceSession',
      entityId: id,
      changes: {
        diff: {
          status: { from: AttendanceSessionStatus.CLOSED, to: AttendanceSessionStatus.OPEN },
        },
      },
    });
    return this.findOne(id, scope);
  }

  // ── Roster & recording ───────────────────────────────────────────────────

  /**
   * Everyone expected (the live roster while open; the recorded snapshot once
   * closed) plus anyone recorded who is not on it (visitors), with their mark.
   */
  async roster(id: number, scope: DepartmentScope) {
    const session = await this.findRow(id, scope);
    const [records, rosterMembers] = await Promise.all([
      this.prisma.attendanceRecord.findMany({
        where: { sessionId: id },
        select: {
          id: true,
          status: true,
          checkedInAt: true,
          method: true,
          note: true,
          inRoster: true,
          vestmentTakenAt: true,
          vestmentReturnedAt: true,
          member: { select: MEMBER_SUMMARY },
        },
      }),
      session.status === AttendanceSessionStatus.OPEN
        ? this.prisma.member.findMany({ where: rosterWhere(session), select: MEMBER_SUMMARY })
        : Promise.resolve([] as MemberRow[]),
    ]);
    const covers = await this.coverMap(session);
    const byMember = new Map(records.map((r) => [r.member.id, r]));
    const rows = rosterMembers.map((m) => {
      const r = byMember.get(m.id);
      byMember.delete(m.id);
      return {
        member: toSummary(m),
        inRoster: true,
        record: r ? recordView(r) : null,
        permission: coverView(covers.get(m.id)),
      };
    });
    for (const r of byMember.values()) {
      rows.push({
        member: toSummary(r.member),
        inRoster: r.inRoster,
        record: recordView(r),
        permission: coverView(covers.get(r.member.id)),
      });
    }
    return rows.sort(
      (a, b) =>
        Number(b.inRoster) - Number(a.inRoster) ||
        a.member.firstName.localeCompare(b.member.firstName) ||
        a.member.fatherName.localeCompare(b.member.fatherName),
    );
  }

  /**
   * A QR scan (or typed / USB-scanner ID): marks Present, or Late after the
   * grace period. Scanning someone already marked present changes nothing.
   */
  async scan(
    id: number,
    code: string,
    userId: number,
    scope: DepartmentScope,
    access: DayAccess = 'any',
  ) {
    const session = await this.openSession(id, scope);
    assertDay(addisDateIso(session.startsAt), access);
    const member = await this.memberByCode(code);
    // Only the session's own people are recorded by scanning; anyone else is just reported.
    if (!(await this.isInRoster(session, member.id))) {
      return { member: toSummary(member), record: null, alreadyRecorded: false, inRoster: false };
    }
    return { member: toSummary(member), ...(await this.checkIn(session, member, userId)) };
  }

  /** Sessions a scanner at the door records into: every session of today still open. */
  private async runningRows(scope: DepartmentScope) {
    await this.closeOverdue();
    const today = addisDateTime(todayIso(), '00:00');
    return this.prisma.attendanceSession.findMany({
      where: {
        ...sessionScopeWhere(scope),
        status: AttendanceSessionStatus.OPEN,
        startsAt: { gte: today, lt: new Date(today.getTime() + 86_400_000) },
      },
      include: SESSION_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** The sessions one scanner covers (today's open ones), with their counts. */
  async runningSessions(scope: DepartmentScope) {
    return Promise.all((await this.runningRows(scope)).map((s) => this.withCounts(s)));
  }

  /**
   * One scanner for every session open today: the member is recorded in each
   * session whose class or group they belong to, so nobody has to pick the
   * class first. Someone in none of them is only reported.
   */
  async scanAny(code: string, userId: number, scope: DepartmentScope) {
    const sessions = await this.runningRows(scope);
    const member = await this.memberByCode(code);
    const marks = [];
    for (const session of sessions) {
      if (!(await this.isInRoster(session, member.id))) continue;
      marks.push({
        session: {
          id: session.id,
          title: session.title,
          kind: session.kind,
          startsAt: session.startsAt,
          endsAt: session.endsAt,
        },
        ...(await this.checkIn(session, member, userId)),
      });
    }
    return { member: toSummary(member), marks, running: sessions.length };
  }

  private async memberByCode(code: string) {
    const memberCode = normalizeMemberCode(code);
    const member = await this.prisma.member.findFirst({
      where: { memberCode, deletedAt: null },
      select: MEMBER_SUMMARY,
    });
    if (!member) {
      throw new NotFoundException({
        message: `No member with ID ${memberCode}`,
        code: 'unknownMember',
        memberCode,
      });
    }
    return member;
  }

  /** Records a scanned roster member (once: a second scan keeps the first check-in). */
  private async checkIn(
    session: SessionRow,
    member: { id: number } & Parameters<typeof memberRowName>[0],
    userId: number,
  ) {
    const memberId = member.id;
    const existing = await this.prisma.attendanceRecord.findUnique({
      where: { sessionId_memberId: { sessionId: session.id, memberId } },
    });
    if (
      existing &&
      (existing.status === AttendanceStatus.PRESENT || existing.status === AttendanceStatus.LATE)
    ) {
      return { record: recordView(existing), alreadyRecorded: true, inRoster: existing.inRoster };
    }
    const now = new Date();
    // Present, Late after the grace period, Absent past the cut-off — each moved later by
    // the member's late permission, if any. OTHER sessions only record Present.
    const graceMinutes =
      (await this.coverMap(session, [memberId])).get(memberId)?.graceMinutes ?? 0;
    const status = isRegular(session.kind)
      ? statusForCheckIn(session.startsAt, session.lateAfterMinutes, now, {
          absentAfterMinutes: session.absentAfterMinutes,
          graceMinutes,
        })
      : AttendanceStatus.PRESENT;
    const record = await this.prisma.attendanceRecord.upsert({
      where: { sessionId_memberId: { sessionId: session.id, memberId } },
      create: {
        sessionId: session.id,
        memberId,
        status,
        checkedInAt: now,
        method: AttendanceMethod.QR,
        inRoster: true,
        recordedById: userId,
      },
      update: {
        status,
        checkedInAt: now,
        method: AttendanceMethod.QR,
        note: null,
        recordedById: userId,
      },
    });
    await this.auditMarks(
      session.id,
      userId,
      [auditRow(memberRowName(member), markAudit(existing), markAudit(record))],
      { scanned: true },
    );
    return { record: recordView(record), alreadyRecorded: false, inRoster: true };
  }

  /** One audit entry for the session: each member's mark before and after. */
  private async auditMarks(
    sessionId: number,
    userId: number | null,
    rows: (AuditRow | null)[],
    extra: Record<string, Prisma.InputJsonValue> = {},
    tx?: Prisma.TransactionClient,
  ) {
    const list = auditRows(rows);
    if (list.length === 0 && Object.keys(extra).length === 0) return;
    await this.audit.record(
      {
        userId,
        action: 'UPDATE',
        entity: 'AttendanceSession',
        entityId: sessionId,
        changes: { ...extra, ...(list.length > 0 && { rows: list }) },
      },
      tx,
    );
  }

  /** Manual mark from the roster checklist. */
  async mark(
    id: number,
    memberId: number,
    dto: MarkDto,
    userId: number,
    scope: DepartmentScope,
    access: DayAccess = 'any',
  ) {
    const session = await this.openSession(id, scope);
    assertDay(addisDateIso(session.startsAt), access);
    if (!isRegular(session.kind) && dto.status !== AttendanceStatus.PRESENT) {
      throw new ValidationFailedException([
        { field: 'status', messages: ['Gatherings and events only record who was present'] },
      ]);
    }
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, deletedAt: null },
      select: AUDIT_MEMBER,
    });
    if (!member) throw new NotFoundException(`Member ${memberId} not found`);
    const inRoster = await this.isInRoster(session, memberId);
    const before = await this.prisma.attendanceRecord.findUnique({
      where: { sessionId_memberId: { sessionId: id, memberId } },
    });
    const record = await this.prisma.attendanceRecord.upsert({
      where: { sessionId_memberId: { sessionId: id, memberId } },
      create: {
        sessionId: id,
        memberId,
        status: dto.status,
        method: AttendanceMethod.MANUAL,
        note: dto.note ?? null,
        inRoster,
        recordedById: userId,
      },
      // A scanned check-in time is kept if the status is only being corrected (e.g. Present → Late).
      update: { status: dto.status, note: dto.note ?? null, recordedById: userId },
    });
    await this.auditMarks(id, userId, [
      auditRow(memberRowName(member), markAudit(before), markAudit(record)),
    ]);
    return recordView(record);
  }

  async unmark(
    id: number,
    memberId: number,
    scope: DepartmentScope,
    access: DayAccess = 'any',
    userId: number | null = null,
  ): Promise<void> {
    assertDay(addisDateIso((await this.openSession(id, scope)).startsAt), access);
    // Clearing the mark would lose the note that they still have a vestment.
    const out = await this.prisma.attendanceRecord.count({
      where: { sessionId: id, memberId, vestmentTakenAt: { not: null }, vestmentReturnedAt: null },
    });
    if (out > 0) {
      throw new ValidationFailedException([
        { field: 'status', messages: ['attendance.vestments.returnFirst'] },
      ]);
    }
    const before = await this.prisma.attendanceRecord.findUnique({
      where: { sessionId_memberId: { sessionId: id, memberId } },
      include: { member: { select: AUDIT_MEMBER } },
    });
    await this.prisma.attendanceRecord.deleteMany({ where: { sessionId: id, memberId } });
    if (before) {
      await this.auditMarks(id, userId, [
        auditRow(memberRowName(before.member), markAudit(before), null),
      ]);
    }
  }

  /**
   * ልብሰ ስብሐት for one member: taken (they must be marked present or late),
   * returned, or cleared. Works on closed sessions too, since a vestment can
   * come back after the session ends.
   */
  async setVestment(
    id: number,
    memberId: number,
    state: 'NONE' | 'TAKEN' | 'RETURNED',
    userId: number,
    scope: DepartmentScope,
  ) {
    const session = await this.findRow(id, scope);
    if (!session.vestments) {
      throw new ValidationFailedException([
        { field: 'state', messages: ['attendance.vestments.notThisSession'] },
      ]);
    }
    const record = await this.prisma.attendanceRecord.findUnique({
      where: { sessionId_memberId: { sessionId: id, memberId } },
      include: { member: { select: AUDIT_MEMBER } },
    });
    const attended =
      record?.status === AttendanceStatus.PRESENT || record?.status === AttendanceStatus.LATE;
    if (!record || (state === 'TAKEN' && !attended)) {
      throw new ValidationFailedException([
        { field: 'state', messages: ['attendance.vestments.markFirst'] },
      ]);
    }
    if (state === 'RETURNED' && !record.vestmentTakenAt) {
      throw new ValidationFailedException([
        { field: 'state', messages: ['attendance.vestments.notTaken'] },
      ]);
    }
    const now = new Date();
    const data: Prisma.AttendanceRecordUpdateInput =
      state === 'NONE'
        ? {
            vestmentTakenAt: null,
            vestmentTakenById: null,
            vestmentReturnedAt: null,
            vestmentReturnedById: null,
          }
        : state === 'TAKEN'
          ? {
              vestmentTakenAt: record.vestmentTakenAt ?? now,
              vestmentTakenById: record.vestmentTakenAt ? record.vestmentTakenById : userId,
              vestmentReturnedAt: null,
              vestmentReturnedById: null,
            }
          : { vestmentReturnedAt: now, vestmentReturnedById: userId };
    const updated = await this.prisma.attendanceRecord.update({ where: { id: record.id }, data });
    await this.auditMarks(id, userId, [
      auditRow(memberRowName(record.member), markAudit(record), markAudit(updated)),
    ]);
    return recordView(updated);
  }

  /** Mezmur class, service-group and other sessions hand out vestments unless told otherwise. */
  private async vestmentsByDefault(kind: AttendanceSessionKind, classGradeId?: number | null) {
    if (kind !== AttendanceSessionKind.CLASS) return true;
    if (!classGradeId) return false;
    const grade = await this.prisma.classGrade.findUnique({
      where: { id: classGradeId },
      select: { classType: { select: { code: true } } },
    });
    return grade?.classType.code === 'MEZMUR';
  }

  // ── Reports ──────────────────────────────────────────────────────────────

  /** One member's attendance in a period: counts, rate, total time attended and every session. */
  async memberSummary(memberId: number, scope: DepartmentScope, from?: string, to?: string) {
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, deletedAt: null, ...memberScopeWhere(scope) },
      select: { id: true },
    });
    if (!member) throw new NotFoundException(`Member ${memberId} not found`);
    const DEPT = { select: { id: true, nameEn: true, nameAm: true } } as const;
    const records = await this.prisma.attendanceRecord.findMany({
      where: { memberId, session: { ...rangeWhere(from, to), ...sessionScopeWhere(scope) } },
      select: {
        status: true,
        checkedInAt: true,
        note: true,
        session: {
          select: {
            id: true,
            kind: true,
            title: true,
            startsAt: true,
            endsAt: true,
            lateAfterMinutes: true,
            // The department that runs the session: the class's department, or the organiser (null = office).
            classGrade: { select: { classType: { select: { department: DEPT } } } },
            serviceGroup: {
              select: { classGrade: { select: { classType: { select: { department: DEPT } } } } },
            },
            organiser: DEPT,
          },
        },
      },
      orderBy: { session: { startsAt: 'desc' } },
    });
    type Dept = { id: number; nameEn: string; nameAm: string } | null;
    const runDepartment = (s: (typeof records)[number]['session']): Dept =>
      s.classGrade?.classType.department ??
      s.serviceGroup?.classGrade?.classType.department ??
      s.organiser ??
      null;

    const counts = emptyCounts();
    let minutes = 0;
    const byDept = new Map<
      number,
      {
        department: Dept;
        counts: ReturnType<typeof emptyCounts>;
        minutes: number;
        sessions: number;
      }
    >();
    for (const r of records) {
      addCount(counts, r.status);
      const attended = minutesAttended(r, r.session);
      minutes += attended;
      const department = runDepartment(r.session);
      const entry = byDept.get(department?.id ?? 0) ?? {
        department,
        counts: emptyCounts(),
        minutes: 0,
        sessions: 0,
      };
      addCount(entry.counts, r.status);
      entry.minutes += attended;
      entry.sessions += 1;
      byDept.set(department?.id ?? 0, entry);
    }
    return {
      ...counts,
      sessions: records.length,
      rate: attendanceRate(counts),
      minutesAttended: minutes,
      /** The member's attendance per running department, busiest first. */
      byDepartment: [...byDept.values()]
        .sort((a, b) => b.sessions - a.sessions)
        .map((d) => ({
          department: d.department,
          sessions: d.sessions,
          ...d.counts,
          rate: attendanceRate(d.counts),
          minutesAttended: d.minutes,
        })),
      // Every session in the period, newest first (a member has at most a few hundred a year).
      records: records.map((r) => ({
        sessionId: r.session.id,
        kind: r.session.kind,
        title: r.session.title,
        startsAt: r.session.startsAt,
        endsAt: r.session.endsAt,
        department: runDepartment(r.session),
        status: r.status,
        checkedInAt: r.checkedInAt,
        note: r.note,
        minutes: minutesAttended(r, r.session),
      })),
    };
  }

  /**
   * Members whose attendance rate is below the threshold over closed
   * sessions in the period (open sessions are incomplete, so excluded).
   */
  async lowAttendance(q: ReportQueryDto, scope: DepartmentScope) {
    const to = q.to ?? todayIso();
    const from = q.from ?? todayIso(new Date(dateOnly(to).getTime() - 90 * 86_400_000));
    const sessionWhere: Prisma.AttendanceSessionWhereInput = {
      ...rangeWhere(from, to),
      ...sessionScopeWhere(scope),
      status: AttendanceSessionStatus.CLOSED,
      // Only regular sessions have absences, so only they say anything about attendance rates.
      kind: q.kind && isRegular(q.kind) ? q.kind : { not: AttendanceSessionKind.OTHER },
      ...(q.classGradeId && { classGradeId: q.classGradeId }),
      ...(q.classTypeId && !q.classGradeId && { classGrade: { classTypeId: q.classTypeId } }),
      ...(q.serviceGroupGradeId && { serviceGroup: { classGradeId: q.serviceGroupGradeId } }),
      ...(q.departmentId && { departmentId: q.departmentId }),
      ...(q.serviceGroupId && { serviceGroupId: q.serviceGroupId }),
    };
    const records = await this.prisma.attendanceRecord.findMany({
      where: { session: sessionWhere, member: { deletedAt: null } },
      select: {
        sessionId: true,
        memberId: true,
        status: true,
        checkedInAt: true,
        session: { select: { startsAt: true, endsAt: true, lateAfterMinutes: true } },
      },
    });
    const points = await this.recordPoints(records);
    const perMember = new Map<
      number,
      { counts: StatusCounts; minutes: number; points: number; lastAttended: Date | null }
    >();
    records.forEach((r, i) => {
      const entry = perMember.get(r.memberId) ?? {
        counts: emptyCounts(),
        minutes: 0,
        points: 0,
        lastAttended: null,
      };
      addCount(entry.counts, r.status);
      entry.points += points[i]!;
      entry.minutes += minutesAttended(r, r.session);
      if (
        (r.status === AttendanceStatus.PRESENT || r.status === AttendanceStatus.LATE) &&
        (!entry.lastAttended || r.session.startsAt > entry.lastAttended)
      ) {
        entry.lastAttended = r.session.startsAt;
      }
      perMember.set(r.memberId, entry);
    });
    const flagged = [...perMember.entries()]
      .map(([memberId, e]) => ({
        memberId,
        ...e,
        rate: pointsRate(e.points, countedSessions(e.counts)),
      }))
      .filter(
        (e) =>
          e.rate !== null && e.rate < q.threshold && countedSessions(e.counts) >= q.minSessions,
      );
    const members = await this.prisma.member.findMany({
      where: { id: { in: flagged.map((f) => f.memberId) } },
      select: MEMBER_SUMMARY,
    });
    const byId = new Map(members.map((m) => [m.id, toSummary(m)]));
    const rows = flagged
      .map((f) => ({
        member: byId.get(f.memberId)!,
        ...f.counts,
        points: roundPoints(f.points),
        rate: f.rate!,
        minutesAttended: f.minutes,
        lastAttended: f.lastAttended,
      }))
      .filter((r) => r.member);
    rows.sort((a, b) =>
      q.sort === 'name' ? a.member.firstName.localeCompare(b.member.firstName) : a.rate - b.rate,
    );
    return { from, to, threshold: q.threshold, minSessions: q.minSessions, members: rows };
  }

  /**
   * Everyone marked at the chosen sessions (events), ranked by points, then
   * sessions attended (present or late), rate and time attended — members
   * who never came are at the bottom. Ties share a rank.
   */
  async topAttendance(q: TopAttendanceQueryDto, scope: DepartmentScope) {
    const ids = [...new Set(q.sessionIds)];
    const sessions = await this.prisma.attendanceSession.findMany({
      where: { id: { in: ids }, ...sessionScopeWhere(scope) },
      select: { id: true, kind: true, title: true, startsAt: true, endsAt: true, status: true },
      orderBy: { startsAt: 'asc' },
    });
    if (sessions.length !== ids.length) {
      throw new ForbiddenException('Some of these sessions are not ones you can see.');
    }
    const records = await this.prisma.attendanceRecord.findMany({
      where: { sessionId: { in: ids }, member: { deletedAt: null } },
      select: {
        sessionId: true,
        memberId: true,
        status: true,
        checkedInAt: true,
        session: { select: { startsAt: true, endsAt: true, lateAfterMinutes: true, kind: true } },
      },
    });
    const points = await this.recordPoints(records);
    // The kinds among the chosen sessions, in a fixed order, each with its session count.
    const kinds = KIND_ORDER.map((kind) => ({
      kind,
      sessions: sessions.filter((s) => s.kind === kind).length,
    })).filter((k) => k.sessions > 0);
    type Tally = { counts: StatusCounts; minutes: number; points: number };
    const tally = (): Tally => ({ counts: emptyCounts(), minutes: 0, points: 0 });
    const add = (t: Tally, r: (typeof records)[number], p: number) => {
      addCount(t.counts, r.status);
      t.minutes += minutesAttended(r, r.session);
      t.points += p;
    };
    const perMember = new Map<number, Tally & { byKind: Map<AttendanceSessionKind, Tally> }>();
    records.forEach((r, i) => {
      const entry = perMember.get(r.memberId) ?? { ...tally(), byKind: new Map() };
      add(entry, r, points[i]!);
      const part = entry.byKind.get(r.session.kind) ?? tally();
      add(part, r, points[i]!);
      entry.byKind.set(r.session.kind, part);
      perMember.set(r.memberId, entry);
    });
    const summarize = (t: Tally) => ({
      ...t.counts,
      attended: t.counts.present + t.counts.late,
      points: roundPoints(t.points),
      rate: pointsRate(t.points, countedSessions(t.counts)),
      minutesAttended: t.minutes,
    });
    const ranked = [...perMember.entries()]
      .map(([memberId, e]) => ({
        memberId,
        counts: e.counts,
        minutes: e.minutes,
        points: roundPoints(e.points),
        attended: e.counts.present + e.counts.late,
        rate: pointsRate(e.points, countedSessions(e.counts)),
        // One part per kind of the chosen sessions (zeros where the member has no mark).
        byKind: kinds.map((k) => ({
          kind: k.kind,
          sessions: k.sessions,
          ...summarize(e.byKind.get(k.kind) ?? tally()),
        })),
      }))
      .sort(
        (a, b) =>
          b.points - a.points ||
          b.attended - a.attended ||
          (b.rate ?? 0) - (a.rate ?? 0) ||
          b.minutes - a.minutes ||
          a.memberId - b.memberId,
      );
    const top = ranked.slice(0, q.limit);
    const members = await this.prisma.member.findMany({
      where: { id: { in: top.map((t) => t.memberId) } },
      select: MEMBER_SUMMARY,
    });
    const byId = new Map(members.map((m) => [m.id, toSummary(m)]));
    let rank = 0;
    let previous: (typeof top)[number] | null = null;
    const rows = top.map((t, i) => {
      const tied =
        previous &&
        previous.points === t.points &&
        previous.attended === t.attended &&
        previous.rate === t.rate &&
        previous.minutes === t.minutes;
      if (!tied) rank = i + 1;
      previous = t;
      return {
        rank,
        member: byId.get(t.memberId)!,
        attended: t.attended,
        ...t.counts,
        points: t.points,
        rate: t.rate,
        minutesAttended: t.minutes,
        byKind: t.byKind,
      };
    });
    return {
      sessions,
      totalSessions: sessions.length,
      kinds,
      attendees: ranked.length,
      members: rows,
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  /**
   * The points each record earns in the reports (see attendancePoints). A
   * time permission only changes the score of a check-in after the first 15
   * minutes, so only those are looked up against approved permissions.
   */
  private async recordPoints(
    records: {
      sessionId: number;
      memberId: number;
      status: AttendanceStatus;
      checkedInAt: Date | null;
      session: { startsAt: Date };
    }[],
  ): Promise<number[]> {
    const lateComers = new Map<number, number[]>();
    for (const r of records) {
      const late =
        r.checkedInAt && r.checkedInAt.getTime() - r.session.startsAt.getTime() > 15 * 60_000;
      if (!late || r.status === AttendanceStatus.ABSENT || r.status === AttendanceStatus.EXCUSED) {
        continue;
      }
      lateComers.set(r.sessionId, [...(lateComers.get(r.sessionId) ?? []), r.memberId]);
    }
    const permitted = new Set<string>();
    if (lateComers.size > 0) {
      const sessions = await this.prisma.attendanceSession.findMany({
        where: { id: { in: [...lateComers.keys()] } },
        include: SESSION_INCLUDE,
      });
      await Promise.all(
        sessions.map(async (session) => {
          const covers = await this.coverMap(session, lateComers.get(session.id));
          for (const [memberId, cover] of covers) {
            if (cover.graceMinutes > 0) permitted.add(`${session.id}:${memberId}`);
          }
        }),
      );
    }
    return records.map((r) =>
      attendancePoints(r, r.session, permitted.has(`${r.sessionId}:${r.memberId}`)),
    );
  }

  /** Loads a session the actor may work on; other departments' sessions are 403. */
  private async findRow(id: number, scope: DepartmentScope): Promise<SessionRow> {
    await this.closeOverdue();
    const session = await this.prisma.attendanceSession.findUnique({
      where: { id },
      include: SESSION_INCLUDE,
    });
    if (!session) throw new NotFoundException(`Attendance session ${id} not found`);
    assertInScope(scope, ownerDepartmentId(session), 'This session belongs to another department.');
    return session;
  }

  private async openSession(id: number, scope: DepartmentScope) {
    const session = await this.findRow(id, scope);
    if (session.status !== AttendanceSessionStatus.OPEN) {
      throw new ConflictException({
        message: 'This session is closed. Reopen it to change attendance.',
        code: 'sessionClosed',
      });
    }
    return session;
  }

  private async isInRoster(session: Audience, memberId: number): Promise<boolean> {
    return (
      (await this.prisma.member.count({ where: { id: memberId, ...rosterWhere(session) } })) > 0
    );
  }

  /** Session + roster size + counts per status (closed sessions count their snapshot). */
  private async withCounts(session: SessionRow) {
    const open = session.status === AttendanceSessionStatus.OPEN;
    const [grouped, rosterSize, unmarked, vestmentsTaken, vestmentsOut] = await Promise.all([
      this.prisma.attendanceRecord.groupBy({
        by: ['status'],
        where: { sessionId: session.id },
        _count: { _all: true },
      }),
      open
        ? this.prisma.member.count({ where: rosterWhere(session) })
        : this.prisma.attendanceRecord.count({ where: { sessionId: session.id, inRoster: true } }),
      // Roster members with no mark yet. Visitors (not on the roster) never reduce this.
      open
        ? this.prisma.member.count({
            where: { ...rosterWhere(session), attendance: { none: { sessionId: session.id } } },
          })
        : Promise.resolve(0),
      session.vestments
        ? this.prisma.attendanceRecord.count({
            where: { sessionId: session.id, vestmentTakenAt: { not: null } },
          })
        : Promise.resolve(0),
      session.vestments
        ? this.prisma.attendanceRecord.count({
            where: {
              sessionId: session.id,
              vestmentTakenAt: { not: null },
              vestmentReturnedAt: null,
            },
          })
        : Promise.resolve(0),
    ]);
    const counts = emptyCounts();
    for (const g of grouped) addCount(counts, g.status, g._count._all);
    return {
      ...session,
      ownerDepartmentId: ownerDepartmentId(session),
      closesAt: open && session.autoClose ? await this.closingTime(session) : null,
      rosterSize,
      counts,
      unmarked,
      rate: attendanceRate(counts),
      // ልብሰ ስብሐት taken at this session, and how many are still out.
      vestmentCounts: session.vestments ? { taken: vestmentsTaken, out: vestmentsOut } : null,
    };
  }

  /** ownerDepartmentId() for a session that is about to be created or changed. */
  private async ownerOf(
    kind: AttendanceSessionKind,
    s: { classGradeId?: number | null; serviceGroupId?: number | null; organiserId: number | null },
  ): Promise<number | null> {
    if (kind === AttendanceSessionKind.OTHER) return s.organiserId;
    const gradeId =
      kind === AttendanceSessionKind.CLASS
        ? s.classGradeId
        : s.serviceGroupId
          ? (await this.prisma.serviceGroup.findUnique({ where: { id: s.serviceGroupId } }))
              ?.classGradeId
          : null;
    if (!gradeId) return null;
    const grade = await this.prisma.classGrade.findUnique({
      where: { id: gradeId },
      select: { classType: { select: { departmentId: true } } },
    });
    return grade?.classType.departmentId ?? null;
  }

  /** toSessionData for the Excel import: same validation and department rules. */
  prepareSessionData(
    dto: Omit<CreateSessionDto, 'kind'>,
    kind: AttendanceSessionKind,
    scope: DepartmentScope,
  ) {
    return this.toSessionData(dto, kind, scope);
  }

  /** Validates a session's audience and times and turns them into columns. */
  private async toSessionData(
    dto: Omit<CreateSessionDto, 'kind'>,
    kind: AttendanceSessionKind,
    scope: DepartmentScope,
    excludeId: number | null = null,
  ): Promise<
    Prisma.AttendanceSessionUncheckedCreateInput & Prisma.AttendanceSessionUncheckedUpdateInput
  > {
    const errors: { field: string; messages: string[] }[] = [];
    const startsAt = addisDateTime(dto.date, dto.startTime);
    const endsAt = addisDateTime(dto.date, dto.endTime);
    if (endsAt <= startsAt)
      errors.push({ field: 'endTime', messages: ['endTime must be after startTime'] });
    const absentAfterMinutes = isRegular(kind) ? (dto.absentAfterMinutes ?? null) : null;
    if (absentAfterMinutes !== null && absentAfterMinutes <= (dto.lateAfterMinutes ?? 15)) {
      errors.push({ field: 'absentAfterMinutes', messages: ['attendance.absentAfterLate'] });
    }
    if (kind === AttendanceSessionKind.CLASS && !dto.classGradeId) {
      errors.push({ field: 'classGradeId', messages: ['A class session needs a class grade'] });
    }
    if (kind === AttendanceSessionKind.SERVICE_GROUP && !dto.serviceGroupId) {
      errors.push({
        field: 'serviceGroupId',
        messages: ['A service session needs a service group'],
      });
    }
    // The extra groups must be real groups of the same grade and term as the main one.
    const extraGroupIds = [...new Set(dto.extraServiceGroupIds ?? [])].filter(
      (gid) => gid !== dto.serviceGroupId,
    );
    if (dto.serviceGroupId && kind === AttendanceSessionKind.SERVICE_GROUP) {
      const groups = await this.prisma.serviceGroup.findMany({
        where: { id: { in: [dto.serviceGroupId, ...extraGroupIds] } },
        select: { id: true, termId: true, classGradeId: true },
      });
      const main = groups.find((g) => g.id === dto.serviceGroupId);
      if (!main) {
        errors.push({ field: 'serviceGroupId', messages: ['Unknown service group'] });
      } else if (
        groups.length !== extraGroupIds.length + 1 ||
        groups.some((g) => g.termId !== main.termId || g.classGradeId !== main.classGradeId)
      ) {
        errors.push({
          field: 'serviceGroupId',
          messages: ['The groups must all be of the same grade'],
        });
      }
    }
    if (
      dto.classGradeId &&
      !(await this.prisma.classGrade.count({ where: { id: dto.classGradeId } }))
    ) {
      errors.push({ field: 'classGradeId', messages: ['Unknown class grade'] });
    }
    if (
      dto.departmentId &&
      !(await this.prisma.department.count({ where: { id: dto.departmentId } }))
    ) {
      errors.push({ field: 'departmentId', messages: ['Unknown department'] });
    }
    // OTHER sessions are run by a department (null = the office). A department-scoped user
    // with a single department doesn't have to say which.
    const organiserId =
      kind !== AttendanceSessionKind.OTHER
        ? null
        : (dto.organiserId ?? (scope?.length === 1 ? scope[0]! : null));
    if (organiserId && !(await this.prisma.department.count({ where: { id: organiserId } }))) {
      errors.push({ field: 'organiserId', messages: ['Unknown department'] });
    }
    if (errors.length > 0) throw new ValidationFailedException(errors);
    const isGroup = kind === AttendanceSessionKind.SERVICE_GROUP;
    if (scope !== null) {
      const owner = await this.ownerOf(kind, {
        classGradeId: dto.classGradeId,
        serviceGroupId: dto.serviceGroupId,
        organiserId,
      });
      assertInScope(scope, owner, 'You can only run attendance for your own department.');
    }
    // One class or group can't have two sessions at the same time (nor two
    // gatherings with the same title): scans would land in either.
    const twin = await this.prisma.attendanceSession.findFirst({
      where: {
        kind,
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
        ...(excludeId !== null && { id: { not: excludeId } }),
        ...(kind === AttendanceSessionKind.CLASS && { classGradeId: dto.classGradeId }),
        ...(kind === AttendanceSessionKind.SERVICE_GROUP && {
          serviceGroupId: { in: [dto.serviceGroupId ?? 0, ...extraGroupIds] },
        }),
        ...(kind === AttendanceSessionKind.OTHER && { title: dto.title }),
      },
      select: { title: true },
    });
    if (twin) {
      throw new ValidationFailedException([
        {
          field: 'startTime',
          // Key + params: the web app shows it translated.
          messages: [`attendance.overlap|${JSON.stringify({ title: twin.title })}`],
        },
      ]);
    }
    return {
      kind,
      title: dto.title,
      startsAt,
      endsAt,
      lateAfterMinutes: dto.lateAfterMinutes ?? 15,
      absentAfterMinutes,
      // Only the audience that fits the kind is kept: CLASS → grade,
      // SERVICE_GROUP → the group alone, OTHER → any optional filters.
      classGradeId: isGroup ? null : (dto.classGradeId ?? null),
      departmentId: kind === AttendanceSessionKind.OTHER ? (dto.departmentId ?? null) : null,
      serviceGroupId: isGroup ? (dto.serviceGroupId ?? null) : null,
      extraServiceGroupIds: isGroup && extraGroupIds.length > 0 ? extraGroupIds : Prisma.DbNull,
      organiserId,
      location: dto.location ?? null,
      notes: dto.notes ?? null,
      vestments: dto.vestments ?? (await this.vestmentsByDefault(kind, dto.classGradeId)),
    };
  }
}

/** A roster member's permission for the session, for the badge on their row. */
function coverView(c: SessionCover | undefined) {
  if (!c) return null;
  return {
    graceMinutes: c.graceMinutes > 0 ? c.graceMinutes : null,
    excuse: c.excuse,
    leaveEarly: c.leaveEarly,
  };
}

function recordView(r: {
  id: number;
  status: AttendanceStatus;
  checkedInAt: Date | null;
  method: AttendanceMethod;
  note: string | null;
  inRoster: boolean;
  vestmentTakenAt?: Date | null;
  vestmentReturnedAt?: Date | null;
}) {
  const { id, status, checkedInAt, method, note, inRoster } = r;
  return {
    id,
    status,
    checkedInAt,
    method,
    note,
    inRoster,
    vestmentTakenAt: r.vestmentTakenAt ?? null,
    vestmentReturnedAt: r.vestmentReturnedAt ?? null,
  };
}

function rangeWhere(from?: string, to?: string): Prisma.AttendanceSessionWhereInput {
  if (!from && !to) return {};
  return {
    startsAt: {
      ...(from && { gte: addisDateTime(from, '00:00') }),
      ...(to && { lt: new Date(addisDateTime(to, '00:00').getTime() + 86_400_000) }),
    },
  };
}

const addisParts = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString();
export const addisDateIso = (d: Date) => addisParts(d).slice(0, 10);

/**
 * Which days a user may create or change attendance for (Addis Ababa date):
 * attendance takers only today; attendance admins up to the 5th day after a
 * session; department heads, the ፅህፈት ቤት and office administrators any day.
 */
export type DayAccess = 'today' | 'recent' | 'any';

export function dayAccess(user: AuthenticatedUser): DayAccess {
  if (!user.permissions.includes(PERMISSIONS.ATTENDANCE_ANY_DAY)) return 'today';
  return user.departmentIds === null ||
    user.inOffice ||
    user.permissions.includes(PERMISSIONS.ATTENDANCE_OVERRIDE)
    ? 'any'
    : 'recent';
}

export function assertDay(date: string, access: DayAccess): void {
  if (access === 'today' && date !== todayIso()) {
    throw new ForbiddenException({
      message: "You can only work on today's attendance. A department admin can change other days.",
      code: 'notToday',
    });
  }
  if (access === 'recent' && !withinEditWindow(date)) {
    throw new ForbiddenException({
      message:
        'This attendance closed for changes 5 days after its day. A department head, the ፅህፈት ቤት or an office administrator can still change it.',
      code: 'attendanceClosed',
    });
  }
}
const addisTime = (d: Date) => addisParts(d).slice(11, 16);

/** Sessions that count towards a points rate: every mark (a session with no record does not). */
const countedSessions = (c: StatusCounts) => c.present + c.late + c.absent + c.excused;

/** Points to two decimals, so sums of 0.6 and 0.25 read cleanly. */
const roundPoints = (n: number) => Math.round(n * 100) / 100;

/** The order kinds of session are reported in: classes, service groups, then other gatherings. */
const KIND_ORDER = [
  AttendanceSessionKind.CLASS,
  AttendanceSessionKind.SERVICE_GROUP,
  AttendanceSessionKind.OTHER,
] as const;
