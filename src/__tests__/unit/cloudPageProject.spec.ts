import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readPageProject, writePagePreview } from '../../plugins/commander/cloud/page/project'
import { createPageBinding, withPageBinding } from '../../plugins/commander/cloud/page/state'

describe('Page projects', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'picgo-page-'))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('previews a local project with safe HTML and only referenced assets', async () => {
    const source = join(directory, 'update.md')
    await writeFile(source, '# 更新\n\n![截图](./cover.png)\n\n[电影](./demo.mp4)\n\n<script>no()</script>')
    await writeFile(join(directory, 'cover.png'), 'image fixture')
    await writeFile(join(directory, 'demo.mp4'), 'video fixture')
    await writeFile(join(directory, 'unused.mov'), 'unused fixture')

    const project = await readPageProject(source, { cover: './cover.png' })
    expect(project.files.map(({ path }) => path)).toEqual(['cover.png', 'demo.mp4'])
    const preview = await writePagePreview(project)
    const html = await readFile(preview, 'utf8')
    expect(html).toContain('更新')
    expect(html).toContain('<video src="./demo.mp4"')
    expect(html).not.toContain('<script>')
    expect(await writePagePreview(project)).toBe(preview)
  })

  it('refuses missing, out-of-directory and overwritten user files', async () => {
    const source = join(directory, 'update.md')
    await writeFile(source, '![Missing](./missing.png)')
    await expect(readPageProject(source)).rejects.toMatchObject({ issue: 'asset', path: 'missing.png' })
    await expect(readPageProject(source, { cover: '../outside.png' })).rejects.toMatchObject({ issue: 'asset', path: '../outside.png' })
    await writeFile(source, '# Update')
    await writeFile(join(directory, '.picgo-page-preview.html'), 'user document')
    await expect(writePagePreview(await readPageProject(source))).rejects.toMatchObject({ issue: 'preview' })
    expect(await readFile(join(directory, '.picgo-page-preview.html'), 'utf8')).toBe('user document')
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
})
