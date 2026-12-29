import { isIP } from 'node:net'

const UPSTREAM_TIMEOUT_MS = 25_000
export const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024
export const MAX_RESPONSE_BODY_BYTES = 4 * 1024 * 1024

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

function parseContentLength(value) {
  const firstValue = Array.isArray(value) ? value[0] : value
  if (typeof firstValue !== 'string' && typeof firstValue !== 'number') return null
  const trimmed = String(firstValue).trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function readRequestBody(req, maxBytes = MAX_REQUEST_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let totalBytes = 0
    let settled = false

    const cleanup = () => {
      req.removeListener?.('data', onData)
      req.removeListener?.('end', onEnd)
      req.removeListener?.('error', onError)
    }

    const onData = chunk => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += buf.byteLength
      if (totalBytes > maxBytes) {
        settled = true
        cleanup()
        req.destroy?.()
        reject(new ProxyError('Request body too large', 413))
        return
      }
      chunks.push(buf)
    }

    const onEnd = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(Buffer.concat(chunks, totalBytes))
    }

    const onError = err => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

async function readResponseBody(response, maxBytes = MAX_RESPONSE_BODY_BYTES) {
  const declaredLength = parseContentLength(response.headers?.get?.('content-length'))
  if (declaredLength !== null && declaredLength > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    throw new ProxyError('Upstream response too large', 502)
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value)
        totalBytes += buf.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new ProxyError('Upstream response too large', 502)
        }
        chunks.push(buf)
      }
      return Buffer.concat(chunks, totalBytes)
    } finally {
      reader.releaseLock?.()
    }
  }

  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > maxBytes) {
    throw new ProxyError('Upstream response too large', 502)
  }
  return buffer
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
  if (hasBody) {
    const declaredRequestLength = parseContentLength(headers.get('content-length') ?? req.headers['content-length'])
    if (declaredRequestLength !== null && declaredRequestLength > MAX_REQUEST_BODY_BYTES) {
      sendJsonError(res, 413, 'Request body too large')
      return
    }
  }

  try {
    const requestBody = hasBody ? await readRequestBody(req, MAX_REQUEST_BODY_BYTES) : undefined
    const response = await fetch(target, {
      method: req.method,
      headers,
      body: requestBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })

    const responseBody = await readResponseBody(response, MAX_RESPONSE_BODY_BYTES)
    res.statusCode = response.status
    copyResponseHeaders(response, res)
    res.end(responseBody)
  } catch (error) {
    if (error instanceof ProxyError) {
      sendJsonError(res, error.statusCode, error.message)
      return
    }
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
