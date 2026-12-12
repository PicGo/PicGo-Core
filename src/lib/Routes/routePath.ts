export enum BuiltinRoutePath {
  AUTH_CALLBACK = '/auth/callback',
  UPLOAD = '/upload',
  HEARTBEAT = '/heartbeat',
  PAGE_SCAN = '/page/scan',
  PAGE_SAVE = '/page/save',
  PAGE_PUBLISH = '/page/publish',
  PAGE_WITHDRAW = '/page/withdraw',
  PAGE_LIST = '/page/list',
  PAGE_STATUS = '/page/status'
}

/** Prefix of the PicGo Cloud Page routes. Requests under it are refused when they carry an `Origin` header. */
export const PAGE_ROUTE_PREFIX = '/page'

/** Builtin routes that answer without the server secret. Every other route, builtin or plugin, needs it when one is set. */
const PUBLIC_BUILTIN_ROUTE_PATHS: readonly string[] = [BuiltinRoutePath.AUTH_CALLBACK, BuiltinRoutePath.HEARTBEAT]

// 这是一个 Type Guard
export function isBuiltinRoutePath(path: string): path is BuiltinRoutePath {
  return (Object.values(BuiltinRoutePath) as string[]).includes(path)
}

export function isPublicBuiltinRoutePath(path: string): boolean {
  return PUBLIC_BUILTIN_ROUTE_PATHS.includes(path)
}

export function isPageRoutePath(path: string): boolean {
  return path === PAGE_ROUTE_PREFIX || path.startsWith(`${PAGE_ROUTE_PREFIX}/`)
}
