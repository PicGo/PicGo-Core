## Why

PicGo Cloud Pages turn a Markdown file into a hosted page. The first CLI draft (PR #210) uploaded the media privately to PicGo Cloud and asked Hub which files a draft needs. The owner replaced that model: PicGo finds the local files itself, uploads them with the user's current image host, and sends Hub plain Markdown with URLs. The PicGo desktop app will use the same workflow, so it has to be a library API first and a CLI second.

## What Changes

- Add a local, dependency-free Markdown scanner that finds local media references and rewrites only their destination bytes.
- Upload approved files through the normal `ctx.upload` pipeline with the current (or a selected) uploader, with per-file results, progress events and partial-failure handling.
- Cache upload URLs by file content hash and uploader identity so unchanged files are not uploaded again.
- Save the rewritten Markdown as the page draft (`PUT /api/pages/:id/draft` with `coverUrl`) and write `<name>.picgo.md` next to the original, controlled by `settings.picgoCloud.pageLocalCopy` (default on).
- Publish and withdraw from the CLI with confirmation, draft/publication version checks and idempotent retry keys. Drop `preflight`, `--confirm <token>`, `inspect-source` and private-asset binding from #210.
- Expose `ctx.cloud.page` (`PageService`) with typed results and `PageError` codes, and thin `picgo cloud page scan|save|status|publish|withdraw|bind|list` commands.

## Capabilities

### New Capabilities

- `cloud-page-workflow`: Save, preview and publish a local Markdown file as a PicGo Cloud Page, uploading its local media with the user's uploader.

### Modified Capabilities

## Impact

- New public API: `ctx.cloud.page`, `PageService`, `PageError`, page enums and types, `IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS`.
- New config key `settings.picgoCloud.pageLocalCopy`; new local files in the PicGo config directory: `cloud-pages/*.json` (bindings) and `picgo-cloud-page-upload-cache.json`.
- Depends on the Hub page API without `inspect-source`/`preflight` and with `coverUrl` drafts, being changed in picgo-hub in parallel. No new npm dependencies.
