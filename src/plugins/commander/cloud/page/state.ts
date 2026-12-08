import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'

interface PagePreflight {
  draftVersion: number
  publicationVersion: number
  confirmation: string | null
  privateAssets: Array<{
    publicId: string
    fileName: string
    affectedPageCount: number
    affectedPages: Array<{ id: string; title: string }>
  }>
}

type PageOperation =
  | { action: 'publish'; key: string; draftVersion: number; publicationVersion: number; confirmation: string | null }
  | { action: 'withdraw'; key: string; publicationVersion: number }

interface PageBinding {
  version: 1
  pageId: string
  draftVersion: number
  acknowledgedDraft?: string
  assets: Array<{ path: string; contentHash: string; publicId: string }>
  preflight?: Pick<PagePreflight, 'draftVersion' | 'publicationVersion' | 'confirmation'>
  pending?: PageOperation
  created: boolean
}

class PageBindingError extends Error {
  readonly issue: 'locked' | 'missing' | 'conflict' | 'preflight' | 'confirm' | 'pending'
  readonly path?: string

  constructor (issue: PageBindingError['issue'], path?: string) {
    super(issue)
    this.issue = issue
    this.path = path
  }
}

const hash = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

const createPageBinding = (): PageBinding => ({
  version: 1,
  pageId: randomUUID(),
  draftVersion: 0,
  assets: [],
  created: false
})

const readBinding = async (file: string): Promise<PageBinding | null> => {
  try {
    const state = JSON.parse(await readFile(file, 'utf8')) as PageBinding
    if (state.version !== 1 || typeof state.pageId !== 'string' || !/^[0-9a-f-]{36}$/.test(state.pageId)
      || !Array.isArray(state.assets) || !Number.isInteger(state.draftVersion)) throw new PageBindingError('conflict')
    return state
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

const lockBinding = async (file: string) => {
  const directory = file + '.locks'
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const name = `${process.pid}-${randomUUID()}.lock`
  const path = join(directory, name)
  const unlock = async () => { await rm(path, { force: true }) }

  // Publish our claim before inspecting other claims. A later contender must
  // see our claim even if we have already finished scanning the directory.
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.close()
    for (const entry of await readdir(directory)) {
      if (entry === name) continue
      const pid = /^([1-9]\d*)-[0-9a-f-]{36}\.lock$/.exec(entry)?.[1]
      if (!pid) continue
      const other = join(directory, entry)
      try {
        process.kill(Number(pid), 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          // Each claim has a unique name, so removing a dead process's claim
          // cannot remove a new process's claim, even if its PID was reused.
          await rm(other, { force: true })
          continue
        }
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      }
      throw new PageBindingError('locked', other)
    }
    return unlock
  } catch (error) {
    await unlock()
    throw error
  }
}

const withPageBinding = async <T>(
  directory: string, account: string, project: string,
  action: (state: PageBinding | null, write: (binding: PageBinding) => Promise<void>) => Promise<T>
): Promise<T> => {
  const root = join(directory, 'cloud-pages')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const file = join(root, hash(JSON.stringify([account, project])) + '.json')
  const unlock = await lockBinding(file)
  try {
    return await action(await readBinding(file), async (binding) => {
      await writeFileAtomic(file, JSON.stringify(binding, null, 2) + '\n', { mode: 0o600 })
    })
  } finally {
    await unlock()
  }
}

export { createPageBinding, hash, PageBindingError, withPageBinding }
export type { PageBinding, PagePreflight, PageOperation }
