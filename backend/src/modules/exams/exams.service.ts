import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  assertInScope,
  type DepartmentScope,
  inScope,
} from '../../common/auth/department-scope.js';
import { ValidationFailedException } from '../../common/filters/all-exceptions.filter.js';
import {
  AUDIT_MEMBER,
  auditDiff,
  auditRow,
  auditRows,
  auditSnapshot,
  memberRowName,
} from '../../common/utils/audit-diff.js';
import { editableUntil, withinEditWindow } from '../../common/auth/edit-window.js';
import { PERMISSIONS } from '../../common/auth/permissions.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { dateOnly, todayIso } from '../../common/utils/dates.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  AddCandidatesDto,
  CreateExamDto,
  CreateExamGroupDto,
  ExamPartDto,
  QueryExamsDto,
  SetExamGroupMarksDto,
  SetExamMarksDto,
  SetExamPartsDto,
  UpdateExamDto,
  UpdateExamGroupDto,
} from './dto/exam.dto.js';

const ENTITY = 'Exam';
const OWN_DEPARTMENT = 'You can only manage the exams of the classes your department runs.';
const CLOSED =
  'This exam closed for changes 5 days after its date. A department head, the ፅህፈት ቤት or an office administrator can still change it.';

/** The exam's day: when it is held, or when it was created if it has no date. */
const examDay = (exam: { heldOn: Date | null; createdAt: Date }) =>
  exam.heldOn ? exam.heldOn.toISOString().slice(0, 10) : todayIso(exam.createdAt);

/** Department heads, the ፅህፈት ቤት and office administrators change any exam at any time. */
const oversees = (actor: AuthenticatedUser) =>
  actor.departmentIds === null ||
  actor.inOffice ||
  actor.permissions.includes(PERMISSIONS.EXAMS_OVERRIDE);

const MEMBER_NAME = {
  id: true,
  memberCode: true,
  firstName: true,
  fatherName: true,
  grandfatherName: true,
  christianName: true,
  photoPath: true,
  updatedAt: true,
} satisfies Prisma.MemberSelect;

type MemberRow = Prisma.MemberGetPayload<{ select: typeof MEMBER_NAME }>;
const toMember = ({ photoPath, ...m }: MemberRow) => ({ ...m, hasPhoto: photoPath !== null });

const EXAM_SELECT = {
  id: true,
  classTypeId: true,
  classGradeId: true,
  nameAm: true,
  nameEn: true,
  description: true,
  heldOn: true,
  passMark: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  classType: {
    select: {
      id: true,
      nameAm: true,
      nameEn: true,
      departmentId: true,
      department: { select: { id: true, nameAm: true, nameEn: true } },
    },
  },
  classGrade: { select: { id: true, nameAm: true, nameEn: true, shortLabel: true } },
  parts: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, weight: true, sortOrder: true },
  },
  _count: { select: { candidates: true } },
} satisfies Prisma.ExamSelect;

type ExamRow = Prisma.ExamGetPayload<{ select: typeof EXAM_SELECT }>;

const round2 = (n: number) => Math.round(n * 100) / 100;

const toExam = ({ _count, parts, classType: { department, ...classType }, ...e }: ExamRow) => {
  const outParts = parts.map((p) => ({ ...p, weight: Number(p.weight) }));
  return {
    ...e,
    classType,
    /** The department that runs the class, and so manages the exam. */
    department,
    departmentId: classType.departmentId,
    parts: outParts,
    totalWeight: round2(outParts.reduce((sum, p) => sum + p.weight, 0)),
    candidateCount: _count.candidates,
  };
};

/**
 * A class's own exams and assessments outside its courses (e.g. the Mezmur
 * class's St. John wereb assessment): free parts with weights, candidates
 * from the class's levels, and a mark per candidate per part. A department's
 * exam takers and heads manage the exams of the classes their departments run;
 * exam takers until the 5th day after the exam, heads, the ፅህፈት ቤት and
 * office administrators at any time.
 */
@Injectable()
export class ExamsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Exams the actor can see, newest first, with how far marking has got. */
  async list(q: QueryExamsDto, actor: AuthenticatedUser) {
    const scope = actor.departmentIds;
    const search = q.search?.trim();
    const exams = await this.prisma.exam.findMany({
      where: {
        ...(scope !== null && { classType: { departmentId: { in: scope } } }),
        ...(q.classTypeId && { classTypeId: q.classTypeId }),
        ...(search && {
          OR: [{ nameAm: { contains: search } }, { nameEn: { contains: search } }],
        }),
      },
      orderBy: [{ heldOn: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }],
      select: EXAM_SELECT,
    });
    const progress = await this.progress(exams.map(toExam));
    return exams.map((row) => {
      const exam = toExam(row);
      return {
        ...exam,
        ...progress.get(exam.id),
        canManage: inScope(scope, exam.departmentId) && mayEdit(exam, actor),
        editableUntil: editableUntil(examDay(exam)),
      };
    });
  }

  async findOne(id: number, actor: AuthenticatedUser) {
    const row = await this.row(id, actor.departmentIds);
    const exam = toExam(row);
    return {
      ...exam,
      ...(await this.progress([exam])).get(exam.id),
      canManage: inScope(actor.departmentIds, exam.departmentId) && mayEdit(exam, actor),
      editableUntil: editableUntil(examDay(exam)),
    };
  }

  /**
   * Creates the exam and, as its first candidates, everyone now in the chosen
   * level (or in any level of the class when no level is chosen).
   */
  async create(dto: CreateExamDto, actor: AuthenticatedUser) {
    await this.assertClass(dto.classTypeId, dto.classGradeId ?? null, actor);
    const { parts, heldOn, classGradeId, ...fields } = dto;
    if (parts) this.assertParts(parts);
    const exam = await this.prisma.$transaction(async (tx) => {
      const created = await tx.exam.create({
        data: {
          ...fields,
          classGradeId: classGradeId ?? null,
          heldOn: heldOn ? dateOnly(heldOn) : null,
          createdById: actor.id,
          updatedById: actor.id,
          ...(parts && {
            parts: {
              create: parts.map((p, sortOrder) => ({ name: p.name, weight: p.weight, sortOrder })),
            },
          }),
        },
      });
      const members = await tx.member.findMany({
        where: {
          deletedAt: null,
          classEnrollments: {
            some: classGradeId ? { classGradeId } : { classTypeId: dto.classTypeId },
          },
        },
        select: { id: true },
      });
      await tx.examCandidate.createMany({
        data: members.map((m) => ({ examId: created.id, memberId: m.id, addedById: actor.id })),
        skipDuplicates: true,
      });
      return created;
    });
    await this.audit.record({
      userId: actor.id,
      action: 'CREATE',
      entity: ENTITY,
      entityId: exam.id,
      changes: {
        name: dto.nameAm,
        classTypeId: dto.classTypeId,
        classGradeId: classGradeId ?? null,
        after: auditSnapshot(exam),
      },
    });
    return this.findOne(exam.id, actor);
  }

  /** Changes the details. Moving it to another class or level keeps its candidates. */
  async update(id: number, dto: UpdateExamDto, actor: AuthenticatedUser) {
    const current = await this.owned(id, actor);
    if (dto.classTypeId !== undefined || dto.classGradeId !== undefined) {
      await this.assertClass(
        dto.classTypeId ?? current.classTypeId,
        dto.classGradeId !== undefined ? dto.classGradeId : current.classGradeId,
        actor,
      );
    }
    const { heldOn, ...fields } = dto;
    const updated = await this.prisma.exam.update({
      where: { id },
      data: {
        ...fields,
        // Changing the class drops a level that belongs to the old one.
        ...(dto.classTypeId !== undefined &&
          dto.classTypeId !== current.classTypeId &&
          dto.classGradeId === undefined && { classGradeId: null }),
        ...(heldOn !== undefined && { heldOn: heldOn ? dateOnly(heldOn) : null }),
        updatedById: actor.id,
      },
    });
    await this.audit.record({
      userId: actor.id,
      action: 'UPDATE',
      entity: ENTITY,
      entityId: id,
      changes: auditDiff(current, updated, dto),
    });
    return this.findOne(id, actor);
  }

  /** Removes the exam with its parts, candidates and marks. */
  async remove(id: number, actor: AuthenticatedUser): Promise<void> {
    const exam = await this.owned(id, actor);
    await this.prisma.exam.delete({ where: { id } });
    await this.audit.record({
      userId: actor.id,
      action: 'DELETE',
      entity: ENTITY,
      entityId: id,
      changes: { name: exam.nameAm, before: auditSnapshot(exam) },
    });
  }

  // ── Parts ────────────────────────────────────────────────────────────────

  /** Replaces the exam's parts (in order). A removed part loses its marks. */
  async setParts(id: number, dto: SetExamPartsDto, actor: AuthenticatedUser) {
    const exam = await this.owned(id, actor);
    this.assertParts(dto.parts);
    const existing = new Set(exam.parts.map((p) => p.id));
    if (dto.parts.some((p) => p.id !== undefined && !existing.has(p.id))) {
      throw new ValidationFailedException([{ field: 'parts', messages: ['Unknown part'] }]);
    }
    // Lowering a weight below marks already given would leave impossible marks.
    for (const p of dto.parts) {
      if (p.id === undefined) continue;
      const over = await this.prisma.examMark.count({
        where: { partId: p.id, score: { gt: p.weight } },
      });
      if (over > 0) {
        throw new ValidationFailedException([
          {
            field: 'parts',
            messages: [`exams.weightBelowMarks|${JSON.stringify({ name: p.name })}`],
          },
        ]);
      }
    }
    const keep = dto.parts.flatMap((p) => (p.id === undefined ? [] : [p.id]));
    await this.prisma.$transaction(async (tx) => {
      await tx.examPart.deleteMany({ where: { examId: id, id: { notIn: keep } } });
      for (const [sortOrder, p] of dto.parts.entries()) {
        if (p.id === undefined) {
          await tx.examPart.create({
            data: { examId: id, name: p.name, weight: p.weight, sortOrder },
          });
        } else {
          await tx.examPart.update({
            where: { id: p.id },
            data: { name: p.name, weight: p.weight, sortOrder },
          });
        }
      }
    });
    const now = await this.prisma.examPart.findMany({
      where: { examId: id },
      select: { id: true, name: true, weight: true },
    });
    const part = (p: { name: string; weight: unknown }) => ({
      name: p.name,
      weight: Number(p.weight),
    });
    const after = new Map(now.map((p) => [p.id, p]));
    const was = new Set(exam.parts.map((p) => p.id));
    await this.audit.record({
      userId: actor.id,
      action: 'UPDATE',
      entity: ENTITY,
      entityId: id,
      changes: {
        // Each part before and after; a removed part took its marks with it.
        rows: auditRows([
          ...exam.parts.map((p) => {
            const a = after.get(p.id);
            return auditRow(a?.name ?? p.name, part(p), a ? part(a) : null);
          }),
          ...now.filter((p) => !was.has(p.id)).map((p) => auditRow(p.name, null, part(p))),
        ]),
      },
    });
    return this.findOne(id, actor);
  }

  // ── Candidates and marks ─────────────────────────────────────────────────

  /**
   * The mark sheet: each candidate with their marks, total and result. The
   * result is given once the weights add up to 100 and every part is marked.
   */
  async sheet(id: number, actor: AuthenticatedUser) {
    const exam = await this.findOne(id, actor);
    const partIds = exam.parts.map((p) => p.id);
    const [candidates, marks, groupRows] = await this.prisma.$transaction([
      this.prisma.examCandidate.findMany({
        where: { examId: id, member: { deletedAt: null } },
        select: { groupId: true, member: { select: MEMBER_NAME } },
      }),
      this.prisma.examMark.findMany({
        where: { partId: { in: partIds } },
        select: { partId: true, memberId: true, score: true },
      }),
      this.prisma.examGroup.findMany({
        where: { examId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, createdAt: true, createdById: true },
      }),
    ]);
    const byMember = new Map<number, Record<number, number>>();
    for (const m of marks) {
      const row = byMember.get(m.memberId) ?? {};
      row[m.partId] = Number(m.score);
      byMember.set(m.memberId, row);
    }
    const rows = candidates
      .map(({ member, groupId }) => {
        const given = byMember.get(member.id) ?? {};
        return { member: toMember(member), groupId, marks: given, ...this.result(exam, given) };
      })
      .sort((a, b) =>
        `${a.member.firstName} ${a.member.fatherName}`.localeCompare(
          `${b.member.firstName} ${b.member.fatherName}`,
        ),
      );
    return { exam, candidates: rows, groups: await this.groups(groupRows, rows) };
  }

  /**
   * The exam's groups, numbered 1, 2, 3… in the order they were made, with who
   * made them. A group stays (even with nobody in it) until it is deleted.
   */
  private async groups(
    groups: { id: number; createdAt: Date; createdById: number | null }[],
    rows: { member: { id: number }; groupId: number | null }[],
  ) {
    const members = new Map<number, number[]>();
    for (const r of rows) {
      if (r.groupId !== null)
        members.set(r.groupId, [...(members.get(r.groupId) ?? []), r.member.id]);
    }
    const userIds = [...new Set(groups.map((g) => g.createdById).filter((u) => u !== null))];
    const users = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, fullName: true },
        })
      ).map((u) => [u.id, u.fullName]),
    );
    return groups.map((g, i) => ({
      id: g.id,
      number: i + 1,
      createdAt: g.createdAt,
      createdBy: g.createdById === null ? null : (users.get(g.createdById) ?? null),
      memberIds: members.get(g.id) ?? [],
    }));
  }

  /** Adds individual members, everyone in one of the class's levels, or the whole class. */
  async addCandidates(id: number, dto: AddCandidatesDto, actor: AuthenticatedUser) {
    const exam = await this.owned(id, actor);
    const ors: Prisma.MemberWhereInput[] = [];
    if (dto.memberIds?.length) ors.push({ id: { in: dto.memberIds } });
    if (dto.classGradeId) {
      const grade = await this.prisma.classGrade.findFirst({
        where: { id: dto.classGradeId, classTypeId: exam.classTypeId },
        select: { id: true },
      });
      if (!grade) {
        throw new ValidationFailedException([
          { field: 'classGradeId', messages: ['exams.levelOutsideClass'] },
        ]);
      }
      ors.push({ classEnrollments: { some: { classGradeId: dto.classGradeId } } });
    }
    if (dto.wholeClass) {
      ors.push({ classEnrollments: { some: { classTypeId: exam.classTypeId } } });
    }
    if (ors.length === 0) {
      throw new ValidationFailedException([
        { field: 'memberIds', messages: ['exams.chooseCandidates'] },
      ]);
    }
    const members = await this.prisma.member.findMany({
      where: { deletedAt: null, OR: ors },
      select: { id: true },
    });
    const before = await this.candidateState(
      exam,
      members.map((m) => m.id),
    );
    const { count } = await this.prisma.examCandidate.createMany({
      data: members.map((m) => ({ examId: id, memberId: m.id, addedById: actor.id })),
      skipDuplicates: true,
    });
    await this.auditCandidates(exam, actor, before, { candidatesAdded: count });
    return { added: count, ...(await this.sheet(id, actor)) };
  }

  /** Takes a member off the exam, with their marks in it. */
  async removeCandidate(id: number, memberId: number, actor: AuthenticatedUser) {
    const exam = await this.owned(id, actor);
    const before = await this.candidateState(exam, [memberId]);
    await this.prisma.$transaction([
      this.prisma.examMark.deleteMany({
        where: { memberId, partId: { in: exam.parts.map((p) => p.id) } },
      }),
      this.prisma.examCandidate.deleteMany({ where: { examId: id, memberId } }),
    ]);
    await this.auditCandidates(exam, actor, before);
    return this.sheet(id, actor);
  }

  /** Members to add one by one: any current member, by name, code or phone. */
  async candidateSearch(id: number, search: string, actor: AuthenticatedUser) {
    await this.owned(id, actor);
    const terms = search.split(/\s+/).filter(Boolean).slice(0, 4);
    if (terms.length === 0) return [];
    const [members, already] = await Promise.all([
      this.prisma.member.findMany({
        where: {
          deletedAt: null,
          AND: terms.map((term) => ({
            OR: [
              { firstName: { contains: term } },
              { fatherName: { contains: term } },
              { grandfatherName: { contains: term } },
              { memberCode: { contains: term } },
              { phone: { contains: term } },
            ],
          })),
        },
        take: 20,
        orderBy: [{ firstName: 'asc' }, { fatherName: 'asc' }],
        select: MEMBER_NAME,
      }),
      this.prisma.examCandidate.findMany({ where: { examId: id }, select: { memberId: true } }),
    ]);
    const taken = new Set(already.map((c) => c.memberId));
    return members.map((m) => ({ ...toMember(m), isCandidate: taken.has(m.id) }));
  }

  async setMarks(id: number, dto: SetExamMarksDto, actor: AuthenticatedUser) {
    const exam = await this.owned(id, actor);
    const groups = dto.groups ?? [];
    const memberIds = [
      ...new Set([...dto.marks.map((m) => m.memberId), ...groups.flatMap((g) => g.memberIds)]),
    ];
    const candidates = new Set(await this.candidatesAmong(id, memberIds));
    const problems = this.markProblems(exam, dto.marks);
    if (dto.marks.some((m) => !candidates.has(m.memberId))) problems.push('exams.notCandidate');
    if (groups.some((g) => g.memberIds.some((m) => !candidates.has(m)))) {
      problems.push('exams.notCandidate');
    }
    if (problems.length > 0) {
      throw new ValidationFailedException([{ field: 'marks', messages: [...new Set(problems)] }]);
    }
    const before = await this.candidateState(exam, memberIds);
    await this.writeMarks(dto.marks, actor);
    // Groups sent with the marks: how the app made groups before they were made first.
    if (groups.length > 0) await this.saveGroups(id, groups, actor);
    await this.auditCandidates(exam, actor, before);
    return this.sheet(id, actor);
  }

  /** Groups made with the marks (older app versions); a group left with nobody in it goes. */
  private async saveGroups(
    examId: number,
    groups: { memberIds: number[] }[],
    actor: AuthenticatedUser,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const moved = [...new Set(groups.flatMap((g) => g.memberIds))];
      const before = await tx.examCandidate.findMany({
        where: { examId, memberId: { in: moved }, groupId: { not: null } },
        select: { groupId: true },
      });
      for (const g of groups) {
        const group = await tx.examGroup.create({
          data: { examId, createdById: actor.id },
          select: { id: true },
        });
        await tx.examCandidate.updateMany({
          where: { examId, memberId: { in: [...new Set(g.memberIds)] } },
          data: { groupId: group.id },
        });
      }
      const emptied = [...new Set(before.map((c) => c.groupId!))];
      if (emptied.length > 0) {
        await tx.examGroup.deleteMany({
          where: { examId, id: { in: emptied }, members: { none: {} } },
        });
      }
    });
  }

  // ── Groups ───────────────────────────────────────────────────────────────

  /**
   * Makes a group of candidates examined together, before they are given marks.
   * Anyone already in another group moves to this one.
   */
  async createGroup(id: number, dto: CreateExamGroupDto, actor: AuthenticatedUser) {
    const exam = await this.owned(id, actor);
    const memberIds = await this.onlyCandidates(id, dto.memberIds);
    const before = await this.candidateState(exam, memberIds);
    const group = await this.prisma.$transaction(async (tx) => {
      const created = await tx.examGroup.create({
        data: { examId: id, createdById: actor.id },
        select: { id: true },
      });
      await tx.examCandidate.updateMany({
        where: { examId: id, memberId: { in: memberIds } },
        data: { groupId: created.id },
      });
      return created;
    });
    await this.auditCandidates(exam, actor, before, { groupCreated: true });
    return { groupId: group.id, ...(await this.sheet(id, actor)) };
  }

  /**
   * Puts candidates in the group (out of any other) or takes them out of it.
   * Either way they stay on the exam, with their marks.
   */
  async updateGroup(
    id: number,
    groupId: number,
    dto: UpdateExamGroupDto,
    actor: AuthenticatedUser,
  ) {
    const exam = await this.owned(id, actor);
    await this.groupOf(id, groupId);
    const add = dto.add?.length ? await this.onlyCandidates(id, dto.add) : [];
    const remove = [...new Set(dto.remove ?? [])].filter((m) => !add.includes(m));
    const before = await this.candidateState(exam, [...add, ...remove]);
    await this.prisma.$transaction([
      ...(add.length > 0
        ? [
            this.prisma.examCandidate.updateMany({
              where: { examId: id, memberId: { in: add } },
              data: { groupId },
            }),
          ]
        : []),
      ...(remove.length > 0
        ? [
            this.prisma.examCandidate.updateMany({
              where: { examId: id, groupId, memberId: { in: remove } },
              data: { groupId: null },
            }),
          ]
        : []),
    ]);
    await this.auditCandidates(exam, actor, before);
    return this.sheet(id, actor);
  }

  /** Deletes the group. Its members stay on the exam, with their marks. */
  async removeGroup(id: number, groupId: number, actor: AuthenticatedUser) {
    const exam = await this.owned(id, actor);
    await this.groupOf(id, groupId);
    const inGroup = await this.prisma.examCandidate.findMany({
      where: { examId: id, groupId },
      select: { memberId: true },
    });
    const before = await this.candidateState(
      exam,
      inGroup.map((c) => c.memberId),
    );
    await this.prisma.examGroup.delete({ where: { id: groupId } });
    await this.auditCandidates(exam, actor, before, { groupDeleted: true });
    return this.sheet(id, actor);
  }

  /** Gives everyone now in the group the same marks (an empty mark clears it). */
  async setGroupMarks(
    id: number,
    groupId: number,
    dto: SetExamGroupMarksDto,
    actor: AuthenticatedUser,
  ) {
    const exam = await this.owned(id, actor);
    await this.groupOf(id, groupId);
    const members = (
      await this.prisma.examCandidate.findMany({
        where: { examId: id, groupId, member: { deletedAt: null } },
        select: { memberId: true },
      })
    ).map((c) => c.memberId);
    const problems = this.markProblems(
      exam,
      dto.marks.map((m) => ({ ...m, memberId: 0 })),
    );
    if (members.length === 0) problems.push('exams.groupEmpty');
    if (problems.length > 0) {
      throw new ValidationFailedException([{ field: 'marks', messages: [...new Set(problems)] }]);
    }
    const marks = members.flatMap((memberId) => dto.marks.map((m) => ({ ...m, memberId })));
    const before = await this.candidateState(exam, members);
    await this.writeMarks(marks, actor);
    await this.auditCandidates(exam, actor, before, { groupMarks: true });
    return this.sheet(id, actor);
  }

  // ── Audit ────────────────────────────────────────────────────────────────

  /**
   * Candidates as the audit trail shows them: their name, and (when on the
   * exam) their mark in each part and their group's number; null = not on it.
   */
  private async candidateState(
    exam: { id: number; parts: { id: number; name: string }[] },
    memberIds: number[],
  ) {
    const ids = [...new Set(memberIds)];
    const out = new Map<number, { name: string; values: Record<string, unknown> | null }>();
    if (ids.length === 0) return out;
    const [people, candidates, marks, groups] = await Promise.all([
      this.prisma.member.findMany({ where: { id: { in: ids } }, select: AUDIT_MEMBER }),
      this.prisma.examCandidate.findMany({
        where: { examId: exam.id, memberId: { in: ids } },
        select: { memberId: true, groupId: true },
      }),
      this.prisma.examMark.findMany({
        where: { memberId: { in: ids }, partId: { in: exam.parts.map((p) => p.id) } },
        select: { partId: true, memberId: true, score: true },
      }),
      this.prisma.examGroup.findMany({
        where: { examId: exam.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      }),
    ]);
    // Groups are numbered 1, 2, 3… in the order they were made, as on the mark sheet.
    const number = new Map(groups.map((g, i) => [g.id, i + 1]));
    const partName = new Map(exam.parts.map((p) => [p.id, p.name]));
    const name = new Map(people.map((m) => [m.id, memberRowName(m)]));
    for (const id of ids) out.set(id, { name: name.get(id) ?? `#${id}`, values: null });
    for (const c of candidates) {
      out.get(c.memberId)!.values = {
        group: c.groupId === null ? null : (number.get(c.groupId) ?? null),
        ...Object.fromEntries(exam.parts.map((p) => [p.name, null])),
      };
    }
    for (const m of marks) {
      const values = out.get(m.memberId)?.values;
      if (values) values[partName.get(m.partId)!] = Number(m.score);
    }
    return out;
  }

  /** Records each candidate's marks and group before (from candidateState) and now. */
  private async auditCandidates(
    exam: { id: number; parts: { id: number; name: string }[] },
    actor: AuthenticatedUser,
    before: Map<number, { name: string; values: Record<string, unknown> | null }>,
    extra: Record<string, Prisma.InputJsonValue> = {},
  ) {
    const after = await this.candidateState(exam, [...before.keys()]);
    const rows = auditRows(
      [...before].map(([id, b]) => auditRow(b.name, b.values, after.get(id)?.values ?? null)),
    );
    if (rows.length === 0 && Object.keys(extra).length === 0) return;
    await this.audit.record({
      userId: actor.id,
      action: 'UPDATE',
      entity: ENTITY,
      entityId: exam.id,
      changes: { ...extra, rows },
    });
  }

  /** The group, which must be one of this exam's. */
  private async groupOf(examId: number, groupId: number) {
    const group = await this.prisma.examGroup.findFirst({
      where: { id: groupId, examId },
      select: { id: true },
    });
    if (!group) throw new NotFoundException(`Group ${groupId} not found`);
    return group;
  }

  /** Those of the members sitting the exam. */
  private async candidatesAmong(examId: number, memberIds: number[]) {
    return (
      await this.prisma.examCandidate.findMany({
        where: { examId, memberId: { in: memberIds } },
        select: { memberId: true },
      })
    ).map((c) => c.memberId);
  }

  /** The members, all of whom must be sitting the exam. */
  private async onlyCandidates(examId: number, memberIds: number[]) {
    const wanted = [...new Set(memberIds)];
    const found = new Set(await this.candidatesAmong(examId, wanted));
    if (wanted.some((m) => !found.has(m))) {
      throw new ValidationFailedException([
        { field: 'memberIds', messages: ['exams.notCandidate'] },
      ]);
    }
    return wanted;
  }

  /** Unknown parts and marks above a part's weight. */
  private markProblems(
    exam: { parts: { id: number; weight: Prisma.Decimal | number }[] },
    marks: { partId: number; score: number | null }[],
  ) {
    const weight = new Map(exam.parts.map((p) => [p.id, Number(p.weight)]));
    const problems: string[] = [];
    for (const m of marks) {
      const max = weight.get(m.partId);
      if (max === undefined) problems.push('Unknown part');
      else if (m.score !== null && m.score > max) {
        problems.push(`exams.scoreOverWeight|${JSON.stringify({ max })}`);
      }
    }
    return problems;
  }

  private async writeMarks(
    marks: { partId: number; memberId: number; score: number | null }[],
    actor: AuthenticatedUser,
  ) {
    await this.prisma.$transaction(
      marks.map((m) =>
        m.score === null
          ? this.prisma.examMark.deleteMany({ where: { partId: m.partId, memberId: m.memberId } })
          : this.prisma.examMark.upsert({
              where: { partId_memberId: { partId: m.partId, memberId: m.memberId } },
              create: {
                partId: m.partId,
                memberId: m.memberId,
                score: m.score,
                updatedById: actor.id,
              },
              update: { score: m.score, updatedById: actor.id },
            }),
      ),
    );
  }

  /** A member's exams and results (member page), limited to what the actor may see. */
  async memberExams(memberId: number, scope: DepartmentScope) {
    const rows = await this.prisma.exam.findMany({
      where: {
        candidates: { some: { memberId } },
        ...(scope !== null && { classType: { departmentId: { in: scope } } }),
      },
      orderBy: [{ heldOn: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }],
      select: EXAM_SELECT,
    });
    const exams = rows.map(toExam);
    const marks = await this.prisma.examMark.findMany({
      where: { memberId, partId: { in: exams.flatMap((e) => e.parts.map((p) => p.id)) } },
      select: { partId: true, score: true },
    });
    const given: Record<number, number> = Object.fromEntries(
      marks.map((m) => [m.partId, Number(m.score)]),
    );
    return exams.map((exam) => {
      const mine = Object.fromEntries(
        exam.parts.filter((p) => p.id in given).map((p) => [p.id, given[p.id]!]),
      );
      return {
        id: exam.id,
        nameAm: exam.nameAm,
        nameEn: exam.nameEn,
        heldOn: exam.heldOn,
        passMark: exam.passMark,
        classType: exam.classType,
        classGrade: exam.classGrade,
        department: exam.department,
        parts: exam.parts.map((p) => ({ ...p, score: mine[p.id] ?? null })),
        ...this.result(exam, mine),
      };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  /** Total so far and PASS/FAIL once the exam is complete and fully marked. */
  private result(
    exam: { parts: { id: number }[]; totalWeight: number; passMark: number },
    marks: Record<number, number>,
  ) {
    const given = exam.parts.filter((p) => p.id in marks);
    const total = round2(given.reduce((sum, p) => sum + marks[p.id]!, 0));
    const finished =
      exam.totalWeight === 100 && given.length === exam.parts.length && given.length > 0;
    return {
      total: given.length > 0 ? total : null,
      result: finished ? ((total >= exam.passMark ? 'PASS' : 'FAIL') as 'PASS' | 'FAIL') : null,
    };
  }

  /** Per exam: candidates fully marked, and how many of them passed. */
  private async progress(exams: ReturnType<typeof toExam>[]) {
    const out = new Map<number, { markedCount: number; passedCount: number }>();
    const partIds = exams.flatMap((e) => e.parts.map((p) => p.id));
    const marks = partIds.length
      ? await this.prisma.examMark.findMany({
          where: { partId: { in: partIds }, member: { deletedAt: null } },
          select: { partId: true, memberId: true, score: true },
        })
      : [];
    const examOfPart = new Map(exams.flatMap((e) => e.parts.map((p) => [p.id, e.id] as const)));
    const byExamMember = new Map<string, Record<number, number>>();
    for (const m of marks) {
      const key = `${examOfPart.get(m.partId)}:${m.memberId}`;
      const row = byExamMember.get(key) ?? {};
      row[m.partId] = Number(m.score);
      byExamMember.set(key, row);
    }
    for (const exam of exams) {
      let markedCount = 0;
      let passedCount = 0;
      for (const [key, given] of byExamMember) {
        if (!key.startsWith(`${exam.id}:`)) continue;
        const { result } = this.result(exam, given);
        if (result) markedCount += 1;
        if (result === 'PASS') passedCount += 1;
      }
      out.set(exam.id, { markedCount, passedCount });
    }
    return out;
  }

  /** Weights add up to at most 100, and part names are distinct. */
  private assertParts(parts: ExamPartDto[]) {
    const total = round2(parts.reduce((sum, p) => sum + p.weight, 0));
    if (total > 100) {
      throw new ValidationFailedException([
        { field: 'parts', messages: [`exams.totalOver|${JSON.stringify({ total })}`] },
      ]);
    }
    const names = parts.map((p) => p.name.toLowerCase());
    if (new Set(names).size !== names.length) {
      throw new ValidationFailedException([{ field: 'parts', messages: ['exams.duplicatePart'] }]);
    }
  }

  private async row(id: number, scope: DepartmentScope) {
    const row = await this.prisma.exam.findFirst({
      where: { id, ...(scope !== null && { classType: { departmentId: { in: scope } } }) },
      select: EXAM_SELECT,
    });
    if (!row) throw new NotFoundException(`Exam ${id} not found`);
    return row;
  }

  /** An exam in the actor's departments. */
  private async managed(id: number, actor: AuthenticatedUser) {
    const row = await this.row(id, actor.departmentIds);
    assertInScope(actor.departmentIds, row.classType.departmentId, OWN_DEPARTMENT);
    return row;
  }

  /**
   * An exam the actor may change in any way (details, parts, candidates,
   * marks) or delete: anyone who manages its department's exams (e.g. its
   * exam takers) until the 5th day after the exam, and department heads, the
   * ፅህፈት ቤት and office administrators at any time.
   */
  private async owned(id: number, actor: AuthenticatedUser) {
    const row = await this.managed(id, actor);
    if (!mayEdit(row, actor)) {
      throw new ForbiddenException(CLOSED);
    }
    return row;
  }

  /** The class exists, the level (if any) is one of its levels, and the actor's department runs it. */
  private async assertClass(
    classTypeId: number,
    classGradeId: number | null,
    actor: AuthenticatedUser,
  ) {
    const type = await this.prisma.classType.findUnique({
      where: { id: classTypeId },
      select: { departmentId: true, grades: { select: { id: true } } },
    });
    if (!type) {
      throw new ValidationFailedException([{ field: 'classTypeId', messages: ['Unknown class'] }]);
    }
    assertInScope(actor.departmentIds, type.departmentId, OWN_DEPARTMENT);
    if (classGradeId !== null && !type.grades.some((g) => g.id === classGradeId)) {
      throw new ValidationFailedException([
        { field: 'classGradeId', messages: ['exams.levelOutsideClass'] },
      ]);
    }
  }
}

function mayEdit(
  exam: { heldOn: Date | null; createdAt: Date },
  actor: AuthenticatedUser,
): boolean {
  return oversees(actor) || withinEditWindow(examDay(exam));
}
