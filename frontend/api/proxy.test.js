import { EventEmitter } from 'node:events'
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import handler, {
  buildTargetUrl,
  MAX_REQUEST_BODY_BYTES,
  MAX_RESPONSE_BODY_BYTES,
} from './proxy.js'

const BACKEND = 'https://real-backend.hf.space'

/**
 * Build a minimal mock request object that mirrors what Vercel passes to
 * serverless handlers — just enough for buildTargetUrl to work.
 */
function fakeReq(path) {
  return { url: `/api/proxy?path=${encodeURIComponent(path)}` }
}

beforeAll(() => {
  process.env.API_PROXY_TARGET = BACKEND
})

afterAll(() => {
  delete process.env.API_PROXY_TARGET
})

// ── Payloads that MUST be allowed (legitimate routes) ────────────

describe('buildTargetUrl — allowed paths', () => {
  const allowed = [
    ['auth/login', `${BACKEND}/auth/login`],
    ['tests/5/results', `${BACKEND}/tests/5/results`],
    // double-slash is treated as a same-origin relative path
    ['//attacker.example.com/steal', `${BACKEND}/attacker.example.com/steal`],
    // bare hostname without scheme is a normal path segment
    ['evil.com/steal', `${BACKEND}/evil.com/steal`],
    // hostname with userinfo-style @ is just a path segment
    ['real-backend.hf.space@attacker.example.com/steal', `${BACKEND}/real-backend.hf.space@attacker.example.com/steal`],
    // ISO timestamp with colon should not false-positive
    ['2026-07-15T10:00:00/results', `${BACKEND}/2026-07-15T10:00:00/results`],
  ]

  it.each(allowed)('allows "%s" → %s', (path, expectedHref) => {
    const target = buildTargetUrl(fakeReq(path))
    expect(target.href).toBe(expectedHref)
  })
})

// ── Payloads that MUST be blocked (SSRF attempts) ────────────────

describe('buildTargetUrl — blocked paths', () => {
  const blocked = [
    'http://attacker.example.com/steal',
    'HTTP://attacker.example.com/steal',
    'https://attacker.example.com/steal',
    'javascript:alert(1)',
    'data:text/html,evil',
    'ftp://attacker.example.com/exfil',
    // double backslash — WHATWG URL parser treats \\ as // for special
    // schemes, so this resolves as a network-path reference with
    // attacker.example.com as the host. Layer 1 (regex) does not catch
    // this; layer 2 (origin check) does.
    '\\\\attacker.example.com/steal',
    // null-byte / control-character smuggling attempts
    'ht\ttp://attacker.example.com/steal',
  ]

  it.each(blocked)('blocks "%s"', (path) => {
    expect(() => buildTargetUrl(fakeReq(path))).toThrow('Invalid proxy path')
  })
})

// ── Edge cases ───────────────────────────────────────────────────

describe('buildTargetUrl — edge cases', () => {
  it('rejects when API_PROXY_TARGET is not set without exposing env var names', () => {
    const savedTarget = process.env.API_PROXY_TARGET
    const savedBackend = process.env.BACKEND_URL
    delete process.env.API_PROXY_TARGET
    delete process.env.BACKEND_URL
    try {
      let caught
      try {
        buildTargetUrl(fakeReq('auth/login'))
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      expect(caught.message).toBe('Proxy is not configured')
      expect(caught.message).not.toMatch(/API_PROXY_TARGET|BACKEND_URL/)
    } finally {
      if (savedTarget !== undefined) process.env.API_PROXY_TARGET = savedTarget
      if (savedBackend !== undefined) process.env.BACKEND_URL = savedBackend
    }
  })

  it('keeps paths within a path-prefixed API_PROXY_TARGET and blocks escapes', () => {
    const saved = process.env.API_PROXY_TARGET
    process.env.API_PROXY_TARGET = `${BACKEND}/api/v1`
    try {
      expect(buildTargetUrl(fakeReq('auth/login')).href).toBe(
        `${BACKEND}/api/v1/auth/login`,
      )
      expect(buildTargetUrl(fakeReq('')).href).toBe(`${BACKEND}/api/v1/`)

      for (const escapePath of [
        '../admin',
        '../../admin',
        '%2e%2e/admin',
        '%2e%2e/%2e%2e/admin',
        'v1/../../admin',
      ]) {
        expect(() => buildTargetUrl(fakeReq(escapePath))).toThrow(
          'Invalid proxy path',
        )
      }
    } finally {
      process.env.API_PROXY_TARGET = saved
    }
  })

  it('passes through extra query params', () => {
    const req = { url: '/api/proxy?path=tests&page=2&limit=10' }
    const target = buildTargetUrl(req)
    expect(target.searchParams.get('page')).toBe('2')
    expect(target.searchParams.get('limit')).toBe('10')
  })

  it('handles empty path gracefully', () => {
    const target = buildTargetUrl(fakeReq(''))
    expect(target.origin).toBe(new URL(BACKEND).origin)
  })
})

function createMockReq(path, { method = 'GET', headers = {}, body, streamError } = {}) {
  const req = new EventEmitter()
  req.url = `/api/proxy?path=${encodeURIComponent(path)}`
  req.method = method
  req.headers = headers

  if (!['GET', 'HEAD'].includes(method)) {
    queueMicrotask(() => {
      if (streamError) {
        req.emit('error', streamError)
        return
      }
      if (body !== undefined) {
        req.emit('data', Buffer.from(body))
      }
      req.emit('end')
    })
  }

  return req
}

function createMockRes() {
  const headers = new Map()
  return {
    statusCode: 200,
    body: undefined,
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value)
    },
    getHeader(name) {
      return headers.get(name.toLowerCase())
    },
    end(chunk) {
      this.body = chunk
    },
    json() {
      return JSON.parse(Buffer.isBuffer(this.body) ? this.body.toString('utf8') : this.body)
    },
  }
}

describe('handler', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns 502 JSON when upstream fetch throws', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('ECONNREFUSED'))
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('auth/login')
    const res = createMockRes()

    await handler(req, res)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    expect(res.statusCode).toBe(502)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.json()).toEqual({ detail: 'Backend service unavailable' })
  })

  it('returns 504 JSON when upstream fetch rejects with TimeoutError', async () => {
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    const fetchMock = vi.fn().mockRejectedValueOnce(timeoutErr)
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('auth/login')
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(504)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.json()).toEqual({ detail: 'Backend request timed out' })
  })

  it('returns 502 JSON without throwing when response.arrayBuffer() rejects', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'x-upstream': '1', 'content-type': 'text/plain' }),
      arrayBuffer: vi.fn().mockRejectedValueOnce(new Error('stream aborted')),
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests')
    const res = createMockRes()

    await expect(handler(req, res)).resolves.toBeUndefined()
    expect(res.statusCode).toBe(502)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.getHeader('x-upstream')).toBeUndefined()
    expect(res.json()).toEqual({ detail: 'Backend service unavailable' })
  })

  it('returns 504 JSON without throwing when response.arrayBuffer() rejects with TimeoutError', async () => {
    const timeoutErr = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      arrayBuffer: vi.fn().mockRejectedValueOnce(timeoutErr),
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests')
    const res = createMockRes()

    await expect(handler(req, res)).resolves.toBeUndefined()
    expect(res.statusCode).toBe(504)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.json()).toEqual({ detail: 'Backend request timed out' })
  })

  it('returns 502 JSON when reading the request body fails', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('auth/login', {
      method: 'POST',
      streamError: new Error('client disconnected'),
    })
    const res = createMockRes()

    await expect(handler(req, res)).resolves.toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(502)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.json()).toEqual({ detail: 'Backend service unavailable' })
  })

  it('returns 500 JSON without leaking env var names when proxy target is missing', async () => {
    const savedTarget = process.env.API_PROXY_TARGET
    const savedBackend = process.env.BACKEND_URL
    delete process.env.API_PROXY_TARGET
    delete process.env.BACKEND_URL
    try {
      const req = createMockReq('auth/login')
      const res = createMockRes()

      await handler(req, res)

      expect(res.statusCode).toBe(500)
      expect(res.getHeader('content-type')).toBe('application/json')
      const payload = res.json()
      expect(payload).toEqual({ detail: 'Proxy is not configured' })
      expect(payload.detail).not.toMatch(/API_PROXY_TARGET|BACKEND_URL/)
    } finally {
      if (savedTarget !== undefined) process.env.API_PROXY_TARGET = savedTarget
      if (savedBackend !== undefined) process.env.BACKEND_URL = savedBackend
    }
  })

  it('returns 400 JSON for an invalid proxy path', async () => {
    const req = createMockReq('http://attacker.example.com/steal')
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(400)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.json()).toEqual({ detail: 'Invalid proxy path' })
  })

  it('forwards status, headers, and body on upstream success', async () => {
    const payload = Buffer.from(JSON.stringify({ ok: true }))
    const responseHeaders = new Headers({ 'content-type': 'application/json', 'x-req-id': '42' })
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 201,
      headers: responseHeaders,
      arrayBuffer: vi.fn().mockResolvedValueOnce(
        payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
      ),
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"email":"a@b.com"}',
    })
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(201)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.getHeader('x-req-id')).toBe('42')
    expect(res.json()).toEqual({ ok: true })
  })

  it('forwards X-Proxy-Secret and X-Client-IP from x-real-ip when configured', async () => {
    const savedSecret = process.env.PROXY_SHARED_SECRET
    process.env.PROXY_SHARED_SECRET = 'shared-proxy-secret'
    try {
      const payload = Buffer.from(JSON.stringify({ ok: true }))
      const fetchMock = vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        ),
      })
      vi.stubGlobal('fetch', fetchMock)

      const req = createMockReq('auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-real-ip': '203.0.113.88',
          'x-client-ip': '198.51.100.1',
          'x-proxy-secret': 'spoofed-secret',
        },
        body: '{}',
      })
      const res = createMockRes()

      await handler(req, res)

      const forwardedHeaders = fetchMock.mock.calls[0][1].headers
      expect(forwardedHeaders.get('x-proxy-secret')).toBe('shared-proxy-secret')
      expect(forwardedHeaders.get('x-client-ip')).toBe('203.0.113.88')
    } finally {
      if (savedSecret === undefined) delete process.env.PROXY_SHARED_SECRET
      else process.env.PROXY_SHARED_SECRET = savedSecret
    }
  })

  it('strips client-supplied X-Proxy-Secret and X-Client-IP when unconfigured or x-real-ip missing', async () => {
    const savedSecret = process.env.PROXY_SHARED_SECRET
    delete process.env.PROXY_SHARED_SECRET
    try {
      const payload = Buffer.from(JSON.stringify({ ok: true }))
      const fetchMock = vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        ),
      })
      vi.stubGlobal('fetch', fetchMock)

      const req = createMockReq('auth/login', {
        method: 'GET',
        headers: {
          'x-client-ip': '198.51.100.1',
          'x-proxy-secret': 'spoofed-secret',
        },
      })
      const res = createMockRes()

      await handler(req, res)

      const forwardedHeaders = fetchMock.mock.calls[0][1].headers
      expect(forwardedHeaders.get('x-proxy-secret')).toBeNull()
      expect(forwardedHeaders.get('x-client-ip')).toBeNull()
    } finally {
      if (savedSecret === undefined) delete process.env.PROXY_SHARED_SECRET
      else process.env.PROXY_SHARED_SECRET = savedSecret
    }
  })

  it('strips spoofed headers and omits proxy auth headers when x-real-ip is absent even if secret is set', async () => {
    const savedSecret = process.env.PROXY_SHARED_SECRET
    process.env.PROXY_SHARED_SECRET = 'shared-proxy-secret'
    try {
      const payload = Buffer.from(JSON.stringify({ ok: true }))
      const fetchMock = vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        ),
      })
      vi.stubGlobal('fetch', fetchMock)

      const req = createMockReq('auth/login', {
        method: 'GET',
        headers: {
          'x-client-ip': '198.51.100.1',
          'x-proxy-secret': 'spoofed-secret',
        },
      })
      const res = createMockRes()

      await handler(req, res)

      const forwardedHeaders = fetchMock.mock.calls[0][1].headers
      expect(forwardedHeaders.get('x-proxy-secret')).toBeNull()
      expect(forwardedHeaders.get('x-client-ip')).toBeNull()
    } finally {
      if (savedSecret === undefined) delete process.env.PROXY_SHARED_SECRET
      else process.env.PROXY_SHARED_SECRET = savedSecret
    }
  })

  it('accepts a valid IPv6 x-real-ip and trims whitespace', async () => {
    const savedSecret = process.env.PROXY_SHARED_SECRET
    process.env.PROXY_SHARED_SECRET = 'shared-proxy-secret'
    try {
      const payload = Buffer.from(JSON.stringify({ ok: true }))
      const fetchMock = vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        ),
      })
      vi.stubGlobal('fetch', fetchMock)

      const req = createMockReq('auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-real-ip': ' 2001:db8:abcd:1234::1 ',
        },
        body: '{}',
      })
      const res = createMockRes()

      await handler(req, res)

      const forwardedHeaders = fetchMock.mock.calls[0][1].headers
      expect(forwardedHeaders.get('x-proxy-secret')).toBe('shared-proxy-secret')
      expect(forwardedHeaders.get('x-client-ip')).toBe('2001:db8:abcd:1234::1')
    } finally {
      if (savedSecret === undefined) delete process.env.PROXY_SHARED_SECRET
      else process.env.PROXY_SHARED_SECRET = savedSecret
    }
  })

  it.each([
    'not-an-ip',
    '203.0.113.10, 76.76.21.21',
    '   ',
  ])('omits X-Proxy-Secret and X-Client-IP when x-real-ip is invalid (%s)', async (badIp) => {
    const savedSecret = process.env.PROXY_SHARED_SECRET
    process.env.PROXY_SHARED_SECRET = 'shared-proxy-secret'
    try {
      const payload = Buffer.from(JSON.stringify({ ok: true }))
      const fetchMock = vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        ),
      })
      vi.stubGlobal('fetch', fetchMock)

      const req = createMockReq('auth/login', {
        method: 'GET',
        headers: {
          'x-real-ip': badIp,
          'x-client-ip': '198.51.100.1',
          'x-proxy-secret': 'spoofed-secret',
        },
      })
      const res = createMockRes()

      await handler(req, res)

      const forwardedHeaders = fetchMock.mock.calls[0][1].headers
      expect(forwardedHeaders.get('x-proxy-secret')).toBeNull()
      expect(forwardedHeaders.get('x-client-ip')).toBeNull()
    } finally {
      if (savedSecret === undefined) delete process.env.PROXY_SHARED_SECRET
      else process.env.PROXY_SHARED_SECRET = savedSecret
    }
  })

  it('uses the trimmed first element when x-real-ip is an array and rejects invalid first elements', async () => {
    const savedSecret = process.env.PROXY_SHARED_SECRET
    process.env.PROXY_SHARED_SECRET = 'shared-proxy-secret'
    try {
      const payload = Buffer.from(JSON.stringify({ ok: true }))
      const makeOkResponse = () => ({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
        ),
      })
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(makeOkResponse())
        .mockResolvedValueOnce(makeOkResponse())
      vi.stubGlobal('fetch', fetchMock)

      const validArrayReq = createMockReq('auth/login', {
        method: 'GET',
        headers: {
          'x-real-ip': [' 203.0.113.88 ', '198.51.100.1'],
        },
      })
      await handler(validArrayReq, createMockRes())
      const validHeaders = fetchMock.mock.calls[0][1].headers
      expect(validHeaders.get('x-proxy-secret')).toBe('shared-proxy-secret')
      expect(validHeaders.get('x-client-ip')).toBe('203.0.113.88')

      const invalidFirstReq = createMockReq('auth/login', {
        method: 'GET',
        headers: {
          'x-real-ip': ['not-an-ip', '203.0.113.88'],
          'x-client-ip': '198.51.100.1',
          'x-proxy-secret': 'spoofed-secret',
        },
      })
      await handler(invalidFirstReq, createMockRes())
      const invalidHeaders = fetchMock.mock.calls[1][1].headers
      expect(invalidHeaders.get('x-proxy-secret')).toBeNull()
      expect(invalidHeaders.get('x-client-ip')).toBeNull()
    } finally {
      if (savedSecret === undefined) delete process.env.PROXY_SHARED_SECRET
      else process.env.PROXY_SHARED_SECRET = savedSecret
    }
  })

  it('returns 413 JSON without calling fetch when request content-length exceeds limit', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests/1/save', {
      method: 'POST',
      headers: { 'content-length': String(MAX_REQUEST_BODY_BYTES + 1) },
      body: '{}',
    })
    const res = createMockRes()

    await handler(req, res)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(413)
    expect(res.getHeader('content-type')).toBe('application/json')
    expect(res.json()).toEqual({ detail: 'Request body too large' })
  })

  it('returns 413 JSON and destroys stream when streamed request body exceeds limit without content-length', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const req = new EventEmitter()
    req.url = '/api/proxy?path=tests%2F1%2Fsave'
    req.method = 'POST'
    req.headers = {}
    req.destroy = vi.fn()

    queueMicrotask(() => {
      req.emit('data', Buffer.alloc(MAX_REQUEST_BODY_BYTES))
      req.emit('data', Buffer.alloc(1))
      req.emit('end')
    })

    const res = createMockRes()
    await handler(req, res)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(req.destroy).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(413)
    expect(res.json()).toEqual({ detail: 'Request body too large' })
  })

  it('returns 502 JSON and cancels body when upstream content-length exceeds response limit', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-length': String(MAX_RESPONSE_BODY_BYTES + 1) }),
      body: { cancel },
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests')
    const res = createMockRes()

    await handler(req, res)

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(502)
    expect(res.json()).toEqual({ detail: 'Upstream response too large' })
  })

  it('returns 502 JSON and cancels reader when streamed upstream response exceeds limit', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined)
    const releaseLock = vi.fn()
    let readCount = 0
    const reader = {
      read: vi.fn(async () => {
        readCount += 1
        if (readCount === 1) return { done: false, value: Buffer.alloc(MAX_RESPONSE_BODY_BYTES) }
        if (readCount === 2) return { done: false, value: Buffer.alloc(1) }
        return { done: true, value: undefined }
      }),
      cancel,
      releaseLock,
    }
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: { getReader: () => reader },
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests')
    const res = createMockRes()

    await handler(req, res)

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(releaseLock).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(502)
    expect(res.json()).toEqual({ detail: 'Upstream response too large' })
  })

  it('streams upstream response body cleanly when within limit', async () => {
    const chunks = [Buffer.from('{"ok":'), Buffer.from('true}')]
    let index = 0
    const reader = {
      read: vi.fn(async () =>
        index < chunks.length
          ? { done: false, value: chunks[index++] }
          : { done: true, value: undefined },
      ),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    }
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: { getReader: () => reader },
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests')
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })
    expect(releaseLockCount(reader)).toBe(1)
  })

  it('returns 502 JSON when fallback arrayBuffer() exceeds response limit', async () => {
    const oversized = Buffer.alloc(MAX_RESPONSE_BODY_BYTES + 1)
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      arrayBuffer: vi.fn().mockResolvedValueOnce(
        oversized.buffer.slice(oversized.byteOffset, oversized.byteOffset + oversized.byteLength),
      ),
    })
    vi.stubGlobal('fetch', fetchMock)

    const req = createMockReq('tests')
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(502)
    expect(res.json()).toEqual({ detail: 'Upstream response too large' })
  })
})

function releaseLockCount(reader) {
  return reader.releaseLock.mock.calls.length
}
