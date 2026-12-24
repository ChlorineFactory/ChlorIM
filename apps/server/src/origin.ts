// Accept exactly one proxy-supplied authority. Never interpret a chain of hosts,
// credentials or a URL path as the public address of a server.
export function externalOrigin(self: string, trustProxy: boolean, host?: string, proto?: string) {
  if (!trustProxy) return self
  const scheme = proto?.trim().toLowerCase()
  if (scheme !== 'https' && scheme !== 'http') return self
  const authority = host?.trim() ?? new URL(self).host
  if (!authority || /[\s,/@?#\\]/.test(authority)) return self
  try { return new URL(scheme + '://' + authority).origin } catch { return self }
}

export function originPolicy(origins: string[], trustProxy: boolean, secure: boolean) {
  const permitted = new Set(origins)
  return (origin: string | undefined, self: string, host?: string, proto?: string) => {
    if (!origin) return true // Native clients still need credentials.
    if (secure && !origin.startsWith('https://')) return false
    return permitted.has(origin) || origin === externalOrigin(self, trustProxy, host, proto)
  }
}

export function publicUrl(value: string, name: 'CORS_ORIGINS' | 'BRIDGE_PUBLIC_URL') {
  const bridge = name === 'BRIDGE_PUBLIC_URL'
  const protocols = bridge ? ['ws:', 'wss:'] : ['http:', 'https:']
  let url: URL
  try { url = new URL(value) } catch { throw new Error('Invalid ' + name) }
  if (!protocols.includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Invalid ' + name + ': expected an origin without credentials or path')
  }
  return url.origin
}
