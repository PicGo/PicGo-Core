import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import { PageOperationAction } from '../../../../types/page'
import type { PageSourceType } from '../../../../types/page'
import { sha256 } from './uploadCache'

/**
 * Local binding of a Markdown file to a Cloud page, scoped to the Cloud account.
 *
 * Stored under `<PicGo config dir>/cloud-pages/<sha256(account, realpath)>.json`. A per-binding lock directory keeps
 * two PicGo processes from saving or publishing the same file at once; claims of dead processes are removed.
 */

const BINDING_VERSION = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface IPageOperation {
  action: PageOperationAction
  /** Idempotency key sent to Hub; reused when the same operation is retried. */
  key: string
  publicationVersion: number
  draftVersion?: number
}

interface IPageBinding {
  version: number
  pageId: string
  /** Whether Hub confirmed the page exists. A binding is written before creation so a lost response can be retried. */
  created: boolean
  /** Source type of the bound page; missing in bindings written before HTML pages, which are Markdown. */
  sourceType?: PageSourceType
  /** Draft version last saved or bound from this file. */
  draftVersion: number
  /** Digest of the draft content this file last sent or accepted. A lost save response then does not look like a conflict. */
  acknowledgedDraft?: string
  /** Digest of the title, cover and content this file last sent, to skip saving an unchanged draft. */
  sentDraft?: string
  /** SHA-256 of the Markdown bytes at the last successful save. */
  sourceHash?: string
  pending?: IPageOperation
}

type IBindingWriter = (binding: IPageBinding) => Promise<void>

const createPageBinding = (): IPageBinding => ({
  version: BINDING_VERSION,
  pageId: randomUUID(),
  created: false,
  draftVersion: 0
})

const isPageId = (value: string): boolean => UUID.test(value)

const readBinding = async (file: string): Promise<IPageBinding | null> => {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    const state = JSON.parse(raw) as Partial<IPageBinding>
    if (state.version !== BINDING_VERSION || typeof state.pageId !== 'string' || !isPageId(state.pageId)
      || !Number.isInteger(state.draftVersion)) {
      return null
    }
    return state as IPageBinding
  } catch {
    // A corrupt binding behaves like a missing one; `bind` can restore it.
    return null
  }
}

const lockBinding = async (file: string, onLocked: (lockPath: string) => Error): Promise<() => Promise<void>> => {
  const directory = file + '.locks'
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const name = `${process.pid}-${randomUUID()}.lock`
  const path = join(directory, name)
  const unlock = async (): Promise<void> => {
    await rm(path, { force: true })
  }

  // Publish our claim before inspecting other claims, so a later contender always sees it.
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
          // Claims have unique names, so removing a dead process's claim never removes a live one.
          await rm(other, { force: true })
          continue
        }
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      }
      throw onLocked(other)
    }
    return unlock
  } catch (error) {
    await unlock()
    throw error
  }
}

const getBindingFile = (baseDir: string, account: string, markdownPath: string): string => {
  return join(baseDir, 'cloud-pages', sha256(JSON.stringify([account, markdownPath])) + '.json')
}

const withPageBinding = async <T>(
  baseDir: string,
  account: string,
  markdownPath: string,
  onLocked: (lockPath: string) => Error,
  action: (binding: IPageBinding | null, write: IBindingWriter) => Promise<T>
): Promise<T> => {
  await mkdir(join(baseDir, 'cloud-pages'), { recursive: true, mode: 0o700 })
  const file = getBindingFile(baseDir, account, markdownPath)
  const unlock = await lockBinding(file, onLocked)
  try {
    return await action(await readBinding(file), async (binding) => {
      await writeFileAtomic(file, JSON.stringify(binding, null, 2) + '\n', { mode: 0o600 })
    })
  } finally {
    await unlock()
  }
}

export { createPageBinding, getBindingFile, isPageId, withPageBinding }
export type { IBindingWriter, IPageBinding, IPageOperation }
