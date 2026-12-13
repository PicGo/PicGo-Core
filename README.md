<div align="center">
  <h3>Special thanks to</h3>
  <table>
    <tr>
      <td align="center" valign="middle" width="50%">
        <a href="https://modelflare.dev/sign-up?partner=1GIMVVBLWP1V">
          <img alt="Modelflare sponsorship" width="400" src="https://pics.picgo.app/m/ef1a160c-c9ce-4605-9b9c-b2d355cd2de4.png">
        </a>
        <h3><a href="https://modelflare.dev/sign-up?partner=1GIMVVBLWP1V">Modelflare</a></h3>
        <p>Modelflare: Full strength, stable, nothing watered down. Global SOTA models at a lower cost.</p>
      </td>
      <td align="center" valign="middle" width="50%">
        <a href="https://castaly.modelflare.dev/sign-up?partner=1GIMVVBLWP1V">
          <img alt="Castaly sponsorship" width="400" src="https://pics.picgo.app/m/284def41-2f23-47e6-9d64-7017d386a221.png">
        </a>
        <h3><a href="https://castaly.modelflare.dev/sign-up?partner=1GIMVVBLWP1V">Castaly</a></h3>
        <p>Castaly: Full strength, no upscaling. 40+ image and video models, including NSFW.</p>
      </td>
    </tr>
    <tr>
      <td align="center" valign="middle" width="50%">
        <a href="https://www.nocobase.com/?utm_source=picgo">
          <img alt="NocoBase sponsorship" width="400" src="https://static-docs.nocobase.com/Logo-Black.png">
        </a>
        <h3><a href="https://www.nocobase.com/?utm_source=picgo">NocoBase</a></h3>
        <p>AI + No-Code Build reliable business systems</p>
      </td>
      <td align="center" valign="middle" width="50%">
        <a href="https://console.neon.tech/app/?promo=PicGo">
          <picture>
            <source media="(prefers-color-scheme: dark)" srcset="https://neon.com/brand/neon-logo-dark-color.svg">
            <source media="(prefers-color-scheme: light)" srcset="https://neon.com/brand/neon-logo-light-color.svg">
            <img alt="Neon sponsorship" width="400" src="https://neon.com/brand/neon-logo-dark-color.svg">
          </picture>
        </a>
        <h3><a href="https://console.neon.tech/app/?promo=PicGo">Neon</a></h3>
        <p>Fast Postgres Databases for Teams and Agents</p>
      </td>
    </tr>
  </table>
</div>

---

# PicGo-Core

![standard](https://img.shields.io/badge/code%20style-standard-green.svg?style=flat-square)
![GitHub](https://img.shields.io/github/license/mashape/apistatus.svg?style=flat-square)
[![Build Status](https://img.shields.io/endpoint.svg?url=https%3A%2F%2Factions-badge.atrox.dev%2Fpicgo%2Fpicgo-core%2Fbadge%3Fref%3Dmaster&style=flat-square)](https://actions-badge.atrox.dev/picgo/picgo-core/goto?ref=master)
![npm](https://img.shields.io/npm/v/picgo.svg?style=flat-square)
[![PicGo Convention](https://img.shields.io/badge/picgo-convention-blue.svg?style=flat-square)](https://github.com/PicGo/bump-version)
![node](https://img.shields.io/badge/node-%3E%3D20.0.0-blue?style=flat-square)

![picgo-core](https://cdn.jsdelivr.net/gh/Molunerfinn/test/picgo/picgo-core-fix.jpg)

A tool for image uploading. Both CLI & api supports. It also supports plugin system, please check [Awesome-PicGo](https://github.com/PicGo/Awesome-PicGo) to find powerful plugins.

More details please see the [Homepage](https://picgo.app/) of PicGo.

**Typora supports PicGo-Core natively**.

## Installation

PicGo requires Node.js >= 20.19.0 or >= 22.12.0. For older PicGo versions (<= v1.5.x), Node.js >= 16 is sufficient. Cause we need the [stability of ES Module support](https://joyeecheung.github.io/blog/2025/12/30/require-esm-in-node-js-from-experiment-to-stability/).

### Global install

```bash
npm install picgo -g

# or

yarn global add picgo
```

### Local install

```bash
npm install picgo -D

# or

yarn add picgo -D
```

## Usage

### Use in CLI

> PicGo uses `SM.MS(S.EE)` as the default upload image host.

Show help:

```bash
$ picgo -h

  Usage: picgo [options] [command]

  Options:
    -v, --version                            output the version number
    -d, --debug                              debug mode
    -s, --silent                             silent mode
    -c, --config <path>                      set config path
    -p, --proxy <url>                        set proxy for uploading
    -h, --help                               display help for command

  Commands:
    install|add [options] <plugins...>       install picgo plugin
    uninstall|rm <plugins...>                uninstall picgo plugin
    update [options] <plugins...>            update picgo plugin
    set <module> [name] [configName]         configure config of picgo modules (uploader/transformer/plugin)
    upload|u [input...]                      upload, go go go
    use [module] [name] [configName]         use module (uploader/transformer/plugin) of picgo
    get                                       get current picgo module config (uploader/transformer/plugins)
    i18n [lang]                              change picgo language
    uploader                                 manage uploader configurations
    server [options]                         run PicGo as a standalone server
    login [token]                            login to cloud.picgo.app
    logout                                   logout from cloud.picgo.app
    cloud                                    manage PicGo Cloud
    help [command]                           display help for command
```

#### Upload a picture from path

```bash
picgo upload /xxx/xx/xx.jpg
```

#### Upload with a saved configuration

Use `--configName` to choose a saved configuration for one upload. Add `--uploader` when the same name exists in multiple uploader types. You can also use `--configId`; a unique ID match takes precedence over the name, and an unresolved ID falls back to the name when provided.

```bash
picgo upload ./photo.png --configName=Work
picgo upload ./photo.png --uploader=github --configName="Work Images"
picgo upload ./photo.png --uploader=github --configId=your-config-id --configName=Work

# Upload from the clipboard with a saved configuration.
picgo upload --configName=Work
```

These options use the same lookup rules as HTTP and SDK uploads and do not change saved defaults. Without these options, `picgo upload` retains its existing default behavior. Existing local input files are retained after upload; only temporary multipart files and clipboard images created by PicGo are cleaned up. Clipboard filenames keep the existing `YYYYMMDDHHmmssSSS.png` format.

#### Upload a picture from clipboard

> picture from clipboard will be converted to `png`

```bash
picgo upload
```

Thanks to [vs-picgo](https://github.com/Spades-S/vs-picgo) && [Spades-S](https://github.com/Spades-S) for providing the method to upload picture from clipboard.

#### Machine-readable upload output

Use `--format json` when `picgo upload` is called from scripts or AI agents:

```bash
picgo upload ./a.png ./b.png --format json > result.json
```

- stdout contains exactly one line: a JSON array with one item per input, each with `imgUrl`, `origin`, `fileName`, `type`, `contentType`, `size`, `width`, `height` and `extname`. Failed items have no `imgUrl`. The result is printed even with `-s` (silent mode).
- Logs and progress lines go to stderr (logs are still written to the log file as usual), so stdout can be parsed directly.
- If nothing was uploaded, stdout is empty and stderr ends with a one-line reason.

Example output:

```json
[{"imgUrl":"https://example.com/a.png","origin":"/path/to/a.png","fileName":"a.png","type":"github","contentType":"image/png","size":1234,"width":100,"height":100,"extname":".png"}]
```

`picgo upload` exits with `0` only when every input was uploaded successfully. It exits with `1` when:

- any explicitly given path does not exist (the remaining paths are still uploaded);
- all explicitly given paths do not exist — nothing is uploaded and the clipboard is **not** used as a fallback;
- the `--uploader` / `--configName` / `--configId` selection cannot be resolved;
- the upload throws, returns no result, or any result item has no `imgUrl`.

Running `picgo upload` without any input still uploads the clipboard image.

#### Run as a server

```bash
picgo server -p 36677 -h 127.0.0.1
```

##### Select a configuration for one upload

Add `uploader`, `configName`, or `configId` to `POST /upload` to choose an existing saved configuration for that request. Configuration names are recommended for readability. Use URL encoding for names containing spaces, Chinese characters, or other special characters:

```js
const url = new URL('http://127.0.0.1:36677/upload')
url.searchParams.set('uploader', 'github')
url.searchParams.set('configName', 'Work')

const response = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ list: ['/absolute/path/photo.png'] })
})
const result = await response.json()
```

The same query parameters work with an empty body for clipboard uploads, JSON without `list` or with an empty `list`, and multipart uploads using the `files` field. If server authentication is enabled, include your existing `Authorization: Bearer <secret>` header.

| Upload options | Behavior |
| --- | --- |
| No upload options | Existing default upload behavior. |
| `uploader=github` | Use GitHub's currently selected configuration (`defaultId`, falling back to its first configuration). |
| `uploader=github&configName=Work` | Find `Work` within GitHub, ignoring case and surrounding whitespace. |
| `configName=Work` | Search registered uploader types; exactly one configuration must match. |
| `configId=<id>` | Search by exact ID, optionally restricted by `uploader`. IDs remain stable when configurations are renamed. |
| Both `configId` and `configName` | Use a unique ID match first; if it cannot be uniquely resolved, try the name. |

Unknown uploaders, missing or ambiguous configurations, and blank or repeated upload parameters return HTTP `400` with `{ success: false, result: [], items: [], code, message }`. Messages explain the lookup failure or ambiguity; specify `uploader` to disambiguate names shared across types. Invalid upload options never fall back to the global default uploader. Existing authentication failures remain HTTP `401`.

Upload options do not change global defaults or save the requested configuration to disk. Concurrent requests can use different configurations. Plugins that read configuration through the context passed to their lifecycle handler see the request's configuration; plugins that cache global configuration may need adaptation. Explicit plugin persistence and Cloud session maintenance retain their normal behavior. `uploader=picgo-cloud` uses the current Cloud login; these options do not switch Cloud accounts.

Applications providing a custom internal server upload adapter must forward the optional `UploadOptions` argument to `picgo.upload`: `uploadPaths(paths, options)` forwards to `picgo.upload(paths, options)`, and `uploadClipboard(options)` forwards to `picgo.upload(undefined, options)`. Existing adapters can still handle requests without selectors, but ignoring these options will ignore the requested destination.

##### PicGo Cloud Page routes

The server (both `picgo server` and the PicGo desktop app) also exposes the [Cloud Page](#publish-markdown-as-a-picgo-cloud-page) workflow. The routes behave like `picgo cloud page …` with `--yes`, use the current PicGo Cloud login, and take JSON:

| Route | Input | Same as |
| --- | --- | --- |
| `POST /page/scan` | `{ path, pageId?, newPage?, cover?, forceUpload?, uploader?, configName?, configId? }` | `picgo cloud page scan <path>` |
| `POST /page/save` | `{ path, pageId?, newPage?, title?, cover?, localCopy?, replaceCloudDraft?, forceUpload?, uploader?, configName?, configId? }` | `picgo cloud page save <path> --yes` |
| `POST /page/publish` | `{ pageId, expectedDraftVersion?, expectedPublicationVersion? }` | `picgo cloud page publish --page <id>` |
| `POST /page/withdraw` | `{ pageId, expectedPublicationVersion? }` | `picgo cloud page withdraw --page <id>` |
| `GET /page/list?search=&limit=&offset=` | query string | `picgo cloud page list` |
| `GET /page/status?path=` | query string | `picgo cloud page status <path>` |

- `POST /page/scan` is read-only: it reports what a save with the same body would upload (`result.files` with `status` `ready` / `missing` / `unsupported`, `size` and `cachedUrl`, plus `suggestedTitle`, `inline`, `uploader` and `warnings`) and never uploads, binds or saves. `pageId` and `newPage` are validated but do not change the scan, so the same body can be sent to scan and then to save.
- `POST /page/save` uploads every ready local media file found in the page and saves the private draft. It **never publishes**; call `POST /page/publish` with the returned `result.page.id` for that.
- A save where some uploads failed still answers HTTP 200 with `success: true`: the draft is saved, the failed files are listed in `result.failed` and keep their local path in the draft. Check `result.failed.length` (and `result.missing`) after every save.
- `path` must be the absolute path of an existing `.md`, `.markdown`, `.html` or `.htm` file. A relative `cover` path resolves against the page file; `cover: null` removes the cover, even when an HTML page declares `og:image`. An omitted `title` or `cover` keeps the page's current one; a new page takes them from the document. `pageId` saves the file into that existing page and cannot be combined with `newPage`: the file is first bound to that page (like `picgo cloud page bind`) unless it is already bound to it. The bind and the save are separate steps, so if the save then fails, the file stays bound to the new page.
- In the desktop app, page media goes through the app's own upload flow (rename, album, notifications, clipboard). `uploader`, `configName` and `configId` work as for `POST /upload` in both `picgo server` and the desktop app: they choose a saved configuration for this request only, `result.uploader` and `cachedUrl` reflect it, and an unknown or ambiguous selection answers 400 with the same codes as `POST /upload`. Without them, the current uploader (the app's, in the desktop app) is used.
- Success is `{ success: true, result }`, where `result` is the same JSON the CLI prints. Failure is `{ success: false, code, message, details? }`. Branch on `code`, not only on the HTTP status: `PAGE_LOGIN_REQUIRED` (not logged in to PicGo Cloud) is 401 (in the desktop app its message asks the user to sign in to PicGo Cloud in the app instead of running `picgo login`), and so is a missing or wrong server secret, which answers `{ success: false, message: 'Unauthorized' }` without a `code`. Other codes include `PAGE_AUTHORING_DISABLED` (403), `PAGE_NOT_BOUND` / `PAGE_NOT_FOUND` (404), `PAGE_DRAFT_CONFLICT` / `PAGE_PUBLICATION_CONFLICT` / `PAGE_OPERATION_PENDING` (409), `PAGE_REQUEST_FAILED` (502), an upload option error code (400), or `INVALID_ARGUMENTS` (400).
- **Requests with an `Origin` header are refused with 403 `ORIGIN_NOT_ALLOWED`**, CORS preflights included, so web pages open in a browser cannot save or publish pages through the local server. Call these routes from local tools such as curl or Node.js, which do not send `Origin`. If a server secret is configured, it is required as for `POST /upload`.

```bash
curl -X POST http://127.0.0.1:36677/page/save \
  -H 'Content-Type: application/json' \
  -d '{"path":"/Users/me/notes/post.md"}'
```

#### Login to [PicGo Cloud](https://cloud.picgo.app)

```bash
picgo login
# or
picgo login <token>
```

#### Logout from [PicGo Cloud](https://cloud.picgo.app)

```bash
picgo logout
```

#### Check PicGo Cloud login status

Use `picgo cloud auth status` to inspect the current PicGo Cloud login state without triggering an interactive login. The check is non-blocking: when there is no local token it returns immediately without any network request.

```bash
picgo cloud auth status

# machine-readable output
picgo cloud auth status --format json
```

The command sets a process exit code so it can be used in scripts:

| Status        | Meaning                                          | Exit code |
| ------------- | ------------------------------------------------ | --------- |
| `logged_in`   | Token is valid                                   | `0`       |
| `logged_out`  | No local token                                   | `1`       |
| `invalid`     | Token exists but is rejected by the server (401) | `2`       |
| `error`       | Probe failed (network / server error)            | `3`       |

The `--format json` output is a single line, e.g.:

```json
{"status":"logged_in","loggedIn":true,"user":"someone","plan":1}
```

#### Publish Markdown as a PicGo Cloud Page

Pages are available to every PicGo Cloud account. `PAGE_AUTHORING_DISABLED` means the PicGo Cloud server has Pages turned off.

`picgo cloud page save` scans a local Markdown file for the local files it references, uploads them with your current uploader (the same pipeline as `picgo upload`, so plugins and transformers apply), replaces the references with the returned URLs and saves the result as a private page draft. The original file is never modified.

```bash
picgo cloud login

# See what would be uploaded, without uploading
picgo cloud page scan ./post.md

# Upload after confirming the list, save the draft and open its preview
picgo cloud page save ./post.md --cover ./cover.png --open

# Publish the saved draft, or take it offline again
picgo cloud page publish ./post.md
picgo cloud page withdraw ./post.md

# Page state, preview/editor/public URLs and pending operations
picgo cloud page status ./post.md
picgo cloud page list
picgo cloud page list --search notes --limit 20 --offset 0

# Publish or withdraw a listed page by ID, without a local file
picgo cloud page publish --page <id>
picgo cloud page withdraw --page <id>
```

Found references: `![alt](path "title")` (also `<path with spaces>`), reference images `![alt][ref]` with `[ref]: path`, links to audio or video files, standalone or inside a sentence (`[clip](./clip.mp4)`; Pages shows a standalone link as a player and an inline one as a normal link), and the `src` of HTML `<img>`, `<video>`, `<audio>` and `<source>` tags. Code blocks, inline code, HTML comments and front matter are skipped. Paths are resolved relative to the Markdown file; absolute paths, Windows paths and `file://` URLs also work, and `%20`-style encoding is decoded. Only image, video and audio files are uploaded. Missing files and files you did not approve keep their local path, and so do files whose upload failed: the page is still saved and the failures are listed (exit code 1).

- Results are JSON on stdout. The file list, prompts and progress go to stderr. Errors print `{"error":{"code","message","details"}}` on stderr with exit code 1.
- The Markdown source can be up to 1 MiB of UTF-8 on the Free plan and 2 MiB on paid plans (`PAGE_SOURCE_TOO_LARGE`). Local media is uploaded and linked by URL, so it does not count. See [Pages limits](https://docs.picgo.app/cloud/pages#limits).
- `save` and `publish` ask for confirmation. Pass `--yes` to skip it; without a terminal, `--yes` is required.
- `--cover <file-or-url>` takes a URL or a file path relative to the current directory; a local cover is uploaded like the other files. `--no-cover` removes it.
- Without `--title` / `--cover`, a save keeps the page's current title and cover, so only the content decides whether it is a change. A new page takes them from the document: the first level-1 heading (or the file name) of Markdown, the `<title>` and `og:image` of HTML. A heading or `<title>` changed later does not rename an existing page; pass `--title` for that.
- `--uploader`, `--configName` and `--configId` pick another uploader configuration, as in `picgo upload`.
- Uploads are cached by file content and uploader configuration, so unchanged files are not uploaded again. Switching or reconfiguring the uploader uploads them again; `--force-upload` always does.
- A copy of the rewritten Markdown is written next to the original as `<name>.picgo.md`. Set `settings.picgoCloud.pageLocalCopy` to `false` in the config file to turn it off (the PicGo app uses the same key), or pass `--no-local-copy` / `--local-copy` for one run.
- The file is bound to its page per PicGo Cloud account. `save` refuses to overwrite a draft whose content was edited elsewhere (use `--replace-cloud-draft` after reviewing it); a title or cover changed elsewhere is kept, and `publish` refuses a draft that changed elsewhere or a Markdown file that changed after the last save (`--ignore-local-changes` publishes the saved draft anyway). `--new-page` saves as a new page; `bind <md> --page <id>` connects a moved file to an existing page.
- A publish or withdraw that fails without a definite answer (network error, 429, 5xx) is retried twice with the same request key. If it still fails, running the command again retries it, and `status --forget-pending <key>` drops it locally.
- Saving a file whose draft is already in the cloud does not create a new draft version; the result has `unchanged: true`.
- `list --search <keyword>` keeps only pages whose title contains the text, ignoring case. `total` and `pageLimit` still count all your pages; `matchedTotal` counts the matches (`null` when an older server does not report it) and `hasMore` follows the filtered list. In code, pass `search` to `list({ limit, offset, search })`.

#### Inspect current module config

Use `picgo get` to read the currently selected picgo modules. Each subcommand supports `--format pretty|json` (defaults to `pretty`).

```bash
# current uploader type (resolved as picBed.uploader -> picBed.current -> picgo-cloud)
picgo get uploader

# current transformer (defaults to path)
picgo get transformer

# installed plugins with enabled/disabled state
picgo get plugins

# machine-readable output
picgo get uploader --format json
picgo get plugins --format json
```

In `json` mode each command prints a single parseable line, e.g.:

```json
{"uploader":"github"}
{"transformer":"path"}
{"plugins":[{"name":"picgo-plugin-xxx","enabled":true}]}
```

#### Manage uploader configs

Since v1.8.0, PicGo-Core supports multiple configurations per uploader. Just like the configuration of the Electron version of PicGo.

You can use `picgo set uploader <type> [configName]` to configure different uploader configurations.

And you can use `picgo use uploader <type> [configName]` to switch between different uploader configurations.

For example:

```bash
picgo set uploader github Test

picgo use uploader github Test
```

For more details, you can use `picgo uploader -h` to check the help of uploader management:

```bash
Usage: picgo uploader [options] [command]


Options:
  -h, --help                                display help for command

Commands:
  list [type]                               list uploader configurations
  rename <type> <oldName> <newName>         rename a config
  copy <type> <configName> <newConfigName>  copy a config (does not switch current uploader)
  rm <type> <configName>                    remove a config
```

Use `picgo uploader list [type] --format json` to get the saved configurations as a single parseable line. Only metadata is printed — config values such as tokens are never included. `current` is resolved the same way as uploads (`picBed.uploader` -> `picBed.current` -> `picgo-cloud`), and an uploader type without configs has `"configs": []`:

```bash
picgo uploader list --format json
picgo uploader list github --format json
```

```json
{"current":"github","uploaders":[{"type":"github","isCurrent":true,"configs":[{"id":"your-config-id","name":"Work","isDefault":true,"createdAt":1700000000000,"updatedAt":1700000000000}]}]}
```

`picgo uploader list` exits with `1` (and prints nothing to stdout in json mode) when the given type is not registered. `picgo uploader rename/copy/rm` exit with `1` when the operation fails.


#### Init a picgo plugin template

Note: the plugin's template initializer has moved to the standalone [picgo-init](https://github.com/PicGo/PicGo-Init) package.

You can use the following command to init a picgo plugin template:

```bash
npx picgo-init plugin <your-plugin-folder>
```

### Use in node project

#### Common JS

```js
const { PicGo } = require('picgo')
```

#### ES Module

```js
import { PicGo } from 'picgo'
```

#### API usage example

```js
const picgo = new PicGo()

// upload a picture from path
picgo.upload(['/xxx/xxx.jpg'])

// upload a picture from clipboard
picgo.upload()
```

The SDK accepts the same selectors in the second argument:

```js
import { PicGo, UploadOptionError } from 'picgo'

const picgo = new PicGo()

try {
  await picgo.upload(['/absolute/path/photo.png'], {
    uploader: 'github',
    configName: 'Work'
  })

  // A globally unique name can identify both the uploader and its configuration.
  await picgo.upload(undefined, { configName: 'Work' })
} catch (error) {
  if (error instanceof UploadOptionError) {
    console.error(error.code, error.message)
  } else {
    throw error
  }
}
```

Invalid upload options reject the upload promise before processing inputs. Error codes are `INVALID_UPLOAD_OPTION`, `UNKNOWN_UPLOADER`, `UPLOAD_CONFIG_NOT_FOUND`, and `UPLOAD_CONFIG_AMBIGUOUS`. Temporary `setConfig`/`unsetConfig` calls on a scoped upload context affect that upload only; explicit `saveConfig`/`removeConfig` calls remain persistent. Existing SDK calls without upload options keep their behavior.

#### Publish an HTML file as a PicGo Cloud Page

The same commands accept an `.html`/`.htm` file. PicGo uploads its local media with your current uploader, inlines everything else, and saves one self-contained HTML string as the draft (written next to the original as `<name>.picgo.html`, controlled by the same `settings.picgoCloud.pageLocalCopy` switch).

```bash
picgo cloud page scan ./site/index.html     # media to upload, files to inline, warnings
picgo cloud page save ./site/index.html --open
picgo cloud page publish ./site/index.html
```

- **Uploaded media.** These are uploaded:
  - `img src`/`srcset`, `video src`/`poster`, `audio src`, `source src`/`srcset`;
  - `link rel="icon"`/`apple-touch-icon` `href`, `input type="image"` `src`, `<meta property="og:image">`;
  - CSS `url()` in `<style>`, `style=""` and inlined stylesheets;
  - string literals in scripts that name an existing local image, video or audio file.
- **Inlined files.**
  - Local `<link rel="stylesheet">` becomes `<style>`. Local `@import` is inlined recursively and `url()` paths are re-based on the page.
  - Fonts referenced from CSS become `data:` URIs.
  - Classic `<script src>` is inlined, or loaded from a `data:` URL when it has `defer`/`async`.
  - Local ES modules (`<script type="module" src>`, static `import`/`export from`, literal `import()`) become `data:` URLs under bare names `picgo-local/<path>` in one `<script type="importmap">`, merged into an existing one.
  - JSON/text data files named by script literals (for example `fetch("data.json")`) become `data:` URLs.
- **Path resolution.** Paths starting with `/` are tried against the page directory first. Script literals resolve against the page, then against the script.
- **Not resolved.** Paths built at runtime (`'img/' + name`, `` `${dir}/a.png` ``, `import(expr)`) cannot be resolved and are reported as `DYNAMIC_PATH` warnings with file and line. Missing local stylesheets and scripts are reported as `INLINE_FAILED`.
- **Not scanned.** `<template>` and `<noscript>` contents are scanned like the rest of the page. Comments, `<textarea>`, `<title>` and non-JavaScript scripts (for example `application/ld+json`) are not scanned, and neither are `<a href>`, `<object>`, `<embed>`, `<track>` and `<iframe>`.
- **Title and cover.** A new page takes them from `<title>` and `og:image`. Later saves without `--title`/`--cover` keep the page's current ones. `--no-cover` removes the cover even when the page declares `og:image`.
- **Size limit.** The result can be up to your plan's per-file limit, at most 20 MiB of UTF-8: 10 MiB on the Free plan and 20 MiB on paid plans (`PAGE_HTML_TOO_LARGE`). See [Pages limits](https://docs.picgo.app/cloud/pages#limits).
- **Source type.** A page keeps its source type. Saving an HTML file into a Markdown page (or the other way round) fails with `PAGE_SOURCE_TYPE_MISMATCH`; use `--new-page`.

#### Cloud Page API

`picgo.cloud.page` exposes the same workflow without printing or prompting, for apps that show their own confirmation UI:

```js
import { PicGo, PageError, PageErrorCode, PageFileStatus, IBuildInEvent } from 'picgo'

const picgo = new PicGo()
picgo.on(IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS, (progress) => {
  console.log(progress.index, progress.total, progress.stage, progress.file.displayPath)
})

const scan = await picgo.cloud.page.scan('/notes/post.md', { cover: '/notes/cover.png' })
const ready = scan.files.filter(file => file.status === PageFileStatus.Ready)
// ...let the user confirm `ready`, then:
try {
  const result = await picgo.cloud.page.save('/notes/post.md', {
    approvedFiles: ready.map(file => file.path),
    cover: '/notes/cover.png'
  })
  console.log(result.page.previewUrl, result.uploaded, result.failed, result.localCopyPath)
  await picgo.cloud.page.publish('/notes/post.md', { expectedDraftVersion: result.page.draftVersion })
} catch (error) {
  if (error instanceof PageError && error.code === PageErrorCode.DraftConflict) {
    // the draft was edited elsewhere
  }
}
```

`approvedFiles` may also be a callback that receives the scan made by `save` and returns the approved paths, or `false` to cancel. Apps embedding PicGo can pass their own upload API as `guiApi` (`{ upload(inputs: string[]): Promise<IImgInfo[]> }`, the same `guiApi` that GUI plugins such as picgo-plugin-pic-migrater receive). Each approved file is then uploaded with `guiApi.upload([path])` and behaves like a normal upload in that app: rename, album, clipboard and notifications. Without it, `ctx.upload([path])` is used. The GUI uploads with its current uploader, so `uploader`/`configName`/`configId` are ignored with `guiApi`. Files are uploaded one per call, so progress stays per file and each result maps back to its input. A result without `imgUrl` counts as a failure for that file. The upload cache works the same with or without `guiApi`. Other methods: `getAccess`, `getStatus`, `forgetPending`, `bind`, `withdraw`, `list` and `get`.

To act on a page listed from the cloud without a local file, use its ID:

```js
const { items } = await picgo.cloud.page.list()
const page = items[0]
await picgo.cloud.page.publishPage(page.id, { expectedDraftVersion: page.draftVersion, expectedPublicationVersion: page.publicationVersion })
await picgo.cloud.page.withdrawPage(page.id)
```

They return the same result as `publish`/`withdraw` with `markdownPath: null`, and fail with `PAGE_DRAFT_CONFLICT` / `PAGE_PUBLICATION_CONFLICT` when the given versions are stale. Each call uses a new idempotency key. A request that gets no definite answer (network error, 429, 5xx) is retried with the same key. If it still fails, the operation is remembered in memory only, and the next call for the same page and action in the same process resends its key.

##### Support another Markdown syntax

References are found by scanners registered in `ctx.cloud.page.referenceScanners`. The built-in `markdown` and `html` scanners are always registered first and cannot be removed. A scanner applies to the source types in its `sourceTypes` (`PageSourceType.Markdown` when omitted). A plugin can add a scanner for another syntax (for example Obsidian embeds) from its `register` function. Registering needs no login or network, and the scanner is removed when the plugin is unregistered. The registry also has `unregister(id)`, `get(id)`, `getList()` and `getIdList()`.

```js
module.exports = (ctx) => ({
  register () {
    ctx.cloud.page.referenceScanners.register('obsidian-embed', {
      // Match on `maskedSource`: code, front matter and comments are already blanked out, offsets are unchanged.
      scan ({ source, maskedSource }) {
        return [...maskedSource.matchAll(/!\[\[([^\]|\n]+)(?:\|(\d+))?\]\]/g)].map((match) => ({
          start: match.index,
          end: match.index + match[0].length,
          raw: source.slice(match.index, match.index + match[0].length),
          path: match[1],
          syntax: 'obsidian-embed',
          data: { width: match[2] }
        }))
      },
      // Pages does not render wiki embeds, so replace the whole embed with standard syntax.
      rewrite (reference, url) {
        return reference.data.width ? `<img src="${url}" width="${reference.data.width}">` : `![](${url})`
      }
    })
  }
})
```

A reference gives the exact `[start, end)` range it replaces, the `raw` text, the `path` to resolve and a `syntax` ID. It can also give `kinds` to accept only some file kinds. `rewrite` returns the text that replaces the range once the file is uploaded; without it the range is replaced by the URL.

Scanners run in registration order. References overlapping code, front matter or comments are dropped. When references overlap, the earlier-registered scanner wins. A scanner that throws, returns an invalid range or has a failing `rewrite` is reported in `warnings` and the save continues without it. Each reference in a scan reports its `scanner` and `syntax`.

##### Use the scanner without PicGo: `picgo/page-scanner`

`picgo/page-scanner` contains only the pure parts: the built-in Markdown and HTML scanners, skipped ranges and masked text, the merge rules, the byte-preserving rewrite, and `inlineHtml(html, { htmlPath, readFile, exists?, mediaUrl? })`, which inlines an HTML page through the file reader you pass in. It has no Node.js, file system, network or PicGo context dependencies, so clients that cannot run PicGo (for example an Obsidian mobile plugin) can find references and rewrite them the same way.

```js
import { builtInScanner, createScanContext, rewriteMarkdown, rewriteReference, runReferenceScanners } from 'picgo/page-scanner'

const { references, warnings } = await runReferenceScanners(
  [{ id: 'markdown', scanner: builtInScanner } /*, your own scanners */],
  createScanContext(markdown)
)
// Upload the files at `references[i].reference.path` yourself, then:
const result = rewriteMarkdown(markdown, references.map(item => ({
  start: item.reference.start, end: item.reference.end, text: rewriteReference(item, urlFor(item.reference.path))
})))
```

## Development

Use Node.js >= 22.13 and pnpm 11.7.0 for repository development. The package manager is pinned in `package.json`; `pnpm-workspace.yaml` records the allowed esbuild installation script. This tooling requirement does not change PicGo's published runtime requirements.

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm test
pnpm build
```

## Documentation

For more details, you can checkout [documentation](https://docs.picgo.app/core/).
