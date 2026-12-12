import type { Command } from 'commander'
import path from 'node:path'
import type { ILocalesKey } from '../../../i18n/zh-CN'
import { createPageError, isPageError } from '../../../lib/Cloud/services/page/errors'
import { isRemoteUrl } from '../../../lib/Cloud/services/page/localFiles'
import { UploadOptionError } from '../../../lib/UploadOption'
import { LogConsoleStream, PageErrorCode, PageFileStatus, PageOperationAction, PageScanWarningCode, PageUploadStage } from '../../../types'
import type { IPageScanResult, IPageScanWarning, IPageUploadProgress, IPicGo, IStringKeyMap } from '../../../types'
import { IBuildInEvent } from '../../../utils/enum'
import { BYTES_PER_MB } from '../../../utils/static'
import { parseInteger, printJson } from './shared'

/**
 * `picgo cloud page ...`: thin wrappers over `ctx.cloud.page`.
 *
 * Results are printed as JSON on stdout. Prompts, the file list, progress and upload logs go to stderr, and failures
 * print `{ "error": { "code", "message", "details" } }` on stderr with exit code 1.
 */

interface IUploaderCommandOptions {
  uploader?: string
  configName?: string
  configId?: string
}

interface IScanCommandOptions extends IUploaderCommandOptions {
  cover?: string
  forceUpload?: boolean
}

interface ISaveCommandOptions extends IUploaderCommandOptions {
  title?: string
  /** `false` with `--no-cover`. */
  cover?: string | false
  yes?: boolean
  forceUpload?: boolean
  newPage?: boolean
  replaceCloudDraft?: boolean
  /** `undefined` unless `--local-copy` or `--no-local-copy` is given. */
  localCopy?: boolean
  open?: boolean
}

interface IStatusCommandOptions {
  open?: boolean
  forgetPending?: string
}

interface IPublishCommandOptions {
  yes?: boolean
  ignoreLocalChanges?: boolean
  page?: string
}

interface IWithdrawCommandOptions {
  yes?: boolean
  page?: string
}

const INVALID_ARGUMENTS_CODE = 'INVALID_ARGUMENTS'

/** Wrong command-line arguments, reported with a stable code like other page errors. */
class PageCommandUsageError extends Error {
  readonly code = INVALID_ARGUMENTS_CODE
}

/** Exactly one of a file argument and `--page <id>`. */
const requireFileOrPage = (ctx: IPicGo, input: string | undefined, pageId: string | undefined): void => {
  if ((input === undefined) === (pageId === undefined)) {
    throw new PageCommandUsageError(ctx.i18n.translate<ILocalesKey>('CLOUD_PAGE_CLI_FILE_OR_PAGE'))
  }
}

interface IConfirmAnswer {
  confirmed: boolean
}

const UNKNOWN_ERROR_CODE = 'UNKNOWN_ERROR'

const writeLine = (line: string): void => {
  console.error(line)
}

const formatSize = (bytes: number | null): string => {
  if (bytes === null) return ''
  if (bytes >= BYTES_PER_MB) return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`
  return `${(bytes / 1024).toFixed(1)} KB`
}

const toErrorOutput = (error: unknown): { code: string, message: string, details?: unknown } => {
  if (isPageError(error)) {
    return { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) }
  }
  if (error instanceof UploadOptionError || error instanceof PageCommandUsageError) return { code: error.code, message: error.message }
  return { code: UNKNOWN_ERROR_CODE, message: error instanceof Error ? error.message : String(error) }
}

/** Runs a page command with upload logs on stderr, so stdout carries only the JSON result. */
const runPageCommand = async (ctx: IPicGo, action: () => Promise<unknown>): Promise<void> => {
  const originalLog = ctx.log
  const stderrLogger = ctx.log.createLogger?.({ consoleStream: LogConsoleStream.STDERR })
  if (stderrLogger) ctx.log = stderrLogger
  try {
    printJson(await action())
  } catch (error) {
    process.exitCode = 1
    console.error(JSON.stringify({ error: toErrorOutput(error) }))
  } finally {
    ctx.log = originalLog
  }
}

/** Asks on stderr. Without a TTY a confirmation is only possible with `--yes`. */
const confirmOrThrow = async (ctx: IPicGo, message: string, yes: boolean | undefined, defaultValue: boolean): Promise<void> => {
  if (yes === true) return
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw createPageError(ctx, PageErrorCode.ConfirmationRequired)
  const prompt = ctx.cmd.inquirer.createPromptModule({ output: process.stderr })
  const answer = await prompt<IConfirmAnswer>([{ type: 'confirm', name: 'confirmed', message, default: defaultValue }])
  if (!answer.confirmed) throw createPageError(ctx, PageErrorCode.Cancelled)
}

const translate = (ctx: IPicGo, key: ILocalesKey, args?: IStringKeyMap<string>): string => {
  return ctx.i18n.translate<ILocalesKey>(key, args)
}

const printScan = (ctx: IPicGo, scan: IPageScanResult): void => {
  const ready = scan.files.filter(file => file.status === PageFileStatus.Ready)
  const uploader = scan.uploader.configName ? `${scan.uploader.type} (${scan.uploader.configName})` : scan.uploader.type
  if (ready.length > 0) {
    writeLine(translate(ctx, 'CLOUD_PAGE_CLI_FILES_TITLE', { count: String(ready.length), uploader }))
    for (const file of ready) {
      const cached = file.cachedUrl ? ` ${translate(ctx, 'CLOUD_PAGE_CLI_FILE_CACHED')}` : ''
      writeLine(`  [${file.kind}] ${file.displayPath} (${formatSize(file.size)})${cached}`)
    }
  }
  if (scan.inline) {
    const { stylesheets, scripts, modules, fonts, dataFiles } = scan.inline
    if (stylesheets.length + scripts.length + modules.length + fonts.length + dataFiles.length > 0) {
      writeLine(translate(ctx, 'CLOUD_PAGE_CLI_INLINE_SUMMARY', {
        stylesheets: String(stylesheets.length),
        scripts: String(scripts.length),
        modules: String(modules.length),
        fonts: String(fonts.length),
        dataFiles: String(dataFiles.length)
      }))
    }
  }
  const missing = scan.files.filter(file => file.status === PageFileStatus.Missing)
  if (missing.length > 0) {
    writeLine(translate(ctx, 'CLOUD_PAGE_CLI_MISSING_TITLE'))
    for (const file of missing) writeLine(`  ${file.displayPath}`)
  }
  const unsupported = scan.files.filter(file => file.status === PageFileStatus.Unsupported)
  if (unsupported.length > 0) {
    writeLine(translate(ctx, 'CLOUD_PAGE_CLI_UNSUPPORTED_TITLE'))
    for (const file of unsupported) writeLine(`  ${file.displayPath}`)
  }
}

const PROGRESS_KEYS: Record<PageUploadStage, ILocalesKey> = {
  [PageUploadStage.Uploading]: 'CLOUD_PAGE_CLI_PROGRESS_UPLOADING',
  [PageUploadStage.Uploaded]: 'CLOUD_PAGE_CLI_PROGRESS_UPLOADED',
  [PageUploadStage.Cached]: 'CLOUD_PAGE_CLI_PROGRESS_CACHED',
  [PageUploadStage.Failed]: 'CLOUD_PAGE_CLI_PROGRESS_FAILED'
}

const WARNING_KEYS: Record<PageScanWarningCode, ILocalesKey> = {
  [PageScanWarningCode.ScannerFailed]: 'CLOUD_PAGE_CLI_WARNING_SCANNER_FAILED',
  [PageScanWarningCode.InvalidReference]: 'CLOUD_PAGE_CLI_WARNING_INVALID_REFERENCE',
  [PageScanWarningCode.RewriteFailed]: 'CLOUD_PAGE_CLI_WARNING_REWRITE_FAILED',
  [PageScanWarningCode.DynamicPath]: 'CLOUD_PAGE_CLI_WARNING_DYNAMIC_PATH',
  [PageScanWarningCode.InlineFailed]: 'CLOUD_PAGE_CLI_WARNING_INLINE_FAILED'
}

/** Scanner warnings are also in the JSON result; this repeats them for people reading the terminal. */
const printWarnings = (ctx: IPicGo, warnings: IPageScanWarning[]): void => {
  for (const warning of warnings) {
    const location = warning.file ? `${warning.file}${warning.line ? `:${warning.line}` : ''}` : warning.scanner
    writeLine(translate(ctx, WARNING_KEYS[warning.code], { scanner: warning.scanner, message: warning.message, location }))
  }
}

const printProgress = (ctx: IPicGo, progress: IPageUploadProgress): void => {
  writeLine(translate(ctx, PROGRESS_KEYS[progress.stage], {
    index: String(progress.index),
    total: String(progress.total),
    path: progress.file.displayPath,
    reason: progress.reason ?? ''
  }))
}

const resolveCover = (cover: string | false | undefined): string | null | undefined => {
  if (cover === false) return null
  if (cover === undefined) return undefined
  // The CLI resolves a local cover against the current directory, like other file arguments.
  return isRemoteUrl(cover) ? cover : path.resolve(cover)
}

const openPreview = async (ctx: IPicGo, previewUrl: string | null): Promise<void> => {
  if (previewUrl) {
    await ctx.openUrl(previewUrl)
  } else {
    writeLine(translate(ctx, 'CLOUD_PAGE_CLI_NO_PREVIEW'))
  }
}

const applyUploaderOptions = (command: Command): Command => {
  return command
    .option('--uploader <type>', 'uploader type to use instead of the current one')
    .option('--configName <name>', 'uploader configuration name to use')
    .option('--configId <id>', 'uploader configuration ID to use')
}

const registerCloudPageCommand = (ctx: IPicGo, cloud: Command): void => {
  const page = cloud.command('page').description('save, preview and publish Markdown or HTML pages on PicGo Cloud')

  applyUploaderOptions(
    page.command('scan')
      .argument('<file>')
      .description('list the local files a save would upload, without uploading')
      .option('--cover <file-or-url>', 'cover image: a URL, or a file path relative to the current directory')
      .option('--force-upload', 'report cached files as needing upload')
  ).action(async (input: string, options: IScanCommandOptions) => {
    await runPageCommand(ctx, async () => {
      const cover = resolveCover(options.cover)
      const scan = await ctx.cloud.page.scan(path.resolve(input), {
        cover: cover ?? undefined,
        forceUpload: options.forceUpload,
        uploader: options.uploader,
        configName: options.configName,
        configId: options.configId
      })
      printWarnings(ctx, scan.warnings)
      return scan
    })
  })

  applyUploaderOptions(
    page.command('save')
      .argument('<file>')
      .description('upload local media with the current uploader and save the Markdown or HTML file as a private draft')
      .option('--title <title>', 'page title; omitted keeps the page\'s current title, a new page takes the first level-1 heading (Markdown) or <title> (HTML)')
      .option('--cover <file-or-url>', 'cover image: a URL, or a file path relative to the current directory; omitted keeps the page\'s current cover, a new HTML page takes og:image')
      .option('--no-cover', 'remove the page cover (HTML: even when the page declares og:image)')
      .option('-y, --yes', 'upload the listed files without asking')
      .option('--force-upload', 'upload files again even if the upload cache has a URL for them')
      .option('--new-page', 'save as a new page instead of updating the bound one')
      .option('--replace-cloud-draft', 'overwrite a cloud draft that was edited elsewhere')
      .option('--local-copy', 'write <name>.picgo.md or <name>.picgo.html next to the file (default: settings.picgoCloud.pageLocalCopy)')
      .option('--no-local-copy', 'do not write the local copy')
      .option('--open', 'open the draft preview in the browser after saving')
  ).action(async (input: string, options: ISaveCommandOptions) => {
    await runPageCommand(ctx, async () => {
      const onProgress = (progress: IPageUploadProgress): void => printProgress(ctx, progress)
      ctx.on(IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS, onProgress)
      try {
        const result = await ctx.cloud.page.save(path.resolve(input), {
          approvedFiles: async (scan) => {
            printScan(ctx, scan)
            const ready = scan.files.filter(file => file.status === PageFileStatus.Ready)
            const needsUpload = ready.some(file => file.cachedUrl === null)
            if (needsUpload) await confirmOrThrow(ctx, translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_UPLOAD'), options.yes, true)
            return ready.map(file => file.path)
          },
          cover: resolveCover(options.cover),
          title: options.title,
          newPage: options.newPage,
          replaceCloudDraft: options.replaceCloudDraft,
          forceUpload: options.forceUpload,
          localCopy: options.localCopy,
          uploader: options.uploader,
          configName: options.configName,
          configId: options.configId
        })
        printWarnings(ctx, result.warnings)
        if (result.failed.length > 0) {
          process.exitCode = 1
          writeLine(translate(ctx, 'CLOUD_PAGE_CLI_FAILED_SUMMARY', { count: String(result.failed.length) }))
          for (const file of result.failed) writeLine(`  ${file.displayPath}: ${file.reason}`)
        }
        if (options.open === true) await openPreview(ctx, result.page.previewUrl)
        return result
      } finally {
        ctx.off(IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS, onProgress)
      }
    })
  })

  page.command('status')
    .argument('<file>')
    .description('show the page bound to this file, with its preview, draft and public URLs')
    .option('--open', 'open the draft preview in the browser')
    .option('--forget-pending <key>', 'drop the pending publish or withdraw with this key (the server state is kept)')
    .action(async (input: string, options: IStatusCommandOptions) => {
      await runPageCommand(ctx, async () => {
        const markdownPath = path.resolve(input)
        const status = options.forgetPending
          ? await ctx.cloud.page.forgetPending(markdownPath, options.forgetPending)
          : await ctx.cloud.page.getStatus(markdownPath)
        if (options.open === true) await openPreview(ctx, status.page.previewUrl)
        return status
      })
    })

  page.command('publish')
    .argument('[file]')
    .description('publish the saved draft of this file, or of the page given by --page')
    .option('-y, --yes', 'publish without asking')
    .option('--ignore-local-changes', 'publish the saved draft even if the Markdown changed after saving')
    .option('--page <id>', 'publish the page with this ID instead of the page bound to a file')
    .action(async (input: string | undefined, options: IPublishCommandOptions) => {
      await runPageCommand(ctx, async () => {
        requireFileOrPage(ctx, input, options.page)
        if (options.page !== undefined) {
          const current = await ctx.cloud.page.get(options.page)
          await confirmOrThrow(ctx, current.publicUrl
            ? translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_REPUBLISH', {
              title: current.title, draftVersion: String(current.draftVersion), url: current.publicUrl
            })
            : translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_PUBLISH', { title: current.title, draftVersion: String(current.draftVersion) }), options.yes, false)
          return await ctx.cloud.page.publishPage(options.page, {
            expectedDraftVersion: current.draftVersion,
            expectedPublicationVersion: current.publicationVersion
          })
        }
        const markdownPath = path.resolve(input ?? '')
        const status = await ctx.cloud.page.getStatus(markdownPath)
        const { page: current } = status
        let message: string
        if (status.pending) {
          if (status.pending.action !== PageOperationAction.Publish) throw createPageError(ctx, PageErrorCode.OperationPending)
          message = translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_RETRY', { title: current.title, action: status.pending.action })
        } else {
          if (status.draftChanged) throw createPageError(ctx, PageErrorCode.DraftConflict)
          if (status.localChanged === true && options.ignoreLocalChanges !== true) {
            throw createPageError(ctx, PageErrorCode.LocalChanged, { path: markdownPath })
          }
          message = current.publicUrl
            ? translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_REPUBLISH', {
              title: current.title, draftVersion: String(current.draftVersion), url: current.publicUrl
            })
            : translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_PUBLISH', { title: current.title, draftVersion: String(current.draftVersion) })
        }
        await confirmOrThrow(ctx, message, options.yes, false)
        return await ctx.cloud.page.publish(markdownPath, {
          expectedDraftVersion: current.draftVersion,
          expectedPublicationVersion: current.publicationVersion,
          ignoreLocalChanges: options.ignoreLocalChanges
        })
      })
    })

  page.command('withdraw')
    .argument('[file]')
    .description('take the published page offline (of this file, or the page given by --page); the draft and its URL are kept')
    .option('-y, --yes', 'withdraw without asking')
    .option('--page <id>', 'withdraw the page with this ID instead of the page bound to a file')
    .action(async (input: string | undefined, options: IWithdrawCommandOptions) => {
      await runPageCommand(ctx, async () => {
        requireFileOrPage(ctx, input, options.page)
        if (options.page !== undefined) {
          const current = await ctx.cloud.page.get(options.page)
          if (!current.online) return { markdownPath: null, page: current, cacheWindowSeconds: null }
          await confirmOrThrow(ctx, translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_WITHDRAW', {
            title: current.title, url: current.publicUrl ?? ''
          }), options.yes, false)
          return await ctx.cloud.page.withdrawPage(options.page, { expectedPublicationVersion: current.publicationVersion })
        }
        const markdownPath = path.resolve(input ?? '')
        const status = await ctx.cloud.page.getStatus(markdownPath)
        const { page: current } = status
        if (status.pending) {
          if (status.pending.action !== PageOperationAction.Withdraw) throw createPageError(ctx, PageErrorCode.OperationPending)
          await confirmOrThrow(ctx, translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_RETRY', {
            title: current.title, action: status.pending.action
          }), options.yes, false)
          return await ctx.cloud.page.withdraw(markdownPath)
        }
        if (!current.online) return { markdownPath, page: current, cacheWindowSeconds: null }
        await confirmOrThrow(ctx, translate(ctx, 'CLOUD_PAGE_CLI_CONFIRM_WITHDRAW', {
          title: current.title, url: current.publicUrl ?? ''
        }), options.yes, false)
        return await ctx.cloud.page.withdraw(markdownPath, { expectedPublicationVersion: current.publicationVersion })
      })
    })

  page.command('bind')
    .argument('<file>')
    .requiredOption('--page <id>', 'ID of an existing page of the current account')
    .description('connect this file to an existing page without changing the cloud draft')
    .action(async (input: string, options: { page: string }) => {
      await runPageCommand(ctx, async () => await ctx.cloud.page.bind(path.resolve(input), options.page))
    })

  page.command('list')
    .description('list the pages of the current account')
    .option('--limit <limit>', 'number of pages to return (1-100)', '20')
    .option('--offset <offset>', 'number of pages to skip', '0')
    .option('--search <keyword>', 'only pages whose title contains this text (case-insensitive)')
    .action(async (options: { limit?: string, offset?: string, search?: string }) => {
      await runPageCommand(ctx, async () => await ctx.cloud.page.list({
        limit: parseInteger(options.limit),
        offset: parseInteger(options.offset),
        search: options.search
      }))
    })
}

export { registerCloudPageCommand }
