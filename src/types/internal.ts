import type { Env, Handler } from 'hono'
import type { IImgInfo, IServerManager, UploadOptions } from '.'

export interface IServerUploadAdapter {
  uploadClipboard: (options?: UploadOptions) => Promise<IImgInfo[] | Error>
  uploadPaths: (paths: string[], options?: UploadOptions) => Promise<IImgInfo[] | Error>
  getTempDir?: () => string
  /**
   * Runs one user action; uploads finished inside it are reported together (one notification / clipboard write
   * instead of one per `uploadPaths` call). Optional. `POST /page/save` wraps the whole save (scan, every media upload
   * and the draft save) in it, because PageService uploads one file per `uploadPaths` call.
   */
  runBatch?: <T>(run: () => Promise<T>) => Promise<T>
}

export interface IInternalServerManager<E extends Env = any> extends IServerManager<E> {
  registerGet<P extends string>(path: P, handler: Handler<E, P>, isInternal?: boolean): void
  registerPost<P extends string>(path: P, handler: Handler<E, P>, isInternal?: boolean): void
  registerPut<P extends string>(path: P, handler: Handler<E, P>, isInternal?: boolean): void
  registerDelete<P extends string>(path: P, handler: Handler<E, P>, isInternal?: boolean): void
  setUploadAdapter(adapter?: IServerUploadAdapter): void
}
