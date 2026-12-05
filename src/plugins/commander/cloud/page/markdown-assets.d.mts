export const MAX_PAGE_MARKDOWN_BYTES: number

export function readPageSourceAssets (markdown: string): {
  body: string
  references: Array<{ path: string; kind: 'image' | 'audio' | 'video' }>
}
