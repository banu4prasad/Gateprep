import { isIP } from 'node:net'

const UPSTREAM_TIMEOUT_MS = 25_000

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const STRIPPED_REQUEST_HEADERS = new Set([
  'x-proxy-secret',
  'x-client-ip',
])

class ProxyError extends Error {
  constructor(message, statusCode) {
    super(message)
    this.name = 'ProxyError'
    this.statusCode = statusCode
  }
}

function sendJsonError(res, statusCode, detail) {
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ detail }))
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function buildTargetUrl(req) {
  const base = process.env.API_PROXY_TARGET || process.env.BACKEND_URL
  if (!base) {
    throw new ProxyError('Proxy is not configured', 500)
  }

  const incoming = new URL(req.url, 'http://localhost')
  const path = incoming.searchParams.get('path') || ''
  incoming.searchParams.delete('path')

  // Reject paths that contain a protocol scheme — these cause
  // `new URL(path, base)` to ignore the base entirely per the WHATWG
  // URL spec, enabling SSRF to arbitrary hosts.
  if (/^[a-zA-Z][a-zA-Z0-9+\-.]*:/.test(path) || path.includes('://')) {
    throw new ProxyError('Invalid proxy path', 400)
  }

  const normalizedBase = `${base.replace(/\/+$/, '')}/`
  let baseUrl
  try {
    baseUrl = new URL(normalizedBase)
  } catch {
    throw new ProxyError('Proxy is not configured', 500)
  }

  let target
  try {
    target = new URL(path.replace(/^\/+/, ''), normalizedBase)
  } catch {
    throw new ProxyError('Invalid proxy path', 400)
  }

  // Defence-in-depth: verify the resolved URL still points at our backend
  // and stays within any configured base path prefix.
  if (
    target.origin !== baseUrl.origin ||
    !target.pathname.startsWith(baseUrl.pathname)
  ) {
    throw new ProxyError('Invalid proxy path', 400)
  }

  incoming.searchParams.forEach((value, key) => {
    target.searchParams.append(key, value)
  })

  return target
}

function copyResponseHeaders(response, res) {
  response.headers.forEach((value, key) => {
    const lowerKey = key.toLowerCase()
    if (lowerKey !== 'set-cookie' && !HOP_BY_HOP_HEADERS.has(lowerKey)) {
      res.setHeader(key, value)
    }
  })

  const cookies = response.headers.getSetCookie?.()
  if (cookies?.length) {
    res.setHeader('set-cookie', cookies)
    return
  }

  const cookie = response.headers.get('set-cookie')
  if (cookie) {
    res.setHeader('set-cookie', cookie)
  }
}

export default async function handler(req, res) {
  let target
  try {
    target = buildTargetUrl(req)
  } catch (error) {
    const statusCode = error instanceof ProxyError ? error.statusCode : 400
    const detail = error instanceof ProxyError ? error.message : 'Invalid proxy path'
    sendJsonError(res, statusCode, detail)
    return
  }

  const headers = new Headers()
  let realIp = ''
  for (const [key, value] of Object.entries(req.headers)) {
    const lowerKey = key.toLowerCase()
    if (value === undefined) continue
    if (lowerKey === 'x-real-ip') {
      const firstValue = Array.isArray(value) ? value[0] : value
      const candidate = String(firstValue ?? '').trim()
      realIp = isIP(candidate) !== 0 ? candidate : ''
    }
    if (!HOP_BY_HOP_HEADERS.has(lowerKey) && !STRIPPED_REQUEST_HEADERS.has(lowerKey)) {
      headers.set(key, Array.isArray(value) ? value.join(', ') : value)
    }
  }

  const proxySecret = process.env.PROXY_SHARED_SECRET
  if (proxySecret && realIp) {
    headers.set('x-proxy-secret', proxySecret)
    headers.set('x-client-ip', realIp)
  }

  const hasBody = !['GET', 'HEAD'].includes(req.method)
  try {
    const requestBody = hasBody ? await readRequestBody(req) : undefined
    const response = await fetch(target, {
      method: req.method,
      headers,
      body: requestBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })

    const responseBody = Buffer.from(await response.arrayBuffer())
    res.statusCode = response.status
    copyResponseHeaders(response, res)
    res.end(responseBody)
  } catch (error) {
    const isTimeout =
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === 'TimeoutError'
    sendJsonError(
      res,
      isTimeout ? 504 : 502,
      isTimeout ? 'Backend request timed out' : 'Backend service unavailable',
    )
  }
}
