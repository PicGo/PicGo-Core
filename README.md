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

### Publish a PicGo Cloud Page

Keep the Markdown and its images, video or audio in the same project directory. Sign in and save the page as a private draft.

```sh
picgo cloud login
picgo cloud page save ./update.md --cover ./cover.png
```

Open the returned `previewUrl` in the browser with the same PicGo Cloud account to see the saved draft. Use `draftUrl` to edit it. When you are ready to publish, check which files will become public.

```sh
picgo cloud page preflight ./update.md
picgo cloud page publish ./update.md --confirm <confirmation-or-draftVersion>
```

After reviewing the disclosure list, pass the `confirmation` returned by `preflight` to `publish --confirm`. If `confirmation` is `null`, pass the returned `draftVersion`. Run `status` with the same file to see the saved `draftTitle`, draft version and Page link. Publishing uses that saved draft even if the local Markdown has newer edits. To publish local changes, run `save` and `preflight` again. The Page keeps its link. Use `withdraw ./update.md --confirm <publicationVersion>` with the version shown by `status` to take it offline. After moving a file, run `picgo cloud page bind ./update.md --page <pageId>` to reconnect it without changing the draft. If Hub reports unavailable attachments, review the listed paths and run `save` again to refresh those local file bindings. After an interrupted request, `status` shows the pending operation key. To stop retrying it, run `status ./update.md --forget-pending <key>`. This clears the local retry and leaves any completed server action in place.

PicGo stores the project binding under its local configuration directory and scopes it to the Cloud account. A subsequent save checks the version last saved by this project. Use `--replace-cloud-draft` after reviewing separate Portal edits, or `--new-page` to start a separate Page.

Use `--title` to set the page name shown in My pages, browser tabs and link previews. Add a heading to the Markdown if you want a title inside the page body.

PicGo Cloud inspects the Markdown and returns the files needed by the draft. The CLI resolves those paths inside the project and uploads them privately. If a save reports missing local media, fix the references or add the files, then run the same save command again.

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
