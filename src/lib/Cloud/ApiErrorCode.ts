export enum ApiErrorCode {
  AccountFrozen = 'ACCOUNT_FROZEN',
  ConfigConflict = 'CONFIG_CONFLICT',
  ConfigNotFound = 'CONFIG_NOT_FOUND',
  DuplicateId = 'DUPLICATE_ID',
  Forbidden = 'FORBIDDEN',
  GraceRestricted = 'GRACE_RESTRICTED',
  ImportDisabled = 'IMPORT_DISABLED',
  InvalidRequest = 'INVALID_REQUEST',
  MultipartUploadNotFound = 'MULTIPART_UPLOAD_NOT_FOUND',
  NotFound = 'NOT_FOUND',
  PageCountLimit = 'PAGE_COUNT_LIMIT',
  PageDraftConflict = 'PAGE_DRAFT_CONFLICT',
  PagePublicationConflict = 'PAGE_PUBLICATION_CONFLICT',
  PagePublishingUnavailable = 'PAGE_PUBLISHING_UNAVAILABLE',
  PlanIneligible = 'PLAN_INELIGIBLE',
  PlanRequired = 'PLAN_REQUIRED',
  QuotaExceeded = 'QUOTA_EXCEEDED'
}
