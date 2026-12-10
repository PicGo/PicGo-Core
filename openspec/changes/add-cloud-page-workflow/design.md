## Context

Hub page authoring is admin-gated (`GET /api/profile/me` → `pageAuthoringEnabled`; other accounts get `403 FORBIDDEN`). Hub no longer inspects sources or binds private assets: a draft is `{ draftVersion, title, markdown, coverUrl }`, publish is `{ key, publicationVersion, draftVersion }`, withdraw is `{ key, publicationVersion }`. The owner approved the decisions below.

## Goals / Non-Goals

Goals: a library API the desktop app can drive with its own confirmation UI; a thin CLI; byte-preserving rewrites; no new dependencies.

Non-goals: a full CommonMark parser; Obsidian `![[embeds]]`; `srcset`; deleting uploaded files when a page is deleted.

## Decisions

### Scanner without a Markdown parser

No markdown-it or other parser is added. The scanner blanks regions that cannot hold references (front matter, fenced and indented code, inline code, HTML comments) with spaces of the same length, then matches images, reference definitions, standalone media links and `<img|video|audio|source src>` in what remains. Offsets survive blanking, so each match is the exact byte range of its path and the rewrite replaces only those ranges. Indented code is only recognised after a blank line outside lists, because list continuation lines use the same indentation. A standalone media link is a link to an audio/video file that is alone in its paragraph or list item.

### What counts as local

Not local: any URL scheme other than `file:`, `//host` URLs, `#anchors`. Local: relative paths (against the Markdown directory), absolute paths, Windows drive and UNC paths, `file:` URLs. `%XX` is decoded (the literal name is tried as well), a trailing `?query`/`#hash` is dropped if needed, and on macOS/Linux `\` separators are tried as `/`. Only image, video and audio files (by extension) are uploaded, so untrusted Markdown cannot pull `.env` or other files into an upload; others are reported as unsupported. Missing files are reported and keep their path.

### Two-phase confirmation

`scan(md)` returns every local file with kind, size, status, references and cached URL. `save(md, { approvedFiles })` scans again (files may have changed) and uploads only approved paths. `approvedFiles` can also be a callback receiving the fresh scan; returning `false` cancels before anything is created or uploaded. The CLI prints the list on stderr and asks, `--yes` skips, and without a TTY `--yes` is required. When every ready file is cached, the CLI does not ask. The cover is a file like the others and needs approval too.

### Uploads

Files go one at a time through `ctx.upload([path], uploaderOption)`, so transformers, plugins, URL rewrite rules and the desktop gallery hooks apply. The `FAILED` event gives the reason. One file per call keeps results per file. Failures do not stop the save: failed, missing and unapproved references keep their local path.

### Upload cache

`<config dir>/picgo-cloud-page-upload-cache.json` maps `sha256(uploader identity):sha256(content)` to the URL. The uploader identity hashes the uploader type, configuration ID, the configuration values (secrets are only hashed), the transformer and URL rewrite rules, so switching or reconfiguring the image host uploads again. Identical files in one save upload once. `forceUpload` bypasses it. The newest 10,000 entries are kept. The cache cannot tell that a host deleted a file; `--force-upload` is the escape hatch.

### Local copy

`<name>.picgo.md` is written next to the Markdown (BOM and line endings kept) before the Hub request, so the uploads are not lost if the request fails. `settings.picgoCloud.pageLocalCopy` (default `true`) controls it, `localCopy` overrides it per call. A `.picgo.md` source writes no copy. Hub receives the same text without a BOM.

### Binding, conflicts, publication

Kept from #210: an account-scoped binding file per Markdown realpath, a lock against concurrent processes, idempotent page creation by client UUID, conflict detection by draft version plus a digest of the last sent draft (a lost save response is not a conflict), and pending publish/withdraw operations retried with the same key. New: the binding stores the hash of the Markdown at the last save. `publish` refuses when the cloud draft changed since that save (`PAGE_DRAFT_CONFLICT`), when the Markdown changed since then (`PAGE_LOCAL_CHANGED`, overridable), or when the caller's expected versions no longer match. The CLI reads status, confirms, then publishes with the versions it showed.

### Errors

`PageError` has a stable `code` (`PageErrorCode`), the Hub `status`/`apiCode`, `details` and a localized message. Hub errors map by HTTP status and backend code, never by message: 401 → login, 403 `FORBIDDEN` → authoring disabled, 404, 409 draft/publication conflict and page limit, 413, 503 unavailable.

## Risks / Trade-offs

- The scanner is heuristic at the edges (HTML blocks such as `<pre>`, link reference definitions spanning lines, nested containers mixing lists and indented code). The user confirms the list, and missed files simply stay local.
- One upload per file is slower than batching but gives exact per-file results.
- Page creation happens after approval and before uploads, so a conflict fails before any upload, but a failing upload pipeline still leaves a created (empty) page on first save.
