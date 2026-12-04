import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { AttendanceService } from './attendance.service.js';
import type { LatePermissionsService } from './late-permissions/late-permissions.service.js';

type Fn = (...args: unknown[]) => Promise<unknown>;

describe('AttendanceService.scanAny (one scanner for every running session)', () => {
  const prisma = {
    attendanceSession: { findMany: jest.fn<Fn>() },
    member: { findFirst: jest.fn<Fn>(), count: jest.fn<Fn>() },
    attendanceRecord: { findUnique: jest.fn<Fn>(), upsert: jest.fn<Fn>() },
  };
  const audit = { record: jest.fn<Fn>() };
  const service = new AttendanceService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    {} as LatePermissionsService,
  );
  const now = Date.now();
  /** A class session that started 5 minutes ago (on time). */
  const session = (id: number, classGradeId: number) => ({
    id,
    title: `Class ${id}`,
    kind: 'CLASS',
    startsAt: new Date(now - 5 * 60_000),
    endsAt: new Date(now + 60 * 60_000),
    lateAfterMinutes: 15,
    absentAfterMinutes: null,
    classGradeId,
    serviceGroupId: null,
    extraServiceGroupIds: null,
    departmentId: null,
    status: 'OPEN',
  });
  const member = {
    id: 7,
    memberCode: 'FE-00007',
    firstName: 'Abebe',
    fatherName: 'Kebede',
    grandfatherName: null,
    christianName: null,
    photoPath: null,
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(service, 'closeOverdue').mockResolvedValue(0);
    jest.spyOn(service as unknown as { coverMap: Fn }, 'coverMap').mockResolvedValue(new Map());
    prisma.member.findFirst.mockResolvedValue(member);
    prisma.attendanceRecord.findUnique.mockResolvedValue(null);
    prisma.attendanceRecord.upsert.mockImplementation((async (a: {
      create: { status: string; inRoster: boolean };
    }) => ({ id: 1, method: 'QR', note: null, checkedInAt: new Date(), ...a.create })) as Fn);
  });

  it("records the member in the running session of their own class, not the other classes'", async () => {
    prisma.attendanceSession.findMany.mockResolvedValue([session(1, 11), session(2, 12)]);
    // In the roster of session 2 only.
    prisma.member.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const out = await service.scanAny('fe-7', 5, [4]);
    expect(out.running).toBe(2);
    expect(out.marks).toHaveLength(1);
    expect(out.marks[0]).toMatchObject({
      session: { id: 2, title: 'Class 2' },
      alreadyRecorded: false,
      record: { status: 'PRESENT' },
    });
    expect(prisma.attendanceRecord.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.attendanceRecord.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sessionId_memberId: { sessionId: 2, memberId: 7 } } }),
    );
    // Audited on session 2: not marked before, Present now.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 2,
        changes: expect.objectContaining({
          scanned: true,
          rows: [
            expect.objectContaining({
              row: 'FE-00007 · Abebe Kebede',
              change: 'added',
              diff: expect.objectContaining({ status: { from: null, to: 'PRESENT' } }),
            }),
          ],
        }),
      }),
      undefined,
    );
  });

  it('looks at every open session of today, in the scanner’s departments', async () => {
    prisma.attendanceSession.findMany.mockResolvedValue([]);
    prisma.member.count.mockResolvedValue(0);
    const out = await service.scanAny('FE-00007', 5, [4]);
    expect(out).toMatchObject({ marks: [], running: 0 });
    const where = (
      prisma.attendanceSession.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }
    ).where;
    expect(where).toMatchObject({
      status: 'OPEN',
      startsAt: { gte: expect.any(Date), lt: expect.any(Date) },
    });
    // The whole of today, whatever the time.
    const { gte, lt } = where.startsAt as { gte: Date; lt: Date };
    expect(lt.getTime() - gte.getTime()).toBe(86_400_000);
    // Department-scoped: only its departments' sessions.
    expect(where.OR).toBeDefined();
  });

  it('keeps a first check-in when the card is scanned again', async () => {
    prisma.attendanceSession.findMany.mockResolvedValue([session(1, 11)]);
    prisma.member.count.mockResolvedValue(1);
    prisma.attendanceRecord.findUnique.mockResolvedValue({
      id: 1,
      status: 'PRESENT',
      method: 'QR',
      note: null,
      checkedInAt: new Date(),
      inRoster: true,
    });
    const out = await service.scanAny('FE-00007', 5, null);
    expect(out.marks[0]).toMatchObject({ alreadyRecorded: true });
    expect(prisma.attendanceRecord.upsert).not.toHaveBeenCalled();
  });

  it('says so for an unknown card', async () => {
    prisma.attendanceSession.findMany.mockResolvedValue([session(1, 11)]);
    prisma.member.findFirst.mockResolvedValue(null);
    await expect(service.scanAny('FE-99999', 5, null)).rejects.toBeInstanceOf(NotFoundException);
  });
});
