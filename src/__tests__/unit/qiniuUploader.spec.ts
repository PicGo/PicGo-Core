import { describe, expect, it, vi } from 'vitest'
import type { IImgInfo, IPicGo, IQiniuConfig } from '../../types'
import registerQiniuUploader from '../../plugins/uploader/qiniu'

type IRegisteredUploader = {
  handle: (ctx: IPicGo) => Promise<IPicGo>
}

const baseConfig: IQiniuConfig = {
  accessKey: 'ak',
  secretKey: 'sk',
  bucket: 'bucket',
  url: 'https://cdn.example.com',
  area: 'z0',
  options: '',
  path: 'img/'
}

// Replies like Qiniu's putb64 API: the key it stored, decoded from the request url.
const replyWithKey = async (options: { url: string }): Promise<string> => {
  const encodedKey = options.url.split('/key/')[1]
  const key = Buffer.from(encodedKey.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')
  return JSON.stringify({ hash: 'hash', key })
}

const upload = async (config: Partial<IQiniuConfig>, fileName: string): Promise<string | undefined> => {
  const output: IImgInfo[] = [{ fileName, buffer: Buffer.from('image') }]
  let uploader: IRegisteredUploader | undefined
  const ctx = {
    output,
    request: vi.fn(replyWithKey),
    emit: vi.fn(),
    log: { error: vi.fn() },
    i18n: { translate: vi.fn((key: string) => key) },
    getConfig: vi.fn((name: string) => name === 'picBed.qiniu' ? { ...baseConfig, ...config } : undefined),
    helper: {
      uploader: {
        register: (_id: string, plugin: IRegisteredUploader) => {
          uploader = plugin
        }
      }
    }
  } as unknown as IPicGo

  registerQiniuUploader(ctx)
  await uploader!.handle(ctx)
  return output[0].imgUrl
}

describe('qiniu uploader', () => {
  it('builds the image url from the uploaded key', async () => {
    await expect(upload({}, 'a.png')).resolves.toBe('https://cdn.example.com/img/a.png')
  })

  it('encodes each segment of the key in the image url', async () => {
    await expect(upload({}, 'shot #1 ?.png')).resolves.toBe('https://cdn.example.com/img/shot%20%231%20%3F.png')
    await expect(upload({ path: 'my pics/' }, '图片.png')).resolves.toBe('https://cdn.example.com/my%20pics/%E5%9B%BE%E7%89%87.png')
  })

  it('keeps the url options after the encoded key', async () => {
    await expect(upload({ options: '?imageslim' }, 'a b.png')).resolves.toBe('https://cdn.example.com/img/a%20b.png?imageslim')
  })
})
