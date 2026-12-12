import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PageError } from '../../lib/Cloud/services/page/errors'
import { PageErrorCode, PageStatus } from '../../types'
import { createFakeContext, FakeHub, hubError } from './helpers/pageFixtures'
import type { IFakeContext } from './helpers/pageFixtures'

let directory: string
let hub: FakeHub
let fake: IFakeContext
let pageId: string

const expectPageError = async (promise: Promise<unknown>, code: PageErrorCode): Promise<PageError> => {
  const error = await promise.catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(PageError)
  expect((error as PageError).code).toBe(code)
  return error as PageError
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'picgo-page-by-id-'))
  await mkdir(path.join(directory, '.picgo'))
  await writeFile(path.join(directory, 'post.md'), '# Post')
  hub = new FakeHub()
  // The page is saved from another machine; this context only knows its ID.
  const author = createFakeContext({ baseDir: path.join(directory, '.picgo'), hub })
  pageId = (await author.page.save(path.join(directory, 'post.md'), { approvedFiles: [] })).page.id
  await mkdir(path.join(directory, 'desktop'))
  fake = createFakeContext({ baseDir: path.join(directory, 'desktop'), hub })
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('publishPage and withdrawPage', () => {
  it('publish and withdraw a page by ID without a local file', async () => {
    const published = await fake.page.publishPage(pageId.toUpperCase(), { expectedDraftVersion: 1, expectedPublicationVersion: 0 })
    expect(published).toMatchObject({
      markdownPath: null,
      cacheWindowSeconds: 60,
      page: { id: pageId, online: true, status: PageStatus.Online, publicationVersion: 1, lastPublishedDraftVersion: 1, hasUnpublishedChanges: false }
    })
    expect(hub.pathCalls('POST', '/publish')[0].data).toEqual({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), publicationVersion: 0, draftVersion: 1 })

    const withdrawn = await fake.page.withdrawPage(pageId, { expectedPublicationVersion: 1 })
    expect(withdrawn.page).toMatchObject({ online: false, status: PageStatus.Offline, publicationVersion: 2 })
    // Already offline: nothing is sent.
    expect((await fake.page.withdrawPage(pageId)).page.publicationVersion).toBe(2)
    expect(hub.pathCalls('POST', '/withdraw')).toHaveLength(1)

    // Each call uses a fresh key.
    await fake.page.publishPage(pageId)
    const keys = hub.pathCalls('POST', '/publish').map(call => call.data?.key)
    expect(new Set(keys).size).toBe(2)
  })

  it('refuses stale versions with typed conflicts', async () => {
    const draft = await expectPageError(fake.page.publishPage(pageId, { expectedDraftVersion: 0 }), PageErrorCode.DraftConflict)
    expect(draft.details).toMatchObject({ draftVersion: 1, expectedDraftVersion: 0 })
    await expectPageError(fake.page.publishPage(pageId, { expectedPublicationVersion: 3 }), PageErrorCode.PublicationConflict)
    await fake.page.publishPage(pageId)
    await expectPageError(fake.page.withdrawPage(pageId, { expectedPublicationVersion: 0 }), PageErrorCode.PublicationConflict)
    expect(hub.pathCalls('POST', '/withdraw')).toEqual([])
  })

  it('maps Hub publication conflicts and missing pages', async () => {
    hub.failures.set(`POST /api/pages/${pageId}/publish`, hubError(409, 'PAGE_PUBLICATION_CONFLICT'))
    await expectPageError(fake.page.publishPage(pageId), PageErrorCode.PublicationConflict)
    expect(hub.pathCalls('POST', '/publish')).toHaveLength(1)
    await expectPageError(fake.page.publishPage('00000000-0000-4000-8000-000000000000'), PageErrorCode.NotFound)
    await expectPageError(fake.page.publishPage('nope'), PageErrorCode.InvalidPageId)
  })

  it('refuses accounts without page authoring', async () => {
    hub.pageAuthoringEnabled = false
    await expectPageError(fake.page.publishPage(pageId), PageErrorCode.AuthoringDisabled)
    hub.pageAuthoringEnabled = undefined
    hub.forbidPages = true
    const error = await expectPageError(fake.page.withdrawPage(pageId), PageErrorCode.AuthoringDisabled)
    expect(error).toMatchObject({ status: 403, apiCode: 'FORBIDDEN' })
    expect(hub.calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('retries a lost or failed response with the same key', async () => {
    hub.lostResponses.add(`POST /api/pages/${pageId}/publish`)
    const result = await fake.page.publishPage(pageId)
    const calls = hub.pathCalls('POST', '/publish')
    expect(calls).toHaveLength(2)
    expect(calls[1].data?.key).toBe(calls[0].data?.key)
    expect(result.page.publicationVersion).toBe(1)
    expect(hub.pages.get(pageId)!.publicationVersion).toBe(1)

    hub.failures.set(`POST /api/pages/${pageId}/withdraw`, hubError(503, 'INTERNAL_ERROR'))
    expect((await fake.page.withdrawPage(pageId)).page.online).toBe(false)
    const withdrawCalls = hub.pathCalls('POST', '/withdraw')
    expect(withdrawCalls).toHaveLength(2)
    expect(withdrawCalls[1].data?.key).toBe(withdrawCalls[0].data?.key)
  })

  it('remembers an unanswered operation in memory and resends its key on the next call', async () => {
    const key = `POST /api/pages/${pageId}/publish`
    hub.failures.set(key, new Error('connection reset'))
    hub.failureTimes.set(key, 3)
    await expectPageError(fake.page.publishPage(pageId), PageErrorCode.RequestFailed)
    const first = hub.pathCalls('POST', '/publish').map(call => call.data?.key)
    expect(new Set(first).size).toBe(1)

    await fake.page.publishPage(pageId)
    const all = hub.pathCalls('POST', '/publish').map(call => call.data?.key)
    expect(all).toEqual(Array(4).fill(first[0]))

    // A definite answer clears it; the next publish gets a new key.
    await fake.page.publishPage(pageId)
    expect(hub.pathCalls('POST', '/publish').at(-1)?.data?.key).not.toBe(first[0])
  })
})
