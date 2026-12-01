/** What a signed-in device is, read from its browser's user agent. */
export interface DeviceInfo {
  kind: 'phone' | 'computer'
  /** The app on an Android phone, or the browser. */
  app: 'androidApp' | 'browser'
  /** e.g. "Android", "iPhone", "Windows", "Mac". */
  system: string | null
  /** e.g. "Chrome", "Safari"; null for the app. */
  browser: string | null
}

export function describeDevice(userAgent: string | null): DeviceInfo {
  const ua = userAgent ?? ''
  const system = /Android/.test(ua)
    ? 'Android'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /iPad/.test(ua)
        ? 'iPad'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'Mac'
            : /CrOS/.test(ua)
              ? 'ChromeOS'
              : /Linux/.test(ua)
                ? 'Linux'
                : null
  const phone = /Android|iPhone|iPad|Mobile/.test(ua)
  // The Android app runs in a WebView, which says "; wv)".
  if (/Android/.test(ua) && /; wv\)/.test(ua)) return { kind: 'phone', app: 'androidApp', system, browser: null }
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null
  return { kind: phone ? 'phone' : 'computer', app: 'browser', system, browser }
}
