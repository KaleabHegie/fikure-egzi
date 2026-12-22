import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import type { DepartmentScope } from '../../common/auth/department-scope.js';
import { SYSTEM_ROLES } from '../../common/auth/permissions.js';
import { ValidationFailedException } from '../../common/filters/all-exceptions.filter.js';
import { auditDiff, auditSnapshot } from '../../common/utils/audit-diff.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateUserDto, QueryUsersDto, UpdateUserDto } from './dto/users.dto.js';

/** Runs the system itself; only another system administrator may give this role or touch the account. */
export const SYSTEM_ADMIN = 'SYSTEM_ADMIN';
const isSystemAdmin = (actor: AuthenticatedUser) => actor.roles?.includes(SYSTEM_ADMIN) ?? false;
const TAKER = 'ATTENDANCE_TAKER';
export const TEACHER = 'TEACHER';
/** The roles a department administrator may hand out. */
const DEPARTMENT_GRANTABLE = [
  TAKER,
  'ATTENDANCE_ADMIN',
  'ATTENDANCE_REPORT_VIEWER',
  'EXAM_TAKER',
  TEACHER,
];

const USER_VIEW = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  member: {
    select: {
      id: true,
      memberCode: true,
      firstName: true,
      fatherName: true,
      grandfatherName: true,
    },
  },
  roles: { select: { role: { select: { code: true, name: true, departmentScoped: true } } } },
  departments: {
    select: { department: { select: { id: true, nameEn: true, nameAm: true } } },
    orderBy: { department: { sortOrder: 'asc' } },
  },
} satisfies Prisma.UserSelect;
type UserRow = Prisma.UserGetPayload<{ select: typeof USER_VIEW }>;

/** An account with its role, departments and member as the update form sends them, for the audit diff. */
const userAuditView = (u: UserRow) => ({
  ...u,
  roleCode: u.roles[0]?.role.code ?? null,
  departmentIds: u.departments.map((d) => d.department.id).sort((a, b) => a - b),
  memberId: u.member?.id ?? null,
});

const toView = ({ roles, departments, ...u }: UserRow) => ({
  ...u,
  role: roles[0]?.role ?? null,
  departments: departments.map((d) => d.department),
});

/**
 * Users the actor may see and change ("under" them): everyone for office
 * administrators; for department administrators, the attendance takers and
 * admins, exam takers and teachers who work only in their departments.
 */
export function manageableUsersWhere(scope: DepartmentScope): Prisma.UserWhereInput {
  if (scope === null) return {};
  return {
    roles: { some: { role: { code: { in: DEPARTMENT_GRANTABLE } } } },
    departments: { some: {}, every: { departmentId: { in: scope } } },
  };
}

/**
 * System user accounts. Office administrators manage everyone; a department
 * administrator manages only the attendance takers and teachers of their own
 * departments. A teacher's account is tied to their member record.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  async list(q: QueryUsersDto, actor: AuthenticatedUser) {
    const terms = (q.search ?? '').split(' ').filter(Boolean).slice(0, 5);
    const rows = await this.prisma.user.findMany({
      where: {
        ...this.manageableWhere(actor.departmentIds),
        ...(terms.length > 0 && {
          AND: terms.map((term) => ({
            OR: [{ fullName: { contains: term } }, { email: { contains: term } }],
          })),
        }),
      },
      select: USER_VIEW,
      orderBy: [{ isActive: 'desc' }, { fullName: 'asc' }],
    });
    return rows.map(toView);
  }

  /** Roles the actor may assign. */
  async roles(actor: AuthenticatedUser) {
    const rows = await this.prisma.role.findMany({
      where:
        actor.departmentIds !== null
          ? { code: { in: DEPARTMENT_GRANTABLE } }
          : isSystemAdmin(actor)
            ? {}
            : { code: { not: SYSTEM_ADMIN } },
      select: { code: true, name: true, description: true, departmentScoped: true },
      orderBy: { id: 'asc' },
    });
    // Most senior first, as the roles are defined in code.
    const rank = (code: string) => {
      const i = SYSTEM_ROLES.findIndex((r) => r.code === code);
      return i === -1 ? SYSTEM_ROLES.length : i;
    };
    return rows.sort((a, b) => rank(a.code) - rank(b.code));
  }

  async create(dto: CreateUserDto, actor: AuthenticatedUser) {
    const role = await this.resolveRole(dto.roleCode, actor);
    const departmentIds = await this.resolveDepartments(
      role.departmentScoped,
      dto.departmentIds,
      actor.departmentIds,
    );
    await this.assertEmailFree(dto.email);
    // Every new account belongs to a member of the Sunday school.
    const memberId = await this.resolveMember(dto.memberId, true);
    const user = await this.prisma.user.create({
      data: {
        fullName: dto.fullName,
        memberId,
        email: dto.email,
        phone: dto.phone ?? null,
        passwordHash: await bcrypt.hash(dto.password, this.config.auth.bcryptRounds),
        roles: { create: { roleId: role.id } },
        departments: { create: departmentIds.map((departmentId) => ({ departmentId })) },
      },
      select: USER_VIEW,
    });
    await this.audit.record({
      userId: actor.id,
      action: 'CREATE',
      entity: 'User',
      entityId: user.id,
      changes: { role: role.code, departmentIds, memberId, after: auditSnapshot(user) },
    });
    return toView(user);
  }

  /** Members who can be given a teacher login: searched across the whole register. */
  async memberCandidates(search: string) {
    const terms = search.split(' ').filter(Boolean).slice(0, 5);
    return this.prisma.member
      .findMany({
        where: {
          deletedAt: null,
          AND: terms.map((term) => ({
            OR: [
              { firstName: { contains: term } },
              { fatherName: { contains: term } },
              { grandfatherName: { contains: term } },
              { christianName: { contains: term } },
              { memberCode: { contains: term } },
            ],
          })),
        },
        select: {
          id: true,
          memberCode: true,
          firstName: true,
          fatherName: true,
          grandfatherName: true,
          christianName: true,
          phone: true,
          photoPath: true,
          user: { select: { id: true } },
        },
        orderBy: [{ firstName: 'asc' }, { fatherName: 'asc' }],
        take: 20,
      })
      .then((rows) =>
        rows.map(({ photoPath, user, ...m }) => ({
          ...m,
          hasPhoto: photoPath !== null,
          hasLogin: user !== null,
        })),
      );
  }

  async update(id: number, dto: UpdateUserDto, actor: AuthenticatedUser) {
    const target = await this.findManageable(id, actor, true);
    const self = id === actor.id;
    const currentRole = target.roles[0]?.role;
    const roleCode = dto.roleCode ?? currentRole?.code ?? TAKER;
    if (self && (dto.isActive === false || roleCode !== currentRole?.code)) {
      throw new ForbiddenException('You cannot deactivate yourself or change your own role.');
    }
    const role = await this.resolveRole(roleCode, actor);
    // Department changes are validated whenever the role or the departments change.
    const departmentIds =
      dto.departmentIds !== undefined || dto.roleCode !== undefined
        ? await this.resolveDepartments(
            role.departmentScoped,
            dto.departmentIds ?? target.departments.map((d) => d.department.id),
            actor.departmentIds,
          )
        : undefined;

    const losesSystemAdmin =
      currentRole?.code === SYSTEM_ADMIN &&
      target.isActive &&
      (role.code !== SYSTEM_ADMIN || dto.isActive === false);
    if (losesSystemAdmin) await this.assertAnotherSystemAdmin(id);
    if (dto.email && dto.email !== target.email) await this.assertEmailFree(dto.email);
    // An account keeps (or gets) its member link. Older accounts made before every
    // account needed a member may stay unlinked, except teachers.
    const mustLink = role.code === TEACHER || target.member !== null;
    const memberId =
      dto.memberId !== undefined && dto.memberId !== target.member?.id
        ? await this.resolveMember(dto.memberId, mustLink, id)
        : (target.member?.id ??
          (mustLink ? await this.resolveMember(dto.memberId, true, id) : null));

    const user = await this.prisma.$transaction(async (tx) => {
      if (role.code !== currentRole?.code) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.create({ data: { userId: id, roleId: role.id } });
      }
      if (departmentIds) {
        await tx.userDepartment.deleteMany({ where: { userId: id } });
        await tx.userDepartment.createMany({
          data: departmentIds.map((departmentId) => ({ userId: id, departmentId })),
        });
      }
      // Deactivating signs the user out everywhere.
      if (dto.isActive === false) {
        await tx.refreshToken.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return tx.user.update({
        where: { id },
        data: {
          ...(dto.fullName && { fullName: dto.fullName }),
          ...(dto.email && { email: dto.email }),
          ...(dto.phone !== undefined && { phone: dto.phone }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
          memberId,
        },
        select: USER_VIEW,
      });
    });
    await this.audit.record({
      userId: actor.id,
      action: 'UPDATE',
      entity: 'User',
      entityId: id,
      changes: {
        ...auditDiff(userAuditView(target), userAuditView(user), dto),
        role: role.code,
        departmentIds,
      },
    });
    return toView(user);
  }

  /** Gives a user a new password and signs them out of every device. */
  async setPassword(id: number, password: string, actor: AuthenticatedUser): Promise<void> {
    await this.findManageable(id, actor, true);
    const passwordHash = await bcrypt.hash(password, this.config.auth.bcryptRounds);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { passwordHash } }),
      this.prisma.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.audit.record({
      userId: actor.id,
      action: 'UPDATE',
      entity: 'User',
      entityId: id,
      changes: { passwordReset: true },
    });
  }

  /**
   * Removes a staff account for good, together with every audit entry it
   * made. Its roles, departments, sessions and teaching assignments go with
   * it; records it created keep their data and just lose the author. The
   * deletion itself is recorded under the acting administrator.
   */
  async remove(id: number, actor: AuthenticatedUser): Promise<{ auditLogsDeleted: number }> {
    const target = await this.findManageable(id, actor, true);
    if (id === actor.id) throw new ForbiddenException('You cannot delete your own account.');
    const role = target.roles[0]?.role.code;
    if (role === SYSTEM_ADMIN && target.isActive) await this.assertAnotherSystemAdmin(id);

    const { count } = await this.prisma.$transaction(async (tx) => {
      const logs = await tx.auditLog.deleteMany({ where: { userId: id } });
      await tx.user.delete({ where: { id } });
      return logs;
    });
    await this.audit.record({
      userId: actor.id,
      action: 'DELETE',
      entity: 'User',
      entityId: id,
      changes: {
        email: target.email,
        fullName: target.fullName,
        role,
        auditLogsDeleted: count,
        before: auditSnapshot(target),
      },
    });
    return { auditLogsDeleted: count };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private manageableWhere(scope: DepartmentScope): Prisma.UserWhereInput {
    return manageableUsersWhere(scope);
  }

  /** A user the actor may see; `forChange` also refuses a system administrator's account to anyone else. */
  private async findManageable(id: number, actor: AuthenticatedUser, forChange = false) {
    const user = await this.prisma.user.findFirst({
      where: { id, ...this.manageableWhere(actor.departmentIds) },
      select: USER_VIEW,
    });
    if (!user) throw new NotFoundException(`User ${id} not found`);
    if (forChange && user.roles[0]?.role.code === SYSTEM_ADMIN && !isSystemAdmin(actor)) {
      throw new ForbiddenException(
        'Only a system administrator can change a system administrator.',
      );
    }
    return user;
  }

  private async resolveRole(code: string, actor: AuthenticatedUser) {
    if (actor.departmentIds !== null && !DEPARTMENT_GRANTABLE.includes(code)) {
      throw new ForbiddenException(
        'Department administrators can only create attendance takers and teachers.',
      );
    }
    if (code === SYSTEM_ADMIN && !isSystemAdmin(actor)) {
      throw new ForbiddenException(
        'Only a system administrator can give the system administrator role.',
      );
    }
    const role = await this.prisma.role.findUnique({ where: { code } });
    if (!role) {
      throw new ValidationFailedException([{ field: 'roleCode', messages: ['Unknown role'] }]);
    }
    return role;
  }

  /** Scoped roles need at least one department, within the actor's own; others have none. */
  private async resolveDepartments(
    departmentScoped: boolean,
    requested: number[] | undefined,
    scope: DepartmentScope,
  ): Promise<number[]> {
    if (!departmentScoped) return [];
    const ids = [...new Set(requested ?? [])];
    if (ids.length === 0) {
      throw new ValidationFailedException([
        { field: 'departmentIds', messages: ['Choose at least one department'] },
      ]);
    }
    if (scope !== null && ids.some((id) => !scope.includes(id))) {
      throw new ForbiddenException('You can only assign your own departments.');
    }
    const found = await this.prisma.department.count({ where: { id: { in: ids } } });
    if (found !== ids.length) {
      throw new ValidationFailedException([
        { field: 'departmentIds', messages: ['Unknown department'] },
      ]);
    }
    return ids;
  }

  /** The member an account belongs to: a current member with no other login. */
  private async resolveMember(
    memberId: number | null | undefined,
    required: boolean,
    userId?: number,
  ): Promise<number | null> {
    if (!memberId) {
      if (!required) return null;
      throw new ValidationFailedException([
        { field: 'memberId', messages: ['users.memberRequired'] },
      ]);
    }
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, deletedAt: null },
      select: { id: true, user: { select: { id: true } } },
    });
    if (!member) {
      throw new ValidationFailedException([{ field: 'memberId', messages: ['Unknown member'] }]);
    }
    if (member.user && member.user.id !== userId) {
      throw new ValidationFailedException([
        { field: 'memberId', messages: ['users.memberHasLogin'] },
      ]);
    }
    return member.id;
  }

  private async assertEmailFree(email: string): Promise<void> {
    if (await this.prisma.user.count({ where: { email } })) {
      throw new ConflictException({
        message: 'A user with this email already exists.',
        code: 'emailTaken',
      });
    }
  }

  /** The system must always keep at least one active system administrator. */
  private async assertAnotherSystemAdmin(exceptId: number): Promise<void> {
    const others = await this.prisma.user.count({
      where: {
        id: { not: exceptId },
        isActive: true,
        roles: { some: { role: { code: SYSTEM_ADMIN } } },
      },
    });
    if (others === 0) {
      throw new ConflictException('This is the last active system administrator.');
    }
  }
}
