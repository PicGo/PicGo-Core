## ADDED Requirements

### Requirement: Local media references are found without a Markdown parser

PicGo SHALL find local files referenced by Markdown images (inline and reference style), standalone audio/video links and the `src` of HTML `img`, `video`, `audio` and `source` tags. It SHALL ignore references inside front matter, code blocks, inline code and HTML comments, and SHALL treat URLs with a scheme other than `file:`, protocol-relative URLs and anchors as remote. Relative paths SHALL resolve against the Markdown directory. Only image, video and audio files SHALL be eligible for upload.

#### Scenario: Scan a note with mixed references

- **WHEN** a caller scans a Markdown file referencing `./a.png`, `<img src="b.png">`, a remote image and an image inside a code block
- **THEN** the result lists `a.png` and `b.png` with their kind, size and references, and nothing else

#### Scenario: Report files that cannot be uploaded

- **WHEN** a referenced file does not exist or is not an image, video or audio file
- **THEN** the scan reports it as missing or unsupported and a save keeps its reference unchanged

### Requirement: The user approves uploads

A save SHALL upload only files the caller approved, either as a list of paths or through a callback given the fresh scan. The library SHALL NOT prompt. The CLI SHALL list the files and ask for confirmation unless `--yes` is given, and SHALL fail without uploading when confirmation is needed but no terminal is available.

#### Scenario: Decline the upload in the CLI

- **WHEN** the user answers no to the upload prompt
- **THEN** nothing is uploaded, no page is created and the command fails with `PAGE_CANCELLED`

#### Scenario: Run without a terminal

- **WHEN** `picgo cloud page save` runs without a TTY and without `--yes` and files need uploading
- **THEN** it fails with `PAGE_CONFIRMATION_REQUIRED` before uploading

### Requirement: Media is uploaded with the user's uploader and references are rewritten in place

Approved files SHALL be uploaded through the normal upload pipeline with the current or selected uploader. Successful references SHALL be replaced with the returned URL, changing no other byte. Failed uploads SHALL NOT prevent the save; their references SHALL keep the local path and the result SHALL list each failure with its reason.

#### Scenario: One upload fails

- **WHEN** two of three approved files upload and one fails
- **THEN** the draft is saved with two URLs and one local path, and the result lists the failed file and reason

### Requirement: Unchanged files are not uploaded again

PicGo SHALL remember the URL of each uploaded file by content hash and uploader identity and SHALL reuse it on later saves. A different uploader or uploader configuration SHALL upload again, and a force option SHALL bypass the cache.

#### Scenario: Save twice

- **WHEN** a page is saved twice without changing its files or uploader
- **THEN** the second save uploads nothing and reports the files as cached

### Requirement: A rewritten local copy is kept next to the original

A save SHALL write the rewritten Markdown to `<name>.picgo.md` next to the original unless `settings.picgoCloud.pageLocalCopy` is `false` or the caller disables it, and SHALL never modify the original file.

#### Scenario: Default save

- **WHEN** `post.md` is saved with default settings
- **THEN** `post.picgo.md` contains the rewritten Markdown and `post.md` is unchanged

### Requirement: Publishing checks versions

Publishing SHALL use the draft version saved from this file and the current publication version, SHALL refuse when the cloud draft changed elsewhere or the local Markdown changed since the last save (unless explicitly overridden), and SHALL retry an interrupted publish or withdraw with the same idempotency key. The CLI SHALL confirm before publishing or withdrawing unless `--yes` is given.

#### Scenario: Draft edited in the Portal

- **WHEN** the draft was edited in the Portal after the last save from this file
- **THEN** publish fails with `PAGE_DRAFT_CONFLICT` and nothing is published

### Requirement: The workflow is a library API

`ctx.cloud.page` SHALL expose scan, save, status, bind, publish, withdraw, list and get with typed results (including preview, draft and public URLs and versions), SHALL emit per-file upload progress events, and SHALL report failures as `PageError` with stable codes, including `PAGE_AUTHORING_DISABLED` for accounts without page access.

#### Scenario: Account without page access

- **WHEN** Hub reports `pageAuthoringEnabled: false` or answers `403 FORBIDDEN`
- **THEN** the call fails with `PAGE_AUTHORING_DISABLED` before any upload
