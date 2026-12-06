import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readPageProject } from '../../plugins/commander/cloud/page/project'
import { createPageBinding, hash, withPageBinding } from '../../plugins/commander/cloud/page/state'

describe('Page projects', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'picgo-page-'))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('opens only the files returned by Hub and preserves local Markdown', async () => {
    const source = join(directory, 'update.md')
    const markdown = [
      '---\noutline: false\n---', '# 更新', '::: details 截图\n\n![截图](./cover.png)\n\n:::',
      '::future-video{file="demo.mp4"}', '```md\n![Example](./ignored.png)\n```'
    ].join('\n\n')
    await writeFile(source, markdown)
    await writeFile(join(directory, 'cover.png'), 'image fixture')
    await writeFile(join(directory, 'demo.mp4'), 'video fixture')
    await writeFile(join(directory, 'unused.mov'), 'unused fixture')

    const inspect = vi.fn(async () => ({ suggestedTitle: '更新', assetPaths: ['cover.png', 'demo.mp4'] }))
    const project = await readPageProject(source, { cover: './cover.png' }, inspect)
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ markdown, coverPath: 'cover.png' })
    expect(project).toMatchObject({ markdown, title: '更新', coverPath: 'cover.png' })
    expect(project.files.map(({ path }) => path)).toEqual(['cover.png', 'demo.mp4'])
    expect((await readdir(directory)).sort()).toEqual(['cover.png', 'demo.mp4', 'unused.mov', 'update.md'])
  })

  it('keeps the page name separate from the Markdown', async () => {
    const source = join(directory, 'update.md')
    const markdown = '# A **custom** heading'
    await writeFile(source, markdown)
    const project = await readPageProject(source, { title: 'Release notes & demos' },
      async () => ({ suggestedTitle: 'A custom heading', assetPaths: [] }))
    expect(project).toMatchObject({ title: 'Release notes & demos', markdown })
  })

  it('refuses missing files and references outside the project', async () => {
    const source = join(directory, 'update.md')
    await writeFile(source, '![Missing](./missing.png)')
    const inspect = async () => ({ suggestedTitle: '', assetPaths: ['missing.png'] })
    await expect(readPageProject(source, {}, inspect)).rejects.toMatchObject({ issue: 'asset', path: 'missing.png' })
    await writeFile(source, '# Update')
    await expect(readPageProject(source, { cover: '../outside.png' }, inspect)).rejects.toMatchObject({ issue: 'asset', path: '../outside.png' })
  })

  it('verifies that paths returned by Hub resolve inside the Markdown directory', async () => {
    const project = join(directory, 'project')
    await mkdir(project)
    await writeFile(join(directory, 'cover.png'), 'fixture')
    await symlink(directory, join(project, 'linked'), 'junction')
    const source = join(project, 'page.md')
    await writeFile(source, '# Update')
    for (const path of ['../cover.png', '/cover.png', 'linked/cover.png']) {
      await expect(readPageProject(source, {}, async () => ({ suggestedTitle: '', assetPaths: [path] })))
        .rejects.toMatchObject({ issue: 'asset', path })
    }
  })

  it.skipIf(process.platform !== 'win32')('accepts Windows cover paths without allowing traversal', async () => {
    const source = join(directory, 'update.md')
    await writeFile(source, '# Update')
    await mkdir(join(directory, 'media'))
    await writeFile(join(directory, 'media', 'cover.png'), 'image fixture')

    const inspect = async () => ({ suggestedTitle: '', assetPaths: ['media/cover.png'] })
    const project = await readPageProject(source, { cover: '.\\media\\cover.png' }, inspect)
    expect(project.coverPath).toBe('media/cover.png')
    expect(project.files.map(({ path }) => path)).toEqual(['media/cover.png'])
    await expect(readPageProject(source, { cover: '..\\outside.png' }, inspect)).rejects.toMatchObject({ issue: 'asset' })
    await expect(readPageProject(source, { cover: join(directory, 'media', 'cover.png') }, inspect)).rejects.toMatchObject({ issue: 'asset' })
  })

  it('persists operation keys across runs and scopes project bindings to the current account', async () => {
    const source = join(directory, 'update.md')
    const binding = createPageBinding()
    binding.pending = { action: 'publish', key: 'pending-key', draftVersion: 1, publicationVersion: 0, confirmation: 'receipt' }
    await withPageBinding(directory, 'one', source, async (state, write) => {
      expect(state).toBeNull()
      await write(binding)
      await expect(withPageBinding(directory, 'one', source, async () => null)).rejects.toMatchObject({ issue: 'locked' })
    })
    expect(await withPageBinding(directory, 'one', source, async (state) => state)).toEqual(binding)
    expect(await withPageBinding(directory, 'two', source, async (state) => state)).toBeNull()
  })

  it('cleans up an exited process claim without allowing simultaneous writers', async () => {
    const source = join(directory, 'update.md')
    const lockDirectory = join(directory, 'cloud-pages', hash(JSON.stringify(['one', source])) + '.json.locks')
    const deadPid = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).trim()
    await mkdir(lockDirectory, { recursive: true })
    await writeFile(join(lockDirectory, `${deadPid}-00000000-0000-4000-8000-000000000000.lock`), '')

    await withPageBinding(directory, 'one', source, async () => {
      const contenders = await Promise.allSettled([
        withPageBinding(directory, 'one', source, async () => null),
        withPageBinding(directory, 'one', source, async () => null)
      ])
      for (const contender of contenders) expect(contender).toMatchObject({ status: 'rejected', reason: { issue: 'locked' } })
    })
    expect(await readdir(lockDirectory)).toEqual([])
  })
})
