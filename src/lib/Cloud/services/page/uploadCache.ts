import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import writeFileAtomic from 'write-file-atomic'

/**
 * Remembers which URL a file got from an uploader, so later saves of the same page (or other pages) do not upload
 * unchanged files again.
 *
 * Key: SHA-256 of the file content + an uploader identity (uploader type, configuration ID, a hash of the
 * configuration values, transformer and URL rewrite rules). Switching or reconfiguring the image host therefore
 * uploads again. The file lives in the PicGo config directory and keeps the most recently used entries.
 */

const CACHE_VERSION = 1
const MAX_ENTRIES = 10000

interface IPageUploadCacheEntry {
  url: string
  size: number
  uploadedAt: number
  lastUsedAt: number
}

interface IPageUploadCacheFile {
  version: number
  entries: Record<string, IPageUploadCacheEntry>
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

const hashFile = async (filePath: string): Promise<string> => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

const isEntry = (value: unknown): value is IPageUploadCacheEntry => {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Partial<IPageUploadCacheEntry>
  return typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url) && typeof entry.size === 'number'
}

class PageUploadCache {
  private readonly file: string
  private entries: Record<string, IPageUploadCacheEntry> | null = null

  constructor (file: string) {
    this.file = file
  }

  static createKey (uploaderIdentity: string, contentHash: string): string {
    return `${uploaderIdentity}:${contentHash}`
  }

  async get (key: string): Promise<IPageUploadCacheEntry | undefined> {
    const entries = await this.load()
    return entries[key]
  }

  /** Marks an entry as used without writing; the next `set` persists it. */
  async touch (key: string): Promise<void> {
    const entries = await this.load()
    const entry = entries[key]
    if (entry) entry.lastUsedAt = Date.now()
  }

  async set (key: string, url: string, size: number): Promise<void> {
    // Merge with the file on disk so a concurrent save does not lose entries.
    this.entries = null
    const entries = await this.load()
    const now = Date.now()
    entries[key] = { url, size, uploadedAt: now, lastUsedAt: now }
    await this.persist(entries)
  }

  async flush (): Promise<void> {
    if (this.entries) await this.persist(this.entries)
  }

  private async persist (entries: Record<string, IPageUploadCacheEntry>): Promise<void> {
    const keys = Object.keys(entries)
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => entries[b].lastUsedAt - entries[a].lastUsedAt)
      for (const key of keys.slice(MAX_ENTRIES)) delete entries[key]
    }
    const content: IPageUploadCacheFile = { version: CACHE_VERSION, entries }
    await writeFileAtomic(this.file, JSON.stringify(content) + '\n', { mode: 0o600 })
  }

  private async load (): Promise<Record<string, IPageUploadCacheEntry>> {
    if (this.entries) return this.entries
    const entries: Record<string, IPageUploadCacheEntry> = {}
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as Partial<IPageUploadCacheFile>
      if (parsed.version === CACHE_VERSION && typeof parsed.entries === 'object' && parsed.entries !== null) {
        for (const [key, value] of Object.entries(parsed.entries)) {
          if (isEntry(value)) entries[key] = value
        }
      }
    } catch {
      // A missing or corrupt cache only costs uploads.
    }
    this.entries = entries
    return entries
  }
}

export { hashFile, PageUploadCache, sha256 }
export type { IPageUploadCacheEntry }
