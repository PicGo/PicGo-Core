export enum ApiErrorCode {
  AccountFrozen = 'ACCOUNT_FROZEN',
  ConfigConflict = 'CONFIG_CONFLICT',
  ConfigNotFound = 'CONFIG_NOT_FOUND',
  DuplicateId = 'DUPLICATE_ID',
  GraceRestricted = 'GRACE_RESTRICTED',
  InvalidRequest = 'INVALID_REQUEST',
  MultipartUploadNotFound = 'MULTIPART_UPLOAD_NOT_FOUND',
  ImportDisabled = 'IMPORT_DISABLED',
  PageCountLimit = 'PAGE_COUNT_LIMIT',
  PageAssetUnavailable = 'PAGE_ASSET_UNAVAILABLE',
  PageDraftConflict = 'PAGE_DRAFT_CONFLICT',
  PlanIneligible = 'PLAN_INELIGIBLE',
  PlanRequired = 'PLAN_REQUIRED',
  QuotaExceeded = 'QUOTA_EXCEEDED'
}
