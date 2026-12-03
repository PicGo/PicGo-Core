import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { expect, it, vi } from 'vitest'
import { registerCloudPageCommand } from '../../plugins/commander/cloud/page'
import type { IPicGo } from '../../types'

it('retries a confirmed publication with the same operation key and keeps account bindings separate', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'picgo-page-cli-'))
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const previousExitCode = process.exitCode
  try {
    const source = join(directory, 'page.md')
    await writeFile(source, '# Release notes')
    const publicationKeys: string[] = []
    let userId = 'account-one'
    let pageId = ''
    const request = vi.fn(async (input: { url: string; method: string; data?: Record<string, unknown> }) => {
      const path = new URL(input.url).pathname
      if (path === '/api/profile/me') return { success: true, user: { id: userId } }
      if (path === '/api/pages' && input.method === 'POST') {
        pageId = String(input.data?.id)
        return { success: true, data: { id: pageId, draftVersion: 0, draft: { title: '', markdown: '', coverPath: null, assets: [] } } }
      }
      if (path === `/api/pages/${pageId}/draft`) {
        expect(input.data?.draftVersion).toBe(0)
        return { success: true, data: { id: pageId, draftVersion: 1, online: false, publicationVersion: 0, publicUrl: null } }
      }
      if (path === `/api/pages/${pageId}/preflight`) {
        return { success: true, data: { draftVersion: 1, publicationVersion: 0, confirmation: 'receipt', privateAssets: [] } }
      }
      if (path === `/api/pages/${pageId}/publish`) {
        publicationKeys.push(String(input.data?.key))
        expect(input.data).toMatchObject({ draftVersion: 1, publicationVersion: 0, confirmation: 'receipt' })
        if (publicationKeys.length === 1) throw new Error('connection dropped after sending publish')
        return { success: true, data: { id: pageId, online: true, publicUrl: 'https://pages.example.test/p/00000001/' + pageId, publicationVersion: 1 } }
      }
      throw new Error(`Unexpected request: ${input.method} ${path}`)
    })
    const errors = vi.fn()
    const ctx = {
      request,
      baseDir: directory,
      getConfig: () => 'token',
      log: { error: errors },
      i18n: { translate: (key: string) => key }
    } as unknown as IPicGo
    const run = async (...args: string[]) => {
      const program = new Command()
      registerCloudPageCommand(ctx, program.command('cloud'))
      await program.parseAsync(['node', 'picgo', 'cloud', 'page', ...args])
    }

    await run('save', source)
    await run('preflight', source)
    expect(errors).not.toHaveBeenCalled()
    await run('publish', source)
    expect(publicationKeys).toEqual([])
    expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_CONFIRM'))

    await run('publish', source, '--confirm')
    expect(publicationKeys).toHaveLength(1)
    expect(errors).toHaveBeenLastCalledWith(new Error('connection dropped after sending publish'))
    await run('publish', source, '--confirm')
    expect(publicationKeys).toEqual([publicationKeys[0], publicationKeys[0]])
    expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({ id: pageId, online: true })

    userId = 'account-two'
    await run('status', source)
    expect(errors).toHaveBeenLastCalledWith(new Error('CLOUD_PAGE_MISSING'))
    expect(publicationKeys).toHaveLength(2)
  } finally {
    process.exitCode = previousExitCode
    log.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})
