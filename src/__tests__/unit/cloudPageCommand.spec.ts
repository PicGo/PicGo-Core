import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerCloudPageCommand } from '../../plugins/commander/cloud/page'
import { PageErrorCode } from '../../types'
import type { IPicGo } from '../../types'
import { createFakeContext, FakeHub } from './helpers/pageFixtures'
import type { IFakeContext } from './helpers/pageFixtures'

let directory: string
let markdownPath: string
let hub: FakeHub
let fake: IFakeContext
let stdout: string[]
let stderr: string[]
let previousExitCode: typeof process.exitCode
let previousStdinTTY: boolean | undefined
let previousStderrTTY: boolean | undefined
const prompt = vi.fn()

const run = async (...args: string[]): Promise<void> => {
  const program = new Command()
  program.exitOverride()
  registerCloudPageCommand(fake.ctx, program.command('cloud'))
  await program.parseAsync(['node', 'picgo', 'cloud', 'page', ...args])
}

const lastJson = (): Record<string, any> => JSON.parse(stdout[stdout.length - 1])
const lastError = (): { code: string, message: string, details?: unknown } => JSON.parse(stderr[stderr.length - 1]).error

const setTTY = (value: boolean): void => {
  Object.defineProperty(process.stdin, 'isTTY', { value, configurable: true })
  Object.defineProperty(process.stderr, 'isTTY', { value, configurable: true })
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'picgo-page-cli-'))
  await mkdir(path.join(directory, '.picgo'))
  await writeFile(path.join(directory, 'a.png'), 'a')
  await writeFile(path.join(directory, 'cover.png'), 'cover')
  markdownPath = path.join(directory, 'post.md')
  await writeFile(markdownPath, '# Post\n\n![a](./a.png)\n')
  hub = new FakeHub()
  fake = createFakeContext({ baseDir: path.join(directory, '.picgo'), hub })
  fake.ctx.cmd = { inquirer: { createPromptModule: vi.fn(() => prompt) } } as unknown as IPicGo['cmd']
  prompt.mockReset()
  stdout = []
  stderr = []
  vi.spyOn(console, 'log').mockImplementation((value: string) => { stdout.push(value) })
  vi.spyOn(console, 'error').mockImplementation((value: string) => { stderr.push(value) })
  previousExitCode = process.exitCode
  previousStdinTTY = process.stdin.isTTY
  previousStderrTTY = process.stderr.isTTY
  setTTY(false)
})

afterEach(async () => {
  process.exitCode = previousExitCode
  Object.defineProperty(process.stdin, 'isTTY', { value: previousStdinTTY, configurable: true })
  Object.defineProperty(process.stderr, 'isTTY', { value: previousStderrTTY, configurable: true })
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

describe('picgo cloud page', () => {
  it('scan prints the files without uploading', async () => {
    await run('scan', markdownPath, '--cover', path.join(directory, 'cover.png'))
    expect(lastJson().files.map((file: { displayPath: string }) => file.displayPath)).toEqual(['./a.png', './cover.png'])
    expect(fake.upload).not.toHaveBeenCalled()
  })

  it('save --yes uploads, prints JSON on stdout and progress on stderr', async () => {
    await run('save', markdownPath, '--yes', '--cover', path.join(directory, 'cover.png'), '--title', 'Hello', '--open')
    expect(process.exitCode).toBe(previousExitCode)
    const result = lastJson()
    expect(result.uploaded.map((file: { displayPath: string }) => file.displayPath)).toEqual(['./a.png', './cover.png'])
    expect(result.page).toMatchObject({ title: 'Hello', draftVersion: 1, previewUrl: expect.stringMatching(/preview$/) })
    expect(stderr).toContain('CLOUD_PAGE_CLI_FILES_TITLE')
    expect(stderr.filter(line => line === 'CLOUD_PAGE_CLI_PROGRESS_UPLOADED')).toHaveLength(2)
    expect(fake.ctx.openUrl).toHaveBeenCalledWith(result.page.previewUrl)
    expect(await readFile(path.join(directory, 'post.picgo.md'), 'utf8')).toContain('](https://img.example.test/github/1/a.png)')
    expect(prompt).not.toHaveBeenCalled()
  })

  it('save without --yes and without a TTY fails before uploading', async () => {
    await run('save', markdownPath)
    expect(process.exitCode).toBe(1)
    expect(lastError().code).toBe(PageErrorCode.ConfirmationRequired)
    expect(fake.upload).not.toHaveBeenCalled()
    expect(hub.pathCalls('POST')).toEqual([])
  })

  it('save asks on a TTY and stops when declined', async () => {
    setTTY(true)
    prompt.mockResolvedValueOnce({ confirmed: false })
    await run('save', markdownPath)
    expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ type: 'confirm', name: 'confirmed', message: 'CLOUD_PAGE_CLI_CONFIRM_UPLOAD' })])
    expect(fake.ctx.cmd.inquirer.createPromptModule).toHaveBeenCalledWith({ output: process.stderr })
    expect(lastError().code).toBe(PageErrorCode.Cancelled)
    expect(fake.upload).not.toHaveBeenCalled()

    prompt.mockResolvedValueOnce({ confirmed: true })
    await run('save', markdownPath)
    expect(lastJson().uploaded).toHaveLength(1)
  })

  it('save does not ask when every file is cached', async () => {
    await run('save', markdownPath, '--yes')
    await run('save', markdownPath)
    expect(lastJson()).toMatchObject({ uploaded: [], cached: [expect.objectContaining({ displayPath: './a.png' })] })
    expect(fake.upload).toHaveBeenCalledTimes(1)
  })

  it('save reports failed uploads, still saves and exits with 1', async () => {
    fake = createFakeContext({ baseDir: path.join(directory, '.picgo'), hub, failUploads: new Map([['a.png', 'quota exceeded']]) })
    await run('save', markdownPath, '-y', '--no-local-copy')
    expect(process.exitCode).toBe(1)
    const result = lastJson()
    expect(result.failed).toEqual([expect.objectContaining({ displayPath: './a.png', reason: 'quota exceeded' })])
    expect(result.page.draftVersion).toBe(1)
    expect(result.localCopyPath).toBeNull()
    expect(stderr).toContain('  ./a.png: quota exceeded')
  })

  it('publish asks for confirmation, honours --yes and returns the public URL', async () => {
    await run('save', markdownPath, '--yes')
    await run('publish', markdownPath)
    expect(lastError().code).toBe(PageErrorCode.ConfirmationRequired)

    await run('publish', markdownPath, '--yes')
    expect(lastJson().page).toMatchObject({ online: true, status: 'online', publicUrl: expect.stringContaining('/p/') })

    await writeFile(markdownPath, '# Post\n\nchanged\n')
    await run('publish', markdownPath, '--yes')
    expect(lastError().code).toBe(PageErrorCode.LocalChanged)
    await run('publish', markdownPath, '--yes', '--ignore-local-changes')
    expect(lastJson().page.publicationVersion).toBe(2)
  })

  it('withdraw asks, then takes the page offline', async () => {
    await run('save', markdownPath, '--yes')
    await run('publish', markdownPath, '--yes')
    setTTY(true)
    prompt.mockResolvedValueOnce({ confirmed: true })
    await run('withdraw', markdownPath)
    expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ message: 'CLOUD_PAGE_CLI_CONFIRM_WITHDRAW', default: false })])
    expect(lastJson().page).toMatchObject({ online: false, status: 'offline' })
    // Already offline: no prompt, no request.
    await run('withdraw', markdownPath)
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(hub.pathCalls('POST', '/withdraw')).toHaveLength(1)
  })

  it('status, bind and list print JSON; failures print a JSON error', async () => {
    await run('status', markdownPath)
    expect(lastError()).toMatchObject({ code: PageErrorCode.NotBound, message: 'CLOUD_PAGE_ERROR_NOT_BOUND' })
    expect(process.exitCode).toBe(1)

    await run('save', markdownPath, '--yes')
    const pageId = lastJson().page.id
    await run('status', markdownPath, '--open')
    expect(lastJson()).toMatchObject({ page: { id: pageId }, pending: null, localChanged: false })
    expect(fake.ctx.openUrl).toHaveBeenCalledTimes(1)

    const moved = path.join(directory, 'moved.md')
    await writeFile(moved, '# Moved')
    await run('bind', moved, '--page', pageId)
    expect(lastJson().page.id).toBe(pageId)

    await run('list', '--limit', '10')
    expect(lastJson()).toMatchObject({ total: 1, limit: 10, items: [expect.objectContaining({ id: pageId })] })

    await run('list', '--search', ' post ')
    expect(lastJson()).toMatchObject({ total: 1, items: [expect.objectContaining({ id: pageId })] })
    await run('list', '--search', 'nothing here')
    expect(lastJson()).toMatchObject({ total: 1, matchedTotal: 0, hasMore: false, items: [] })
    expect(hub.calls.filter(call => call.method === 'GET' && call.url === '/api/pages').map(call => call.params)).toEqual([
      { limit: 10, offset: 0 },
      { limit: 20, offset: 0, q: 'post' },
      { limit: 20, offset: 0, q: 'nothing here' }
    ])
  })

  it('prints scanner warnings on stderr as well as in the JSON result', async () => {
    fake.page.referenceScanners.register('broken', { scan: () => { throw new Error('boom') } })
    fake.page.referenceScanners.register('bad-range', {
      scan: () => [{ start: 0, end: 2, raw: 'xx', path: './a.png', syntax: 'bad' }]
    })
    fake.page.referenceScanners.register('bad-rewrite', {
      scan: (context) => [{ start: 2, end: 6, raw: context.source.slice(2, 6), path: './cover.png', syntax: 'word' }],
      rewrite: () => { throw new Error('cannot rewrite') }
    })
    await writeFile(markdownPath, '# Post![a](./a.png) ![c](./cover.png)\n')

    await run('scan', markdownPath)
    expect(lastJson().warnings.map((warning: { code: string }) => warning.code)).toEqual(['SCANNER_FAILED', 'INVALID_REFERENCE'])
    expect(stderr).toEqual(expect.arrayContaining(['CLOUD_PAGE_CLI_WARNING_SCANNER_FAILED', 'CLOUD_PAGE_CLI_WARNING_INVALID_REFERENCE']))

    stderr = []
    await run('save', markdownPath, '--yes')
    expect(lastJson().warnings.map((warning: { code: string }) => warning.code)).toEqual(['SCANNER_FAILED', 'INVALID_REFERENCE', 'REWRITE_FAILED'])
    expect(stderr).toEqual(expect.arrayContaining([
      'CLOUD_PAGE_CLI_WARNING_SCANNER_FAILED', 'CLOUD_PAGE_CLI_WARNING_INVALID_REFERENCE', 'CLOUD_PAGE_CLI_WARNING_REWRITE_FAILED'
    ]))
  })

  it('saves an HTML file, printing the inline plan and writing <name>.picgo.html', async () => {
    const htmlPath = path.join(directory, 'index.html')
    await writeFile(path.join(directory, 'site.css'), 'body { background: url(a.png) }')
    await writeFile(htmlPath, '<title>Hello</title><link rel="stylesheet" href="site.css"><img src="cover.png">')
    await run('save', htmlPath, '--yes')
    const result = lastJson()
    expect(result.page).toMatchObject({ sourceType: 'html' })
    expect(result.uploaded.map((file: { displayPath: string }) => file.displayPath).sort()).toEqual(['./a.png', './cover.png'])
    expect(stderr).toContain('CLOUD_PAGE_CLI_INLINE_SUMMARY')
    const copy = await readFile(path.join(directory, 'index.picgo.html'), 'utf8')
    expect(copy).toMatch(/^<title>Hello<\/title><style>\nbody \{ background: url\(https:\/\/img\.example\.test\/.+a\.png\) \}\n<\/style><img src="https:\/\/img\.example\.test\/.+cover\.png">$/)
    expect(hub.pathCalls('PUT', '/draft')[0].data).toMatchObject({ title: null, coverUrl: null, html: copy })
  })

  it('prints the JSON result of a first HTML publish, even when the first response is lost', async () => {
    const htmlPath = path.join(directory, 'index.html')
    await writeFile(htmlPath, '<title>Hello</title><img src="a.png">')
    await run('save', htmlPath, '--yes')
    const pageId = lastJson().page.id
    stdout = []
    hub.lostResponses.add(`POST /api/pages/${pageId}/publish`)
    await run('publish', htmlPath, '--yes')
    expect(process.exitCode).toBe(previousExitCode)
    expect(stdout).toHaveLength(1)
    expect(lastJson().page).toMatchObject({ sourceType: 'html', online: true, publicationVersion: 1 })
    await run('status', htmlPath)
    expect(lastJson()).toMatchObject({ pending: null, page: { publicationVersion: 1 } })
  })

  it('publishes and withdraws by --page without a file', async () => {
    await run('save', markdownPath, '--yes')
    const pageId = lastJson().page.id
    await run('publish', '--page', pageId)
    expect(lastError().code).toBe(PageErrorCode.ConfirmationRequired)
    await run('publish', '--page', pageId, '--yes')
    expect(lastJson()).toMatchObject({ markdownPath: null, page: { id: pageId, online: true, publicationVersion: 1 } })
    await run('withdraw', '--page', pageId, '--yes')
    expect(lastJson().page).toMatchObject({ online: false, publicationVersion: 2 })

    await run('publish')
    expect(lastError().code).toBe('INVALID_ARGUMENTS')
    await run('withdraw', markdownPath, '--page', pageId, '--yes')
    expect(lastError()).toEqual({ code: 'INVALID_ARGUMENTS', message: 'CLOUD_PAGE_CLI_FILE_OR_PAGE' })
  })

  it('explains that the account cannot author pages', async () => {
    hub.pageAuthoringEnabled = false
    await run('save', markdownPath, '--yes')
    expect(lastError()).toEqual({ code: PageErrorCode.AuthoringDisabled, message: 'CLOUD_PAGE_ERROR_AUTHORING_DISABLED' })
    expect(fake.upload).not.toHaveBeenCalled()
  })
})
