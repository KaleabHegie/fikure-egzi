import { describeDevice } from './device'

describe('describeDevice', () => {
  it('knows the Android app', () => {
    expect(
      describeDevice(
        'Mozilla/5.0 (Linux; Android 14; SM-A145F Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toEqual({ kind: 'phone', app: 'androidApp', system: 'Android', browser: null })
  })

  it('knows browsers on phones and computers', () => {
    expect(
      describeDevice('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'),
    ).toMatchObject({ kind: 'phone', app: 'browser', system: 'Android', browser: 'Chrome' })
    expect(
      describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'),
    ).toMatchObject({ kind: 'phone', system: 'iPhone', browser: 'Safari' })
    expect(
      describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'),
    ).toMatchObject({ kind: 'computer', system: 'Windows', browser: 'Edge' })
    expect(describeDevice(null)).toMatchObject({ kind: 'computer', system: null, browser: null })
  })
})
