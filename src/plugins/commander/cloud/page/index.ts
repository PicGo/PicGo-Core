import type { Command } from 'commander'
import { randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import type { ILocalesKey } from '../../../../i18n/zh-CN'
import { ApiErrorCode } from '../../../../lib/Cloud/ApiErrorCode'
import { AuthRequestClient, getCloudErrorCode, getCloudErrorData, getCloudErrorStatus } from '../../../../lib/Cloud/Request'
import { FileService } from '../../../../lib/Cloud/services/FileService'
import { API_BASE_URL } from '../../../../lib/utils'
import type { IPicGo } from '../../../../types'
import { ensureCloudLogin, printJson } from '../shared'
import { PageProjectError, readPageProject, type PageProject, writePagePreview } from './project'
import { createPageBinding, hash, type PageBinding, PageBindingError, type PageOperation, type PagePreflight, withPageBinding } from './state'

type PageDraft = {
  title: string
  markdown: string
  coverPath: string | null
  assets: Array<{ path: string; publicId: string }>
}
type PageStatus = {
  id: string
  online: boolean
  publicUrl: string | null
  publicationVersion: number
}
type PageDetail = PageStatus & { draftVersion: number; draft: PageDraft }

type SaveOptions = {
  title?: string
  cover?: string
  newPage?: boolean
  replaceCloudDraft?: boolean
}

function publicStatus (page: PageDetail) {
  return {
    id: page.id, online: page.online, publicUrl: page.publicUrl,
    draftTitle: page.draft.title, draftVersion: page.draftVersion, publicationVersion: page.publicationVersion
  }
}

function digestDraft (draft: PageDraft): string {
  const assets = [...draft.assets].sort((a, b) => a.path === b.path ? 0 : a.path < b.path ? -1 : 1)
  return hash(JSON.stringify([draft.title, draft.markdown, draft.coverPath, assets.map(({ path, publicId }) => [path, publicId])]))
}

async function getPage<T> (
  api: AuthRequestClient, method: 'GET' | 'POST' | 'PUT', path: string, data?: unknown
): Promise<T> {
  const response = await api.request<{ success: true; data: T }>({ method, url: '/api/pages' + path, data })
  return response.data
}

async function savePage (
  ctx: IPicGo, api: AuthRequestClient, project: PageProject, options: SaveOptions,
  existing: PageBinding | null, write: (binding: PageBinding) => Promise<void>
) {
  if (existing?.pending) throw new PageBindingError('pending')
  const binding = !existing || options.newPage ? createPageBinding() : existing
  const path = `/${binding.pageId}`
  let server: PageDetail
  if (binding.created) {
    server = await getPage<PageDetail>(api, 'GET', path)
  } else {
    await write(binding)
    try {
      server = await getPage<PageDetail>(api, 'POST', '', { id: binding.pageId })
    } catch (error) {
      if (existing && options.newPage && getCloudErrorCode(error) === ApiErrorCode.PageCountLimit) await write(existing)
      throw error
    }
    binding.created = true
    await write(binding)
  }

  const serverDigest = digestDraft(server.draft)
  if (server.draftVersion !== binding.draftVersion && serverDigest !== binding.acknowledgedDraft && !options.replaceCloudDraft) {
    throw new PageBindingError('conflict')
  }
  const fileService = new FileService(ctx)
  const assets: PageDraft['assets'] = []
  for (const file of project.files) {
    const buffer = await readFile(file.source)
    const contentHash = hash(buffer)
    const previous = binding.assets.find((asset) => asset.path === file.path && asset.contentHash === contentHash)
    let publicId = previous?.publicId
    if (publicId) {
      // A saved attachment can have been deleted from the album between runs.
      try { await api.request({ method: 'GET', url: `/api/v2/album-items/${publicId}` }) } catch (error) {
        if (getCloudErrorStatus(error) !== 404) throw error
        publicId = undefined
      }
    }
    if (!publicId) {
      publicId = await fileService.uploadPrivate({ buffer, fileName: basename(file.source) })
      binding.assets = binding.assets.filter((asset) => asset.path !== file.path)
      binding.assets.push({ path: file.path, contentHash, publicId })
      await write(binding)
    }
    assets.push({ path: file.path, publicId })
  }

  const draft = { title: project.title, markdown: project.markdown, coverPath: project.coverPath, assets }
  binding.acknowledgedDraft = digestDraft(draft)
  await write(binding)
  const saved = binding.acknowledgedDraft === serverDigest
    ? server : await getPage<PageDetail>(api, 'PUT', path + '/draft', { ...draft, draftVersion: server.draftVersion })
  binding.draftVersion = saved.draftVersion
  delete binding.preflight
  binding.assets = binding.assets.filter((asset) => assets.some(({ path, publicId }) => path === asset.path && publicId === asset.publicId))
  await write(binding)
  return publicStatus(saved)
}

async function runPublication (
  api: AuthRequestClient, binding: PageBinding, command: PageOperation,
  write: (binding: PageBinding) => Promise<void>
): Promise<PageStatus> {
  binding.pending = command
  await write(binding)
  const { action, ...data } = command
  try {
    const result = await getPage<PageStatus>(api, 'POST', `/${binding.pageId}/${action}`, data)
    delete binding.pending
    delete binding.preflight
    await write(binding)
    return result
  } catch (error) {
    const status = getCloudErrorStatus(error)
    if (status === 400 || status === 403 || status === 404 || status === 409 || status === 413) {
      delete binding.pending
      delete binding.preflight
      await write(binding)
    }
    throw error
  }
}

function registerCloudPageCommand (ctx: IPicGo, cloud: Command): void {
  const page = cloud.command('page').description('preview and publish Markdown Pages on PicGo Cloud')
  const api = new AuthRequestClient(ctx)
  const translate = (key: ILocalesKey, path?: string) => ctx.i18n.translate<ILocalesKey>(key, path ? { path } : undefined)

  const execute = async (action: () => Promise<unknown>) => {
    try {
      printJson(await action())
    } catch (error) {
      const projectKeys = {
        source: 'CLOUD_PAGE_SOURCE', asset: 'CLOUD_PAGE_ASSET', limit: 'CLOUD_PAGE_LIMIT', preview: 'CLOUD_PAGE_PREVIEW_EXISTS'
      } as const
      const bindingKeys = {
        locked: 'CLOUD_PAGE_LOCKED', missing: 'CLOUD_PAGE_MISSING', conflict: 'CLOUD_PAGE_CONFLICT',
        preflight: 'CLOUD_PAGE_PREFLIGHT', confirm: 'CLOUD_PAGE_CONFIRM', pending: 'CLOUD_PAGE_PENDING'
      } as const
      const code = getCloudErrorCode(error)
      const fallback = error instanceof Error ? error.message : translate('CLOUD_PAGE_FAILED')
      const message = error instanceof PageProjectError
        ? translate(projectKeys[error.issue], error.path)
        : error instanceof PageBindingError
          ? translate(bindingKeys[error.issue], error.path)
          : code === ApiErrorCode.PageCountLimit ? translate('CLOUD_PAGE_COUNT_LIMIT')
            : code === 'PAGE_DRAFT_CONFLICT' ? translate('CLOUD_PAGE_CONFLICT') : fallback
      const errorCode = error instanceof PageProjectError ? projectKeys[error.issue]
        : error instanceof PageBindingError ? bindingKeys[error.issue] : code || 'CLOUD_PAGE_FAILED'
      console.error(JSON.stringify({ error: { code: errorCode, message, details: getCloudErrorData(error)?.details } }))
      process.exitCode = 1
    }
  }

  const bound = async <T>(
    input: string, action: (projectPath: string, state: PageBinding | null, write: (binding: PageBinding) => Promise<void>) => Promise<T>
  ): Promise<T> => {
    ensureCloudLogin(ctx)
    const profile = await api.request<{ success: boolean; user?: { id: string } }>({
      method: 'GET', url: '/api/profile/me'
    })
    const account = profile.user?.id
    if (!profile.success || !account) throw new Error(translate('CLOUD_PAGE_FAILED'))
    const requested = isAbsolute(input) ? input : resolve(input)
    const path = await realpath(requested).catch(() => requested)
    return await withPageBinding(ctx.baseDir, `${API_BASE_URL}:${account}`, path, async (state, write) => await action(path, state, write))
  }

  function requireBinding (state: PageBinding | null): PageBinding {
    if (!state?.created) throw new PageBindingError('missing')
    return state
  }

  page.command('preview').argument('<markdown>').description('generate a local HTML preview without signing in')
    .option('--title <title>', 'set the browser tab title')
    .option('--cover <file>', 'use an image relative to the Markdown directory as the cover')
    .action(async (input: string, options: SaveOptions) => {
      await execute(async () => ({ preview: await writePagePreview(await readPageProject(input, options)) }))
    })

  page.command('save').argument('<markdown>').description('save a private PicGo Cloud draft and upload referenced files')
    .option('--title <title>', 'set the page name used in the page list and link previews')
    .option('--cover <file>', 'use an image relative to the Markdown directory as the cover')
    .option('--new-page', 'start a new Page binding for this file')
    .option('--replace-cloud-draft', 'replace separately edited cloud draft after reviewing it')
    .action(async (input: string, options: SaveOptions) => {
      await execute(async () => {
        const project = await readPageProject(input, options)
        return await bound(project.source, async (_path, state, write) => await savePage(ctx, api, project, options, state, write))
      })
    })

  page.command('bind').argument('<markdown>').requiredOption('--page <id>', 'existing Page ID in the active account')
    .description('associate a local file with an existing Page without editing the cloud draft')
    .action(async (input: string, options: { page: string }) => {
      await execute(async () => await bound(input, async (source, state, write) => {
        if (state?.pending) throw new PageBindingError('pending')
        await realpath(source)
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(options.page)) throw new PageBindingError('missing')
        const current = await getPage<PageDetail>(api, 'GET', `/${options.page}`)
        const binding = state?.pageId === current.id ? state : createPageBinding()
        await write({ ...binding, created: true, pageId: current.id, draftVersion: current.draftVersion,
          preflight: undefined, acknowledgedDraft: digestDraft(current.draft) })
        return publicStatus(current)
      }))
    })

  page.command('status').argument('<markdown>').description('show the Page bound to this local file and account')
    .option('--forget-pending <key>', 'forget the specified local retry after checking the current Page status')
    .action(async (input: string, options: { forgetPending?: string }) => {
      await execute(async () => await bound(input, async (_source, state, write) => {
        const binding = requireBinding(state)
        const current = publicStatus(await getPage<PageDetail>(api, 'GET', `/${binding.pageId}`))
        if (options.forgetPending) {
          if (options.forgetPending !== binding.pending?.key) throw new PageBindingError('pending')
          delete binding.pending
          delete binding.preflight
          await write(binding)
        }
        const pending = binding.pending
        return pending ? { ...current, pending: { action: pending.action, key: pending.key, publicationVersion: pending.publicationVersion } } : current
      }))
    })

  page.command('preflight').argument('<markdown>').description('review the saved draft and which files would become public')
    .action(async (input: string) => {
      await execute(async () => await bound(input, async (_source, state, write) => {
        const binding = requireBinding(state)
        if (binding.pending) throw new PageBindingError('pending')
        const preflight = await getPage<PagePreflight>(api, 'POST', `/${binding.pageId}/preflight`, {})
        if (preflight.draftVersion !== binding.draftVersion) throw new PageBindingError('conflict')
        const confirmationId = randomUUID()
        binding.preflight = { ...preflight, confirmationId }
        await write(binding)
        return {
          id: binding.pageId, draftVersion: preflight.draftVersion, publicationVersion: preflight.publicationVersion,
          confirmationId, privateAssets: preflight.privateAssets, requiresConfirmation: true
        }
      }))
    })

  page.command('publish').argument('<markdown>').description('publish the saved draft reviewed with preflight')
    .option('--confirm [id]', 'supply the confirmationId from the reviewed preflight')
    .action(async (input: string, options: { confirm?: string | true }) => {
      await execute(async () => await bound(input, async (_source, state, write) => {
        const binding = requireBinding(state)
        if (!options.confirm) throw new PageBindingError('confirm')
        if (binding.pending) {
          if (binding.pending.action !== 'publish') throw new PageBindingError('pending')
          if (options.confirm !== binding.pending.key) throw new PageBindingError('confirm')
          return await runPublication(api, binding, binding.pending, write)
        }
        const prepared = binding.preflight
        if (!prepared) throw new PageBindingError('preflight')
        if (typeof options.confirm !== 'string' || options.confirm !== prepared.confirmationId) throw new PageBindingError('confirm')
        return await runPublication(api, binding, {
          action: 'publish', key: options.confirm, draftVersion: prepared.draftVersion,
          publicationVersion: prepared.publicationVersion, confirmation: prepared.confirmation
        }, write)
      }))
    })

  page.command('withdraw').argument('<markdown>').description('remove visitor access to the published page')
    .option('--confirm [version]', 'supply the publicationVersion shown by status')
    .action(async (input: string, options: { confirm?: string | true }) => {
      await execute(async () => await bound(input, async (_source, state, write) => {
        const binding = requireBinding(state)
        if (!options.confirm) throw new PageBindingError('confirm')
        if (binding.pending) {
          if (binding.pending.action !== 'withdraw') throw new PageBindingError('pending')
          if (options.confirm !== String(binding.pending.publicationVersion)) throw new PageBindingError('confirm')
          return await runPublication(api, binding, binding.pending, write)
        }
        const current = await getPage<PageDetail>(api, 'GET', `/${binding.pageId}`)
        if (options.confirm !== String(current.publicationVersion)) throw new PageBindingError('confirm')
        if (!current.online) return publicStatus(current)
        return await runPublication(api, binding, {
          action: 'withdraw', key: randomUUID(), publicationVersion: current.publicationVersion
        }, write)
      }))
    })
}

export { registerCloudPageCommand }
