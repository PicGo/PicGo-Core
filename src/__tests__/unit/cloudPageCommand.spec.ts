import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileService } from '../../lib/Cloud/services/FileService'
import { API_BASE_URL } from '../../lib/utils'
import { registerCloudPageCommand } from '../../plugins/commander/cloud/page'
import { withPageBinding } from '../../plugins/commander/cloud/page/state'
import type { IPicGo } from '../../types'

type RequestInput = { url: string; method: string; data?: Record<string, unknown> }

const request = vi.fn<(input: RequestInput) => Promise<unknown>>()
const errors = vi.fn()
let directory: string
let source: string
let previousExitCode: typeof process.exitCode

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation((value: string) => errors(new Error(JSON.parse(value).error.message)))
  previousExitCode = process.exitCode
  directory = await mkdtemp(join(tmpdir(), 'picgo-page-cli-'))
  source = join(directory, 'page.md')
  await writeFile(source, '# Release notes')
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  request.mockReset()
  errors.mockReset()
})

afterEach(async () => {
  process.exitCode = previousExitCode
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

async function run (action: string, ...options: string[]) {
  const ctx = {
    request,
    baseDir: directory,
    getConfig: () => 'token',
    log: { error: errors },
    i18n: { translate: (key: string) => key }
  } as unknown as IPicGo
  const program = new Command()
  registerCloudPageCommand(ctx, program.command('cloud'))
  await program.parseAsync(['node', 'picgo', 'cloud', 'page', action, source, ...options])
}

it('retries a confirmed publication with the same operation key and keeps account bindings separate', async () => {
  const publicationKeys: string[] = []
  const draftUrl = 'https://portal.example.test/author/editor'
  const previewUrl = 'https://portal.example.test/author/private-preview'
  const privateAssets = [{ publicId: 'private-file', fileName: 'cover.png', affectedPageCount: 0, affectedPages: [] }]
  let userId = 'account-one'
  let pageId = ''
  request.mockImplementation(async (input) => {
    const path = new URL(input.url).pathname
    if (path === '/api/profile/me') return { success: true, user: { id: userId } }
    if (path === '/api/pages/inspect-source') {
      expect(input).toMatchObject({ method: 'POST', data: { markdown: '# Release notes', coverPath: null } })
      return { success: true, data: { suggestedTitle: 'Release notes', assetPaths: [] } }
    }
    if (path === '/api/pages' && input.method === 'POST') {
      pageId = String(input.data?.id)
      return { success: true, data: { id: pageId, draftVersion: 0, draft: { title: '', markdown: '', coverPath: null, assets: [] } } }
    }
    if (path === `/api/pages/${pageId}` && input.method === 'GET') {
      return { success: true, data: { id: pageId, draftVersion: 1, draft: { title: 'Release notes' }, publicationVersion: 0, online: false, draftUrl, previewUrl } }
    }
    if (path === `/api/pages/${pageId}/draft`) {
      expect(input.data).toMatchObject({ draftVersion: 0, requireCompleteAssets: true })
      return { success: true, data: { id: pageId, draft: input.data, draftVersion: 1, online: false, publicationVersion: 0, publicUrl: null, draftUrl, previewUrl } }
    }
    if (path === `/api/pages/${pageId}/preflight`) {
      return { success: true, data: { draftVersion: 1, publicationVersion: 0, confirmation: 'receipt', privateAssets } }
    }
    if (path === `/api/pages/${pageId}/publish`) {
      publicationKeys.push(String(input.data?.key))
      expect(input.data).toMatchObject({ draftVersion: 1, publicationVersion: 0, confirmation: 'receipt' })
      if (publicationKeys.length === 1) throw new Error('connection dropped after sending publish')
      return { success: true, data: { id: pageId, online: true, publicUrl: 'https://pages.example.test/p/00000001/' + pageId, publicationVersion: 1 } }
    }
    throw new Error(`Unexpected request: ${input.method} ${path}`)
  })

  await run('save')
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({
    id: pageId, online: false, publicUrl: null, draftUrl, previewUrl
  })
  await run('preflight')
  expect(errors).not.toHaveBeenCalled()
  const preflight = JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))
  const receipt = preflight.confirmation
  expect(receipt).toBe('receipt')
  expect(preflight.privateAssets).toEqual(privateAssets)
  await withPageBinding(directory, `${API_BASE_URL}:${userId}`, await realpath(source), async binding => {
    expect(binding?.preflight).toEqual({ draftVersion: 1, publicationVersion: 0, confirmation: receipt })
  })
  await run('publish', '--confirm', receipt)
  expect(publicationKeys).toHaveLength(1)
  expect(errors).toHaveBeenLastCalledWith(new Error('connection dropped after sending publish'))
  await run('status')
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({
    pending: { key: publicationKeys[0] }, draftUrl, previewUrl
  })
  expect(publicationKeys[0]).not.toBe(receipt)
  await run('status', '--forget-pending', 'stale-key')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_PENDING'))
  await run('publish', '--confirm', receipt)
  expect(publicationKeys).toEqual([publicationKeys[0], publicationKeys[0]])
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({ id: pageId, online: true })

  userId = 'account-two'
  await run('status')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_MISSING'))
  expect(publicationKeys).toHaveLength(2)
})

it('keeps the original page binding when a new page is rejected at the page limit', async () => {
  const draft = { title: 'Release notes', markdown: '# Release notes', coverPath: null, assets: [] }
  const links = {
    draftUrl: 'https://portal.example.test/author/draft',
    previewUrl: 'https://portal.example.test/author/preview'
  }
  const created = { id: '', draftVersion: 0, publicationVersion: 0, online: false, publicUrl: null, draft, ...links }
  let saved = false
  request.mockImplementation(async ({ method, url, data }) => {
    const path = new URL(url).pathname
    if (path === '/api/profile/me') return { success: true, user: { id: 'author' } }
    if (path === '/api/pages/inspect-source') return { success: true, data: { suggestedTitle: draft.title, assetPaths: [] } }
    if (method === 'POST' && path === '/api/pages') {
      if (saved) {
        expect(data?.id).not.toBe(created.id)
        throw { response: { status: 409, body: { code: 'PAGE_COUNT_LIMIT', message: 'Page limit reached' } } }
      }
      created.id = String(data?.id)
      return { success: true, data: { ...created, draft: { ...draft, title: '', markdown: '' } } }
    }
    if (method === 'PUT' && path === `/api/pages/${created.id}/draft`) {
      saved = true
      return { success: true, data: { ...created, draftVersion: 1 } }
    }
    if (method === 'GET' && path === `/api/pages/${created.id}`) {
      return { success: true, data: { ...created, draftVersion: 1 } }
    }
    throw new Error(`Unexpected request: ${method} ${path}`)
  })

  await run('save')
  expect(errors).not.toHaveBeenCalled()
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject(links)
  await run('save', '--new-page')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_COUNT_LIMIT'))
  expect(process.exitCode).toBe(1)
  await run('status')
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({ id: created.id, draftVersion: 1, ...links })
})

it('reuses unchanged files and lets Hub identify which saved bindings to refresh', async () => {
  const path = 'photo.png'
  const markdown = `![Photo](./${path})`
  await writeFile(source, markdown)
  await writeFile(join(directory, path), 'image fixture')
  const upload = vi.spyOn(FileService.prototype, 'uploadPrivate')
    .mockResolvedValueOnce('old-asset').mockResolvedValueOnce('new-asset')
  let id = ''
  let draftVersion = 0
  let draft: Record<string, unknown> = { title: '', markdown: '', coverPath: null, assets: [] }
  let unavailable = false
  request.mockImplementation(async ({ method, url, data }) => {
    const endpoint = new URL(url).pathname
    if (endpoint === '/api/profile/me') return { success: true, user: { id: 'author' } }
    if (endpoint === '/api/pages/inspect-source') return { success: true, data: { suggestedTitle: '', assetPaths: [path] } }
    if (method === 'POST' && endpoint === '/api/pages') id = String(data?.id)
    else if (method === 'PUT' && endpoint === `/api/pages/${id}/draft`) {
      if (unavailable) throw { response: { status: 409, body: {
        code: 'PAGE_ASSET_UNAVAILABLE', message: 'Asset unavailable', details: { paths: [path] }
      } } }
      draft = data ?? draft
      draftVersion++
    } else if (method !== 'GET' || endpoint !== `/api/pages/${id}`) throw new Error(`Unexpected request: ${method} ${endpoint}`)
    return { success: true, data: { id, draft, draftVersion, publicationVersion: 0, online: false, draftUrl: null, previewUrl: null } }
  })

  await run('save')
  await run('save')
  expect(upload).toHaveBeenCalledTimes(1)
  expect(errors).not.toHaveBeenCalled()
  expect(request.mock.calls.some(([{ url }]) => url.includes('/album-items/'))).toBe(false)

  unavailable = true
  await run('save')
  expect(upload).toHaveBeenCalledTimes(1)
  expect(errors).toHaveBeenLastCalledWith(new Error('Asset unavailable'))
  unavailable = false
  await run('save')
  expect(upload).toHaveBeenCalledTimes(2)
  expect(draft.assets).toEqual([{ path, publicId: 'new-asset' }])
})

it('requires a current preflight and explicit confirmation for a text-only page and its withdrawal', async () => {
  let pageId = ''
  let draftVersion = 0
  let markdown = ''
  const publish = vi.fn()
  const withdraw = vi.fn()
  request.mockImplementation(async ({ method, url, data }) => {
    const path = new URL(url).pathname
    if (path === '/api/profile/me') return { success: true, user: { id: 'author' } }
    if (path === '/api/pages/inspect-source') {
      return { success: true, data: { suggestedTitle: String(data?.markdown).replace(/^# /, ''), assetPaths: [] } }
    }
    if (method === 'POST' && path === '/api/pages') pageId = String(data?.id)
    const pagePath = '/api/pages/' + pageId
    if (method === 'PUT' && path === pagePath + '/draft') {
      expect(data?.draftVersion).toBe(draftVersion)
      markdown = String(data?.markdown)
      draftVersion++
    } else if (path === pagePath + '/preflight') {
      return { success: true, data: { draftVersion, publicationVersion: 0, confirmation: null, privateAssets: [] } }
    } else if (path === pagePath + '/publish') {
      publish(data)
    } else if (path === pagePath + '/withdraw') {
      withdraw(data)
    } else if (path !== '/api/pages' && path !== pagePath) {
      throw new Error(`Unexpected request: ${method} ${path}`)
    }
    const draft = { title: markdown.replace(/^# /, ''), markdown, coverPath: null, assets: [] }
    const online = publish.mock.calls.length > 0 && withdraw.mock.calls.length === 0
    return { success: true, data: { id: pageId, draft, draftVersion, online, publicationVersion: publish.mock.calls.length, draftUrl: null, previewUrl: null } }
  })

  await run('save')
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({ draftUrl: null, previewUrl: null })
  await run('publish', '--confirm')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_PREFLIGHT'))
  await run('preflight')
  const reviewed = String(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0])).draftVersion)
  await run('publish')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_CONFIRM'))
  expect(publish).not.toHaveBeenCalled()

  await writeFile(source, '# Revised release notes')
  await run('save')
  expect(draftVersion).toBe(2)
  await run('publish', '--confirm')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_PREFLIGHT'))
  expect(publish).not.toHaveBeenCalled()

  await writeFile(source, '# Unfinished local edits')
  await run('status')
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({
    draftTitle: 'Revised release notes', draftVersion: 2
  })
  await run('preflight')
  const fresh = String(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0])).draftVersion)
  await run('publish', '--confirm', reviewed)
  expect(publish).not.toHaveBeenCalled()
  await run('publish', '--confirm', fresh)
  expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ draftVersion: 2, confirmation: null }))
  await run('withdraw')
  expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_CONFIRM'))
  expect(withdraw).not.toHaveBeenCalled()
  await run('withdraw', '--confirm', '0')
  expect(withdraw).not.toHaveBeenCalled()
  await run('withdraw', '--confirm', '1')
  expect(withdraw).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ publicationVersion: 1 }))
})

it('rebinds a moved file without writing cloud content and preserves the binding if the target is unavailable', async () => {
  const id = 'da7710e1-3b32-4f81-a3f7-b831ddbbb751'
  const detail = { id, draftVersion: 4, publicationVersion: 2, online: true, draft: { title: 'Saved', markdown: 'Saved', coverPath: null, assets: [] } }
  request.mockImplementation(async ({ method, url }) => {
    expect(method).toBe('GET')
    const path = new URL(url).pathname
    if (path === '/api/profile/me') return { success: true, user: { id: 'author' } }
    if (path.endsWith(id)) return { success: true, data: detail }
    throw Object.assign(new Error('Missing'), { response: { status: 404, body: { code: 'NOT_FOUND', message: 'Missing' } } })
  })
  await run('bind', '--page', id)
  await run('bind', '--page', '00000000-0000-4000-8000-000000000001')
  expect(JSON.parse(String(vi.mocked(console.error).mock.lastCall?.[0])).error.code).toBe('NOT_FOUND')
  await run('status')
  expect(JSON.parse(String(vi.mocked(console.log).mock.lastCall?.[0]))).toMatchObject({ id, draftVersion: 4 })
})
