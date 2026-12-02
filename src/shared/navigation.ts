/** 系统浏览器只接收完整的 http(s) URL，不执行文件或自定义协议。 */
export function externalHttpUrl(raw: string): string | null {
  const value = raw.trim()
  if (!/^https?:\/\//i.test(value)) return null
  if ([...value].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return null
    // 不把含账号口令的 URL 交给系统应用。
    if (url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

/** 平台同源页面留在 webview；跨源链接外开；不安全协议直接阻止。 */
export function webviewNavigation(
  currentUrl: string,
  targetUrl: string,
  trustedInitialOrigins: readonly string[] = []
): 'internal' | 'external' | 'blocked' {
  const target = externalHttpUrl(targetUrl)
  if (!target) return 'blocked'
  const current = externalHttpUrl(currentUrl)
  // Only let an initial blank webview load a provider origin configured by the user.
  if (!current && currentUrl === 'about:blank') {
    return trustedInitialOrigins.includes(new URL(target).origin) ? 'internal' : 'external'
  }
  return current && new URL(current).origin === new URL(target).origin ? 'internal' : 'external'
}
