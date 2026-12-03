export const PAGE_MARKDOWN_POLICY_VERSION: number
export const MAX_PAGE_MARKDOWN_BYTES: number
export const MAX_PAGE_HTML_BYTES: number

interface PageMarkdownDocument {
  policyVersion: number
  nodes: unknown[]
}

export interface PageAssetReference {
  path: string
  kind: 'image' | 'audio' | 'video'
}

export function compilePageMarkdown (markdown: string): PageMarkdownDocument
export function getPageAssetReferences (document: PageMarkdownDocument): PageAssetReference[]
export function startsWithPageTitle (document: PageMarkdownDocument, title: string): boolean
export function escapePageHtml (value: string): string
export function renderPageMarkdown (
  document: PageMarkdownDocument,
  resolveMedia: (reference: PageAssetReference) => string | null,
  options?: { maxBytes?: number; unavailableText?: string }
): string
