import http from 'http'
import type { AddressInfo } from 'net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Request } from '../../lib/Request'
import type { IPicGo } from '../../types'

interface IReceivedRequest {
  method: string
  contentType: string
  body: string
}

const received: IReceivedRequest[] = []
let server: http.Server
let endpoint = ''

const createRequest = (): Request => {
  const ctx = {
    getConfig: () => undefined
  } as unknown as IPicGo
  return new Request(ctx)
}

const lastReceived = (): IReceivedRequest => {
  const last = received[received.length - 1]
  if (last === undefined) {
    throw new Error('the test server received no request')
  }
  return last
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      received.push({
        method: req.method ?? '',
        contentType: req.headers['content-type'] ?? '',
        body: Buffer.concat(chunks).toString('utf8')
      })
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ code: 0 }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/post`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
})

describe('ctx.request `form` option of the old request lib', () => {
  it('sends an object as an urlencoded body', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      form: { csrf: 'abc', foo: 'bar' }
    })

    expect(lastReceived()).toEqual({
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
      body: 'csrf=abc&foo=bar'
    })
  })

  it('encodes keys and values', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      form: { 'a b': 'x&y=z', name: '图片 (1).png', bang: "!'*" }
    })

    const body = lastReceived().body
    expect(body).toBe('a%20b=x%26y%3Dz&name=%E5%9B%BE%E7%89%87%20%281%29.png&bang=%21%27%2A')
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
      'a b': 'x&y=z',
      name: '图片 (1).png',
      bang: "!'*"
    })
  })

  it('stringifies numbers and booleans, keeps null as empty and skips undefined', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      form: { count: 2, ok: false, empty: null, skipped: undefined }
    })

    expect(lastReceived().body).toBe('count=2&ok=false&empty=')
  })

  it('uses bracket notation for nested objects and arrays', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      form: { user: { name: 'picgo' }, tags: ['a', 'b'] }
    })

    const body = lastReceived().body
    expect(Array.from(new URLSearchParams(body))).toEqual([
      ['user[name]', 'picgo'],
      ['tags[0]', 'a'],
      ['tags[1]', 'b']
    ])
  })

  it('sends a string as it is', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      form: 'csrf=abc&foo=bar'
    })

    expect(lastReceived()).toMatchObject({
      contentType: 'application/x-www-form-urlencoded',
      body: 'csrf=abc&foo=bar'
    })
  })

  it.each([
    ['Content-Type'],
    ['content-type'],
    ['contentType'],
    ['ContentType']
  ])('replaces a %s header with the urlencoded content type', async (headerKey) => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      headers: { [headerKey]: 'application/json' },
      form: { foo: 'bar' }
    })

    expect(lastReceived()).toMatchObject({
      contentType: 'application/x-www-form-urlencoded',
      body: 'foo=bar'
    })
  })

  it('keeps the other headers', async () => {
    const headersSeen: http.IncomingHttpHeaders[] = []
    const listener = (req: http.IncomingMessage): void => { headersSeen.push(req.headers) }
    server.prependListener('request', listener)
    try {
      await createRequest().request({
        url: endpoint,
        method: 'POST',
        headers: { Referer: 'https://example.com/', Cookie: 'SESSDATA=1' },
        form: { foo: 'bar' }
      })
    } finally {
      server.removeListener('request', listener)
    }

    expect(headersSeen[0]).toMatchObject({
      referer: 'https://example.com/',
      cookie: 'SESSDATA=1'
    })
  })

  it('prefers `form` over `body`', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      body: 'ignored',
      form: { foo: 'bar' }
    })

    expect(lastReceived().body).toBe('foo=bar')
  })

  it('returns the response like the other old options do', async () => {
    const request = createRequest()

    const text = await request.request({ url: endpoint, method: 'POST', form: { foo: 'bar' } })
    expect(text).toBe('{"code":0}')

    const json = await request.request({ url: endpoint, method: 'POST', form: { foo: 'bar' }, json: true })
    expect(json).toEqual({ code: 0 })

    const full = await request.request({ url: endpoint, method: 'POST', form: { foo: 'bar' }, resolveWithFullResponse: true })
    expect(full).toMatchObject({ statusCode: 200, body: { code: 0 } })
  })

  it('does not treat an undefined `form` as a request body', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      form: undefined,
      body: 'raw-body'
    })

    expect(lastReceived().body).toBe('raw-body')
  })
})

describe('ctx.request body options that already worked', () => {
  it('still sends `body` untouched', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      headers: { contentType: 'text/plain' },
      body: 'hello'
    })

    expect(lastReceived()).toMatchObject({ contentType: 'text/plain', body: 'hello' })
  })

  it('still sends `formData` as multipart', async () => {
    await createRequest().request({
      url: endpoint,
      method: 'POST',
      formData: { foo: 'bar' }
    })

    const last = lastReceived()
    expect(last.contentType).toMatch(/^multipart\/form-data; boundary=/)
    expect(last.body).toContain('name="foo"')
  })
})
