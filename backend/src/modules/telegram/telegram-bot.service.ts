import { Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import QRCode from 'qrcode';
import { normalizeEthiopianPhone } from '../../common/transforms/string.transforms.js';
import { ValidationFailedException } from '../../common/filters/all-exceptions.filter.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CoursesService } from '../courses/courses.service.js';
import { ExamsService } from '../exams/exams.service.js';
import { MembersService } from '../members/members.service.js';
import { type ReplyMarkup, TelegramApi, type TgMessage, type TgUpdate } from './telegram-api.js';
import { SettingsService } from '../settings/settings.service.js';
import { photoFrom, TelegramRegistrationService } from './telegram-registration.service.js';
import { menu, shareKeyboard } from './telegram.keyboards.js';
import { BRAND, type BotLang, ecDate, ecShort, esc, TEXT } from './telegram.texts.js';

type Link = {
  id: number;
  chatId: bigint;
  phone: string;
  memberId: number | null;
  language: string;
};
type PhoneMember = {
  id: number;
  memberCode: string;
  firstName: string;
  fatherName: string;
  grandfatherName: string | null;
};
type Action =
  | 'profile'
  | 'attendance'
  | 'courses'
  | 'exams'
  | 'qr'
  | 'photo'
  | 'switch'
  | 'language'
  | 'logout'
  | 'start';

const fullName = (m: Pick<PhoneMember, 'firstName' | 'fatherName' | 'grandfatherName'>) =>
  [m.firstName, m.fatherName, m.grandfatherName].filter(Boolean).join(' ');

/** Menu buttons and commands, in both languages, → what they do. */
const ACTIONS = new Map<string, Action>([
  ['/start', 'start'],
  ['/profile', 'profile'],
  ['/attendance', 'attendance'],
  ['/courses', 'courses'],
  ['/exams', 'exams'],
  ['/qr', 'qr'],
  ['/photo', 'photo'],
  ['/language', 'language'],
  ['/logout', 'logout'],
  ...(['am', 'en'] as const).flatMap((lang) =>
    (Object.entries(TEXT[lang].menu) as [Action, string][]).map(
      ([action, label]) => [label, action] as [string, Action],
    ),
  ),
]);

/**
 * The members' Telegram bot. A chat is let in only after sharing its own
 * Telegram contact whose phone number is on a member record; it then sees that
 * member's details, attendance, courses and QR code — read-only, nothing else.
 * A number on no record may register itself (TelegramRegistrationService), but
 * only while Settings has self-registration switched on.
 */
@Injectable()
export class TelegramBotService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('TelegramBot');
  private polling = false;
  private seal: Buffer | null = null;

  constructor(
    private readonly api: TelegramApi,
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly members: MembersService,
    private readonly attendance: AttendanceService,
    private readonly courses: CoursesService,
    private readonly exams: ExamsService,
    private readonly audit: AuditService,
    private readonly registration: TelegramRegistrationService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit() {
    // Dev only: production receives updates by webhook.
    if (this.api.enabled && this.config.telegram.polling) void this.poll();
  }

  onApplicationShutdown() {
    this.polling = false;
  }

  /** Handles one update. Never throws: a failing update must not make Telegram retry forever. */
  async handle(update: TgUpdate): Promise<void> {
    try {
      if (update.callback_query) await this.onCallback(update.callback_query);
      else if (update.message) await this.onMessage(update.message);
    } catch (error) {
      this.logger.error(`Update ${update.update_id} failed: ${(error as Error).stack ?? error}`);
    }
  }

  // ── Messages ─────────────────────────────────────────────────────────────

  private async onMessage(message: TgMessage) {
    // Personal data: private chats only, never groups.
    if (message.chat.type !== 'private' || !message.from) return;
    const chatId = BigInt(message.chat.id);
    const link = await this.prisma.telegramLink.findUnique({ where: { chatId } });
    // Amharic for everyone until they switch with 🌐.
    const lang: BotLang = link ? toLang(link.language) : 'am';

    if (message.contact) return this.onContact(message, lang, link);
    if (!link) {
      const registering = await this.registration.find(chatId);
      if (registering) return this.registration.onMessage(registering, message);
      return this.welcome(chatId, lang);
    }

    const action =
      ACTIONS.get((message.text ?? '').trim().split(/\s|@/)[0] ?? '') ??
      ACTIONS.get((message.text ?? '').trim());
    if (action === 'logout') return this.logout(link, lang);
    if (action === 'language') return this.toggleLanguage(link);

    const people = await this.peopleFor(link);
    if (!people) return;
    const member = await this.current(link, people, lang);
    if (!member) return;

    switch (action) {
      case 'profile':
        return this.profile(link, member, people.length, lang);
      case 'attendance':
        return this.attendanceReport(link, member, people.length, lang);
      case 'courses':
        return this.courseReport(link, member, people.length, lang);
      case 'exams':
        return this.examReport(link, member, people.length, lang);
      case 'qr':
        return this.qr(link, member, people.length, lang);
      case 'photo':
        return this.askPhoto(link, people.length, lang);
      case 'switch':
        return this.askWhich(link, people, lang);
      case 'start':
        return this.api.sendMessage(
          chatId,
          TEXT[lang].linked(esc(fullName(member))),
          await this.keyboard(lang, people.length),
        );
      default:
        if (photoFrom(message))
          return this.receivePhoto(link, member, people.length, lang, message);
        return this.api.sendMessage(
          chatId,
          TEXT[lang].help,
          await this.keyboard(lang, people.length),
        );
    }
  }

  /** The main menu, with the 📷 button while Settings allows it. */
  private async keyboard(lang: BotLang, count: number): Promise<ReplyMarkup> {
    return menu(lang, count, await this.settings.get('botPhotoUpload'));
  }

  /** 📷: how to send a photo (or, while Settings hides the button, that it is off). */
  private async askPhoto(link: Link, count: number, lang: BotLang) {
    const on = await this.settings.get('botPhotoUpload');
    const text = on ? TEXT[lang].photo.ask : TEXT[lang].photo.off;
    return this.api.sendMessage(link.chatId, text, await this.keyboard(lang, count));
  }

  /** A photo sent to the bot becomes the current member's photo (while Settings allows it). */
  private async receivePhoto(
    link: Link,
    who: PhoneMember,
    count: number,
    lang: BotLang,
    message: TgMessage,
  ) {
    const t = TEXT[lang].photo;
    const reply = async (text: string) =>
      this.api.sendMessage(link.chatId, text, await this.keyboard(lang, count));
    if (!(await this.settings.get('botPhotoUpload'))) return reply(t.off);
    const photo = photoFrom(message);
    if (photo === 'tooLarge') return reply(t.tooLarge);
    if (!photo || photo === 'badType') return reply(t.badType);
    try {
      const buffer = await this.api.downloadFile(photo.fileId);
      if (!buffer) return reply(t.failed);
      // The member's own change: the audit log shows it with no staff user.
      await this.members.setPhoto(who.id, { buffer, size: buffer.length }, null, null);
      return reply(t.saved);
    } catch (error) {
      // setPhoto refuses what is not really a JPEG, PNG or WebP image.
      if (error instanceof ValidationFailedException) return reply(t.badType);
      this.logger.warn(`Photo for member ${who.id} not saved: ${(error as Error).message}`);
      return reply(t.failed);
    }
  }

  /** The chat shares a contact: it must be its own, and the number must be on a member record. */
  private async onContact(message: TgMessage, lang: BotLang, existing: Link | null) {
    const chatId = BigInt(message.chat.id);
    const contact = message.contact!;
    // Telegram verifies a user's own number; a forwarded contact card proves nothing.
    if (contact.user_id !== message.from!.id) {
      return this.api.sendMessage(chatId, TEXT[lang].shareOwn, shareKeyboard(lang));
    }
    const phone = normalizeEthiopianPhone(contact.phone_number);
    const people = await this.membersWithPhone(phone);
    if (people.length === 0) {
      if (existing) await this.prisma.telegramLink.delete({ where: { id: existing.id } });
      if (/^0[79]\d{8}$/.test(phone) && (await this.registration.isOpen())) {
        return this.registration.offer(chatId, message.from!.id, phone, lang);
      }
      return this.api.sendMessage(
        chatId,
        TEXT[lang].notRegistered(esc(phone)),
        shareKeyboard(lang),
      );
    }
    await this.registration.discard(chatId);
    const memberId = people.length === 1 ? people[0]!.id : null;
    const link = await this.prisma.telegramLink.upsert({
      where: { chatId },
      create: { chatId, telegramUserId: BigInt(message.from!.id), phone, memberId, language: lang },
      update: { telegramUserId: BigInt(message.from!.id), phone, memberId },
    });
    await this.audit.record({
      userId: null,
      action: 'LOGIN',
      entity: 'TelegramBot',
      entityId: memberId ?? people[0]!.id,
      changes: { members: people.map((p) => p.memberCode) },
    });
    if (memberId === null) return this.askWhich(link, people, lang);
    return this.api.sendMessage(
      chatId,
      TEXT[lang].linked(esc(fullName(people[0]!))),
      await this.keyboard(lang, 1),
    );
  }

  private async onCallback(query: NonNullable<TgUpdate['callback_query']>) {
    await this.api.answerCallback(query.id);
    const chatId = query.message?.chat.id;
    if (!chatId || query.message?.chat.type !== 'private') return;
    const link = await this.prisma.telegramLink.findUnique({ where: { chatId: BigInt(chatId) } });
    if (!link) return this.welcome(BigInt(chatId), 'am');
    const lang = toLang(link.language);
    const data = query.data ?? '';

    // Attendance, narrowed to one department (or everything).
    const att = /^a:(all|\d+)$/.exec(data);
    if (att) {
      const people = await this.peopleFor(link);
      if (!people) return;
      const member = await this.current(link, people, lang);
      if (!member) return;
      return this.attendanceReport(
        link,
        member,
        people.length,
        lang,
        att[1] === 'all' ? 'all' : Number(att[1]),
      );
    }

    const match = /^m:(\d+)$/.exec(data);
    if (!match) return;
    const people = await this.peopleFor(link);
    const chosen = people?.find((p) => p.id === Number(match[1]));
    if (!people || !chosen) return;
    await this.prisma.telegramLink.update({
      where: { id: link.id },
      data: { memberId: chosen.id },
    });
    return this.api.sendMessage(
      link.chatId,
      TEXT[lang].linked(esc(fullName(chosen))),
      await this.keyboard(lang, people.length),
    );
  }

  // ── Access ───────────────────────────────────────────────────────────────

  private membersWithPhone(phone: string): Promise<PhoneMember[]> {
    if (!/^0[79]\d{8}$/.test(phone)) return Promise.resolve([]);
    return this.prisma.member.findMany({
      where: { deletedAt: null, OR: [{ phone }, { alternatePhone: phone }] },
      select: {
        id: true,
        memberCode: true,
        firstName: true,
        fatherName: true,
        grandfatherName: true,
      },
      orderBy: [{ firstName: 'asc' }, { fatherName: 'asc' }],
    });
  }

  /** Re-checked on every message: if the number left the records, access ends. */
  private async peopleFor(link: Link): Promise<PhoneMember[] | null> {
    const people = await this.membersWithPhone(link.phone);
    if (people.length > 0) return people;
    await this.prisma.telegramLink.delete({ where: { id: link.id } });
    await this.api.sendMessage(
      link.chatId,
      TEXT[toLang(link.language)].accessEnded,
      shareKeyboard(toLang(link.language)),
    );
    return null;
  }

  private async current(
    link: Link,
    people: PhoneMember[],
    lang: BotLang,
  ): Promise<PhoneMember | null> {
    const chosen = people.find((p) => p.id === link.memberId);
    if (chosen) return chosen;
    if (people.length === 1) {
      await this.prisma.telegramLink.update({
        where: { id: link.id },
        data: { memberId: people[0]!.id },
      });
      return people[0]!;
    }
    await this.askWhich(link, people, lang);
    return null;
  }

  private askWhich(link: Pick<Link, 'chatId'>, people: PhoneMember[], lang: BotLang) {
    return this.api.sendMessage(link.chatId, TEXT[lang].pickMember, {
      inline_keyboard: people.map((p) => [
        { text: `${fullName(p)} · ${p.memberCode}`, callback_data: `m:${p.id}` },
      ]),
    });
  }

  private async welcome(chatId: bigint, lang: BotLang) {
    const caption = TEXT[lang].welcome(BRAND[lang], await this.registration.isOpen());
    const sent = await this.api.sendFixedPhoto(
      'seal',
      chatId,
      () => this.sealImage(),
      caption,
      shareKeyboard(lang),
    );
    return sent ?? this.api.sendMessage(chatId, caption, shareKeyboard(lang));
  }

  private async logout(link: Link, lang: BotLang) {
    await this.prisma.telegramLink.delete({ where: { id: link.id } });
    return this.api.sendMessage(link.chatId, TEXT[lang].loggedOut, shareKeyboard(lang));
  }

  private async toggleLanguage(link: Link) {
    const lang: BotLang = link.language === 'en' ? 'am' : 'en';
    await this.prisma.telegramLink.update({ where: { id: link.id }, data: { language: lang } });
    const people = await this.membersWithPhone(link.phone);
    return this.api.sendMessage(
      link.chatId,
      TEXT[lang].languageSet,
      await this.keyboard(lang, people.length),
    );
  }

  // ── Screens ──────────────────────────────────────────────────────────────

  /** The member's card: their photo (or the seal) with their details laid out by section. */
  private async profile(link: Link, who: PhoneMember, count: number, lang: BotLang) {
    const t = TEXT[lang];
    const p = t.profile;
    const sep = lang === 'am' ? '፦' : ':';
    const m = await this.members.findOne(who.id);
    const name = (x: { nameAm: string; nameEn: string }) => (lang === 'am' ? x.nameAm : x.nameEn);
    const group = await this.prisma.serviceGroupMember.findFirst({
      where: { memberId: who.id, term: { isCurrent: true } },
      select: { group: { select: { nameAm: true, nameEn: true } } },
    });
    const age = m.dateOfBirth ? yearsSince(m.dateOfBirth) : null;
    const address = [
      m.houseNumber && `${p.house} ${m.houseNumber}`,
      m.woreda && `${p.woreda} ${m.woreda}`,
      m.subCity,
      m.city,
    ]
      .filter(Boolean)
      .join(lang === 'am' ? '፣ ' : ', ');
    const row = (icon: string, label: string, value: string | null | undefined) =>
      value ? `${icon} ${label}${sep} <b>${esc(value)}</b>` : null;

    const identity = [
      `🪪 <b>${p.card}</b>`,
      DIVIDER,
      `👤 <b>${esc(fullName(m))}</b>`,
      m.christianName ? `✝️ ${p.christianName}${sep} <b>${esc(m.christianName)}</b>` : null,
      `🆔 <code>${esc(m.memberCode)}</code>   ${m.status === 'ACTIVE' ? '🟢' : '⚪'} ${t.memberStatus[m.status] ?? m.status}`,
    ];
    const personal = [
      row(m.gender === 'FEMALE' ? '👩' : '👨', p.gender, t.gender[m.gender]),
      row(
        '🎂',
        p.birth,
        m.dateOfBirth
          ? `${ecDate(m.dateOfBirth, lang)}${age !== null ? ` (${p.age(age)})` : ''}`
          : null,
      ),
      row('📍', p.birthPlace, m.placeOfBirth),
      row('🗓', p.joined, m.joinedAt ? ecDate(m.joinedAt, lang) : null),
    ];
    const contact = [
      row('📞', p.phone, m.phone ? prettyPhone(m.phone) : null),
      row('✉️', p.email, m.email),
      row('🏠', p.address, address || null),
    ];
    const classes = [
      `📚 <b>${p.classes}</b>`,
      ...(m.classes.length
        ? m.classes.map((c) => `   ▸ ${esc(name(c.classType))} — <b>${esc(name(c.classGrade))}</b>`)
        : [`   ${p.none}`]),
    ];
    const service = [
      `⛪ <b>${p.departments}</b>`,
      ...(m.departments.length
        ? m.departments.map(
            (d) => `   ▸ ${esc(name(d.department))} · <i>${t.roles[d.role] ?? d.role}</i>`,
          )
        : [`   ${p.none}`]),
      group ? `🎶 ${p.group}${sep} <b>${esc(name(group.group))}</b>` : null,
    ];
    const card = [identity, personal, contact, classes, service, [DIVIDER, `<i>${BRAND[lang]}</i>`]]
      .map((lines) => lines.filter((l): l is string => Boolean(l)))
      .filter((lines) => lines.length > 0)
      .map((lines) => lines.join('\n'))
      .join('\n\n');

    // The member's own photo, or else the school seal (uploaded once, then reused).
    const own = await this.memberPhoto(who.id);
    const sendPicture = (caption: string, markup?: ReplyMarkup) =>
      own
        ? this.api.sendPhoto(link.chatId, own.data, own.name, caption, markup, own.mime)
        : this.api.sendFixedPhoto('seal', link.chatId, () => this.sealImage(), caption, markup);
    // Telegram captions hold 1024 characters; a longer card goes in its own message.
    if (card.length <= 1024) {
      const sent = await sendPicture(card, await this.keyboard(lang, count));
      if (sent) return sent;
    } else {
      await sendPicture(`👤 <b>${esc(fullName(m))}</b>`);
    }
    return this.api.sendMessage(link.chatId, card, await this.keyboard(lang, count));
  }

  private async memberPhoto(
    memberId: number,
  ): Promise<{ data: Buffer; name: string; mime: string } | null> {
    try {
      const { stream, mime } = await this.members.openPhoto(memberId);
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
      return { data: Buffer.concat(chunks), name: `member-${memberId}`, mime };
    } catch {
      return null;
    }
  }

  /**
   * The member's attendance. The bot first asks which department to report on
   * (inline buttons, with an "all" shortcut); the report itself is a compact
   * monospace table — date, status mark, session — with one summary line.
   */
  private async attendanceReport(
    link: Link,
    who: PhoneMember,
    count: number,
    lang: BotLang,
    dept?: 'all' | number,
  ) {
    const t = TEXT[lang].attendance;
    const from = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const s = await this.attendance.memberSummary(who.id, null, from);
    if (s.sessions === 0) {
      return this.api.sendMessage(
        link.chatId,
        `${t.title}\n<b>${esc(fullName(who))}</b>\n\n${t.empty}`,
        await this.keyboard(lang, count),
      );
    }
    const deptName = (d: { nameAm: string; nameEn: string } | null) =>
      d ? (lang === 'am' ? d.nameAm : d.nameEn) : t.office;

    // Always ask which department first (plus an "all" shortcut).
    if (dept === undefined && s.byDepartment.length > 0) {
      return this.api.sendMessage(
        link.chatId,
        `${t.title}\n<b>${esc(fullName(who))}</b>\n\n${t.choose}`,
        {
          inline_keyboard: [
            [{ text: t.all, callback_data: 'a:all' }],
            ...s.byDepartment.map((d) => [
              {
                text: `${deptName(d.department)}${d.rate !== null ? ` · ${d.rate}%` : ''}`,
                callback_data: `a:${d.department?.id ?? 0}`,
              },
            ]),
          ],
        },
      );
    }

    const filter = dept ?? 'all';
    const entry =
      filter === 'all' ? null : s.byDepartment.find((d) => (d.department?.id ?? 0) === filter);
    const shown = entry ?? s;
    const records =
      filter === 'all' ? s.records : s.records.filter((r) => (r.department?.id ?? 0) === filter);

    const MARK: Record<string, string> = { PRESENT: '✅', LATE: '⏰', ABSENT: '❌', EXCUSED: '📝' };
    const rows = records
      .slice(0, 10)
      .map(
        (r) =>
          `${ecShort(new Date(r.startsAt))}  ${MARK[r.status] ?? '•'}  ${truncate(r.title, 24)}`,
      );
    const rate = 'rate' in shown ? shown.rate : null;
    const text = [
      t.title,
      `<b>${esc(fullName(who))}</b>${entry ? ` · ${esc(deptName(entry.department))}` : ''}`,
      '',
      t.summary(shown.present, shown.late, shown.absent, shown.excused),
      ...(rate !== null ? [t.rate(`${rate}%`)] : []),
      '',
      `<pre>${esc(rows.join('\n'))}</pre>`,
      ...(records.length > 10 ? [`<i>${t.more(records.length - 10)}</i>`] : []),
    ].join('\n');
    return this.api.sendMessage(link.chatId, text, await this.keyboard(lang, count));
  }

  private async courseReport(link: Link, who: PhoneMember, count: number, lang: BotLang) {
    const t = TEXT[lang].courses;
    const { taking, teaching } = await this.courses.memberCourses(who.id);
    const name = (x: { nameAm: string; nameEn: string }) => (lang === 'am' ? x.nameAm : x.nameEn);
    const teacherNames = (list: { fullName: string }[]) => list.map((x) => x.fullName).join('، ');
    const blocks: string[] = [`${t.title}\n<b>${esc(fullName(who))}</b>`];
    if (teaching.length > 0) {
      blocks.push(
        `<b>${t.teaching}</b>\n` +
          teaching
            .map(
              (r) =>
                `• <b>${esc(name(r.course))}</b> — ${esc(name(r.classGrade.classType))} · ${esc(name(r.classGrade))}\n` +
                `   ${ecDate(r.startDate, lang)} – ${ecDate(r.endDate, lang)} · ${t.students(r.students)}`,
            )
            .join('\n'),
      );
    }
    if (taking.length > 0) {
      blocks.push(
        taking
          .map((r) => {
            const marks =
              r.marks.length === 0
                ? t.noAssessments
                : r.marks.map((m) => `${esc(m.name)} ${m.score ?? '—'}/${m.maxScore}`).join(' · ');
            const result =
              r.total === null
                ? t.noMarks
                : `${t.total}: <b>${r.total}/${r.totalMax}</b> ${r.result === 'PASS' ? t.pass : r.result === 'FAIL' ? t.fail : `(${t.pending})`}`;
            return [
              `• <b>${esc(name(r.course))}</b> ${t.phases[r.phase] ?? ''}`,
              `   ${esc(name(r.classGrade))} · ${ecDate(r.startDate, lang)} – ${ecDate(r.endDate, lang)}`,
              ...(r.teachers.length ? [`   ${t.teachers}: ${esc(teacherNames(r.teachers))}`] : []),
              `   ${marks}`,
              `   ${result}`,
            ].join('\n');
          })
          .join('\n\n'),
      );
    }
    if (teaching.length === 0 && taking.length === 0) blocks.push(t.empty);
    return this.api.sendMessage(link.chatId, blocks.join('\n\n'), await this.keyboard(lang, count));
  }

  /** The exams the member sits: date, each part's mark, total and result. */
  private async examReport(link: Link, who: PhoneMember, count: number, lang: BotLang) {
    const t = TEXT[lang].exams;
    const exams = await this.exams.memberExams(who.id, null);
    const name = (x: { nameAm: string; nameEn: string | null }) =>
      lang === 'am' ? x.nameAm : (x.nameEn ?? x.nameAm);
    const today = new Date().toISOString().slice(0, 10);
    const blocks = exams.map((e) => {
      const heldOn = e.heldOn ? new Date(e.heldOn).toISOString().slice(0, 10) : null;
      const where = [name(e.classType), e.classGrade && name(e.classGrade)].filter(Boolean);
      const marks = e.parts
        .map((p) => `${esc(p.name)} ${p.score ?? '—'}/${Number(p.weight)}`)
        .join(' · ');
      const result =
        e.total === null
          ? t.noMarks
          : `${t.total}: <b>${e.total}/100</b> ${
              e.result === 'PASS' ? t.pass : e.result === 'FAIL' ? t.fail : `(${t.pending})`
            }`;
      return [
        `• <b>${esc(name(e))}</b>${heldOn && heldOn >= today && e.total === null ? ` ${t.upcoming}` : ''}`,
        `   ${esc(where.join(' · '))}`,
        `   ${t.held}: ${heldOn ? ecDate(heldOn, lang) : t.noDate}`,
        ...(marks ? [`   ${marks}`] : []),
        `   ${result} · <i>${t.passMark(e.passMark)}</i>`,
      ].join('\n');
    });
    const text = [
      `${t.title}\n<b>${esc(fullName(who))}</b>`,
      blocks.length > 0 ? blocks.join('\n\n') : t.empty,
    ].join('\n\n');
    return this.api.sendMessage(link.chatId, text, await this.keyboard(lang, count));
  }

  private async qr(link: Link, who: PhoneMember, count: number, lang: BotLang) {
    // Same content as the printed QR tiles: just the member ID.
    const png = await QRCode.toBuffer(who.memberCode, {
      type: 'png',
      width: 600,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    return this.api.sendPhoto(
      link.chatId,
      png,
      `${who.memberCode}.png`,
      TEXT[lang].qrCaption(esc(fullName(who)), esc(who.memberCode)),
      await this.keyboard(lang, count),
    );
  }

  // ── Plumbing ─────────────────────────────────────────────────────────────

  private async sealImage(): Promise<{ data: Buffer; name: string; mime: string } | null> {
    try {
      this.seal ??= await readFile(resolve(process.cwd(), 'assets', 'telegram-seal.png'));
      return { data: this.seal, name: 'fikure-egzi.png', mime: 'image/png' };
    } catch {
      return null;
    }
  }

  /** Dev: long-poll Telegram (TELEGRAM_POLLING=true) so the bot works without a public URL. */
  private async poll() {
    this.polling = true;
    await this.api.call('deleteWebhook', { drop_pending_updates: false });
    this.logger.log('Polling Telegram for updates (dev)');
    let offset = 0;
    while (this.polling) {
      const updates = await this.api.call<TgUpdate[]>('getUpdates', {
        offset,
        timeout: 30,
        allowed_updates: ['message', 'callback_query'],
      });
      if (!updates) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      for (const update of updates) {
        offset = update.update_id + 1;
        await this.handle(update);
      }
    }
  }
}

const toLang = (value: string): BotLang => (value === 'en' ? 'en' : 'am');

const DIVIDER = '━━━━━━━━━━━━━━━';

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** 0969146494 → 0969 14 64 94 */
const prettyPhone = (phone: string) =>
  phone.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})$/, '$1 $2 $3 $4');

function yearsSince(date: Date | string): number {
  const born = new Date(date);
  const now = new Date();
  const beforeBirthday =
    now.getUTCMonth() < born.getUTCMonth() ||
    (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate());
  return now.getUTCFullYear() - born.getUTCFullYear() - (beforeBirthday ? 1 : 0);
}
