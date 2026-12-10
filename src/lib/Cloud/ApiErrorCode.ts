export enum ApiErrorCode {
  AccountFrozen = 'ACCOUNT_FROZEN',
  ConfigConflict = 'CONFIG_CONFLICT',
  ConfigNotFound = 'CONFIG_NOT_FOUND',
  DuplicateId = 'DUPLICATE_ID',
  GraceRestricted = 'GRACE_RESTRICTED',
  ImportDisabled = 'IMPORT_DISABLED',
  InvalidRequest = 'INVALID_REQUEST',
  MultipartUploadNotFound = 'MULTIPART_UPLOAD_NOT_FOUND',
  NotFound = 'NOT_FOUND',
  PageCountLimit = 'PAGE_COUNT_LIMIT',
  PageAssetUnavailable = 'PAGE_ASSET_UNAVAILABLE',
  PageDraftConflict = 'PAGE_DRAFT_CONFLICT',
  PlanIneligible = 'PLAN_INELIGIBLE',
  PlanRequired = 'PLAN_REQUIRED',
  QuotaExceeded = 'QUOTA_EXCEEDED'
}
