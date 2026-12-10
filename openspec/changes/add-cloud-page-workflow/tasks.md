## 1. Library

- [x] 1.1 Public types, enums and `PageError` codes
- [x] 1.2 Markdown scanner and byte-preserving rewrite
- [x] 1.3 Local path resolution and media classification
- [x] 1.4 Upload cache keyed by content hash and uploader identity
- [x] 1.5 `PageService` (`ctx.cloud.page`): access check, scan, save, status, bind, publish, withdraw, list, get
- [x] 1.6 `<name>.picgo.md` with `settings.picgoCloud.pageLocalCopy`

## 2. CLI

- [x] 2.1 `picgo cloud page scan|save|status|publish|withdraw|bind|list` as thin wrappers
- [x] 2.2 Confirmation prompts on stderr, `--yes`, non-TTY failure
- [x] 2.3 i18n for messages in every locale

## 3. Verification

- [x] 3.1 Scanner, rewrite and path resolution tests
- [x] 3.2 Service tests against a fake Hub: partial failure, cache, conflicts, publication retry
- [x] 3.3 CLI wrapper tests
- [x] 3.4 Lint, typecheck, dependency cycle check, build
