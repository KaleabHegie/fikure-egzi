import { jest } from '@jest/globals';
import { ValidationFailedException } from '../../common/filters/all-exceptions.filter.js';
import type { MembersService } from '../members/members.service.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { TelegramApi, TgMessage } from './telegram-api.js';
import { TelegramBotService } from './telegram-bot.service.js';
import { TEXT } from './telegram.texts.js';

type Fn = (...args: unknown[]) => Promise<unknown>;

describe('TelegramBotService photo', () => {
  const sendMessage = jest.fn<Fn>().mockResolvedValue({});
  const downloadFile = jest.fn<Fn>().mockResolvedValue(Buffer.from('jpeg'));
  const setPhoto = jest.fn<Fn>().mockResolvedValue({});
  let photoOn = true;
  const none = {} as never;
  const service = new TelegramBotService(
    { sendMessage, downloadFile } as unknown as TelegramApi,
    none, // config
    none, // prisma
    { setPhoto } as unknown as MembersService,
    none, // attendance
    none, // courses
    none, // exams
    none, // audit
    none, // registration
    { get: async () => photoOn } as unknown as SettingsService,
  );
  const link = { id: 1, chatId: 42n, phone: '0911', memberId: 7, language: 'en' };
  const who = {
    id: 7,
    memberCode: 'FE-00007',
    firstName: 'A',
    fatherName: 'B',
    grandfatherName: null,
  };
  const photoMessage = (size = 1000) =>
    ({
      photo: [
        { file_id: 'small', file_size: 10 },
        { file_id: 'big', file_size: size },
      ],
    }) as unknown as TgMessage;
  const receive = (message: TgMessage) =>
    (service as unknown as { receivePhoto: Fn }).receivePhoto(link, who, 1, 'en', message);
  const replied = () => sendMessage.mock.calls.at(-1)?.[1];
  const keyboardRows = () =>
    (sendMessage.mock.calls.at(-1)![2] as { keyboard: { text: string }[][] }).keyboard
      .flat()
      .map((b) => b.text);

  beforeEach(() => {
    jest.clearAllMocks();
    photoOn = true;
  });

  it('saves the largest size as the member photo and shows the 📷 button', async () => {
    await receive(photoMessage());
    expect(downloadFile).toHaveBeenCalledWith('big');
    expect(setPhoto).toHaveBeenCalledWith(7, expect.objectContaining({ size: 4 }), null, null);
    expect(replied()).toBe(TEXT.en.photo.saved);
    expect(keyboardRows()).toContain(TEXT.en.menu.photo);
  });

  it('refuses while Settings hides the button, and hides it from the menu', async () => {
    photoOn = false;
    await receive(photoMessage());
    expect(setPhoto).not.toHaveBeenCalled();
    expect(replied()).toBe(TEXT.en.photo.off);
    expect(keyboardRows()).not.toContain(TEXT.en.menu.photo);
  });

  it('says so when the photo is too large or not an image', async () => {
    await receive({
      photo: [{ file_id: 'huge', file_size: 5 * 1024 * 1024 }],
    } as unknown as TgMessage);
    expect(replied()).toBe(TEXT.en.photo.tooLarge);
    await receive({
      document: { file_id: 'doc', mime_type: 'application/pdf', file_size: 10 },
    } as unknown as TgMessage);
    expect(replied()).toBe(TEXT.en.photo.badType);
    setPhoto.mockRejectedValueOnce(
      new ValidationFailedException([{ field: 'photo', messages: ['bad'] }]),
    );
    await receive(photoMessage());
    expect(replied()).toBe(TEXT.en.photo.badType);
    expect(setPhoto).toHaveBeenCalledTimes(1);
  });
});
