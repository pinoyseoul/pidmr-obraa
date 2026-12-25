export type ObraaScheme =
  | 'ark'
  | 'doi'
  | 'handle'
  | 'eidr'
  | 'isan'
  | 'isrc'
  | 'ismn'
  | 'isbn'
  | 'issn'
  | 'swhid'
  | 'urn'
  | 'arxiv'

export type ObraaAccessRights = 'open' | 'restricted' | 'embargoed' | 'metadata_only'

export type ObraaAiDisclosure = 'none' | 'editorial_assist' | 'computational_tool' | 'synthetic'

export interface NormalizedFdoRecordLike {
  pid: string
  provider: string
  mode_resolved: 'metadata' | 'landingpage'
  landing_page_url: string | null
  metadata_url: string | null
  resource_url: string | null
  title: string | null
  resource_type: string | null
  publication_date: string | null
  creators: Array<{ name: string, identifier?: string | null, affiliation?: string | null }>
  publisher: string | null
  license: string | null
  access_rights: 'open' | 'restricted' | 'embargoed' | 'metadata_only' | 'unknown'
  embargo_until: string | null
  checksum: { algorithm: string, value: string } | null
  source_format: string
}

export interface PidmrResolverLike {
  resolveFdo(pid: string): Promise<NormalizedFdoRecordLike>
}

export interface ObraaUpsertPayload {
  pid: string
  scheme: ObraaScheme
  url: string
  title?: string
  creators?: string[]
  release_date?: string
  resource_type?: string
  publisher?: string
  license?: string
  access_rights?: ObraaAccessRights
  embargo_until?: string
  sha256?: string
  tdm_reservation?: boolean
  ai_disclosure?: ObraaAiDisclosure
  source_platform: 'pidmr'
  dryRun?: boolean
}

export interface ObraaWhoamiResponse {
  ok: boolean
  role: string
  partnerId: string | null
  name: string | null
  institutionId?: string | null
  institutionRor?: string | null
  defaultNaan: string | null
  allowedShoulders: string[]
  allowedSchemes: string[]
  rateLimitPerMin: number
  dryRunSupported: boolean
  endpoints?: Record<string, string>
}

export interface ImportPidOptions {
  dryRun?: boolean
  tdmReservation?: boolean
  aiDisclosure?: ObraaAiDisclosure
  defaultUrl?: string
  defaultTitle?: string
  defaultCreators?: string[]
  defaultResourceType?: string
  defaultPublisher?: string
}

export interface ImportPidResult {
  pid: string
  ok: boolean
  action: 'created' | 'updated' | 'unchanged' | 'dry_run' | 'skipped' | 'error'
  status?: number
  retries?: number
  healedImmutableSha256?: boolean
  payload?: ObraaUpsertPayload
  response?: unknown
  error?: string
}

export interface ImportBatchSummary {
  total: number
  created: number
  updated: number
  unchanged: number
  dry_run: number
  skipped: number
  failed: number
}

export interface TombstoneResult {
  pid: string
  ok: boolean
  status?: number
  tombstoneReason?: string
  tombstonedAt?: number
  response?: unknown
  error?: string
}

export interface ProviderVerificationResult {
  ark: string
  ok: boolean
  landingpage: { url: string, status: number, ok: boolean }
  metadata: {
    url: string
    status: number
    corsAllowed: boolean
    missingRequiredFields: string[]
    resourceUrl: string | null
    ok: boolean
  }
}

export interface ObraaPidmrAdapterOptions {
  obraaToken?: string
  obraaBaseUrl?: string
  obraaPortalUrl?: string
  pidmrBaseUrl?: string
  pidmrFallbackBaseUrls?: string[]
  pidmrClient?: PidmrResolverLike
  timeoutMs?: number
  maxRetries?: number
  retryDelaysMs?: number[]
  fetch?: typeof globalThis.fetch
  userAgent?: string
}
