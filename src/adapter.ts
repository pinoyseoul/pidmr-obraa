import { canonicalizeForObraa, isPublicHttpUrl, mapFdoToObraaPayload } from './mapper.ts'
import type {
  ImportBatchSummary,
  ImportPidOptions,
  ImportPidResult,
  NormalizedFdoRecordLike,
  ObraaPidmrAdapterOptions,
  ObraaUpsertPayload,
  ObraaWhoamiResponse,
  PidmrResolverLike,
  ProviderVerificationResult,
  TombstoneResult,
} from './types.ts'

const DEFAULT_OBRAA_BASE = 'https://dx.obraa.org'
const DEFAULT_OBRAA_PORTAL = 'https://obraa.org'
const DEFAULT_PIDMR_BASE = 'https://api.pidmr.argo.grnet.gr'
const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_MAX_RETRIES = 2
const DEFAULT_RETRY_DELAYS_MS = [600, 1500]
const BARE_HANDLE_PROXY_REGEX = /^https?:\/\/hdl\.handle\.net\/?$/i

const REQUIRED_MANIFEST_FIELDS = [
  'pid',
  'scheme',
  'version',
  'concept_pid',
  'status',
  'resource_type',
  'access_rights',
  'title',
  'release_date',
  'creators',
  'rights',
  'ai_disclosure',
  'title_chain',
  'integrity',
]

/**
 * Masks an OBRAA partner token for safe logging (e.g. ob_partner_***abcd).
 */
export function maskToken(token: string | null | undefined): string {
  const clean = String(token || '').trim()
  if (!clean)
    return '(none)'
  if (clean.length <= 8)
    return '***'
  const prefix = clean.startsWith('ob_partner_') ? 'ob_partner_' : clean.slice(0, 4)
  return `${prefix}***${clean.slice(-4)}`
}

/**
 * Computes aggregate counts for a batch import run.
 */
export function summarizeImportBatch(results: ImportPidResult[]): ImportBatchSummary {
  const summary: ImportBatchSummary = {
    total: results.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    dry_run: 0,
    skipped: 0,
    failed: 0,
  }
  for (const r of results) {
    if (!r.ok || r.action === 'error')
      summary.failed += 1
    else if (r.action === 'created')
      summary.created += 1
    else if (r.action === 'updated')
      summary.updated += 1
    else if (r.action === 'unchanged')
      summary.unchanged += 1
    else if (r.action === 'dry_run')
      summary.dry_run += 1
    else if (r.action === 'skipped')
      summary.skipped += 1
  }
  return summary
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0)
    return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, ms))
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal)
    return null
  const secs = Number(headerVal.trim())
  if (Number.isFinite(secs) && secs >= 0)
    return Math.min(secs * 1000, 15000)
  const dateMs = Date.parse(headerVal)
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now()
    return delta > 0 ? Math.min(delta, 15000) : 0
  }
  return null
}

function extractXmlTag(xml: string, tag: string): string | null {
  const re = new RegExp(`<(?:[a-z0-9_-]+:)?${tag}[^>]*>([\\s\\S]*?)</(?:[a-z0-9_-]+:)?${tag}>`, 'i')
  const match = xml.match(re)
  return match ? match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() || null : null
}

function extractAllXmlTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[a-z0-9_-]+:)?${tag}[^>]*>([\\s\\S]*?)</(?:[a-z0-9_-]+:)?${tag}>`, 'gi')
  const values: string[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(xml)) !== null) {
    const cleaned = match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    if (cleaned)
      values.push(cleaned)
  }
  return values
}

function parseErcRecord(text: string): { who: string | null, what: string | null, when: string | null, where: string | null } {
  const out = { who: null as string | null, what: null as string | null, when: null as string | null, where: null as string | null }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    const match = line.match(/^(who|what|when|where)\s*:\s*(.+)$/i)
    if (!match)
      continue
    const key = match[1].toLowerCase() as keyof typeof out
    const val = match[2].trim()
    if (val && !out[key])
      out[key] = val
  }
  return out
}

function buildStandalonePidmrResolver(
  baseUrls: string[],
  timeoutMs: number,
  fetchImpl: typeof globalThis.fetch,
  userAgent: string,
): PidmrResolverLike {
  async function resolveUrl(pid: string, mode: 'landingpage' | 'metadata'): Promise<string | null> {
    for (const base of baseUrls) {
      const url = `${base}/v1/metaresolvers/resolve?pid=${encodeURIComponent(pid.trim())}&pidMode=${mode}&redirect=false`
      try {
        const res = await fetchImpl(url, {
          headers: { Accept: 'application/json', 'User-Agent': userAgent },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok)
          continue
        const data = await res.json() as { url?: string }
        if (data?.url && !BARE_HANDLE_PROXY_REGEX.test(data.url.trim()))
          return data.url.trim()
      }
      catch {
        // Try next base URL
      }
    }
    return null
  }

  return {
    async resolveFdo(rawPid: string): Promise<NormalizedFdoRecordLike> {
      const { pid, scheme } = canonicalizeForObraa(rawPid)
      const [landingPageUrl, metadataUrl] = await Promise.all([
        resolveUrl(rawPid, 'landingpage'),
        resolveUrl(rawPid, 'metadata'),
      ])

      const fallbackLanding = landingPageUrl || (
        scheme === 'doi' || scheme === 'eidr'
          ? `https://doi.org/${pid}`
          : scheme === 'ark'
            ? `https://n2t.net/${pid}`
            : scheme === 'swhid'
              ? `https://archive.softwareheritage.org/${pid}`
              : scheme === 'isan'
                ? `https://web.isan.org/public/en/isan/${encodeURIComponent(pid.replace(/^isan:/i, ''))}`
                : scheme === 'arxiv'
                  ? `https://arxiv.org/abs/${encodeURIComponent(pid.replace(/^arxiv:/i, ''))}`
                  : null
      )

      const stub: NormalizedFdoRecordLike = {
        pid,
        provider: scheme,
        mode_resolved: 'landingpage',
        landing_page_url: fallbackLanding,
        metadata_url: metadataUrl,
        resource_url: null,
        title: null,
        resource_type: null,
        publication_date: null,
        creators: [],
        publisher: null,
        license: null,
        access_rights: 'unknown',
        embargo_until: null,
        checksum: null,
        source_format: 'landingpage_only',
      }

      if (!metadataUrl)
        return stub

      try {
        const metaRes = await fetchImpl(metadataUrl, {
          headers: {
            Accept: 'application/json, application/ld+json;q=0.9, application/xml;q=0.8, text/plain;q=0.7',
            'User-Agent': userAgent,
          },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!metaRes.ok)
          return stub

        const contentType = (metaRes.headers.get('content-type') || '').toLowerCase()
        const rawText = await metaRes.text()

        // 1. XML (arXiv OAI-DC / Dublin Core)
        if (contentType.includes('xml') || rawText.trimStart().startsWith('<')) {
          const title = extractXmlTag(rawText, 'title')
          const creators = extractAllXmlTags(rawText, 'creator').map(name => ({ name }))
          const date = extractXmlTag(rawText, 'date')
          const type = extractXmlTag(rawText, 'type')
          const publisher = extractXmlTag(rawText, 'publisher')
          const rights = extractXmlTag(rawText, 'rights')
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'oai_dc_xml',
            title,
            resource_type: type || (scheme === 'arxiv' ? 'Preprint' : null),
            publication_date: date,
            creators,
            publisher,
            license: rights,
          }
        }

        // 2. Plain text ARK ERC (erc: who / what / when / where)
        if (!contentType.includes('json') && /(?:^|\n)\s*(?:erc:|who:|what:)/i.test(rawText)) {
          const erc = parseErcRecord(rawText)
          const ercWhere = erc.where && isPublicHttpUrl(erc.where) ? erc.where : null
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'erc_text',
            title: erc.what,
            publication_date: erc.when,
            creators: erc.who ? [{ name: erc.who }] : [],
            landing_page_url: stub.landing_page_url || ercWhere,
          }
        }

        let json: Record<string, any>
        try {
          json = JSON.parse(rawText) as Record<string, any>
        }
        catch {
          return stub
        }

        // 3. DataCite JSON
        if (json.data?.attributes) {
          const a = json.data.attributes
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'datacite_json',
            title: a.titles?.[0]?.title || null,
            resource_type: a.types?.resourceTypeGeneral || null,
            publication_date: a.publicationYear ? String(a.publicationYear) : null,
            publisher: typeof a.publisher === 'string' ? a.publisher : (a.publisher?.name || null),
            creators: Array.isArray(a.creators) ? a.creators.map((c: any) => ({ name: c.name || '' })).filter((c: any) => c.name) : [],
            license: a.rightsList?.[0]?.rightsIdentifier || null,
            landing_page_url: stub.landing_page_url || a.url || null,
          }
        }

        // 4. Zenodo JSON
        if (json.metadata && (json.files || json.links || json.doi)) {
          const m = json.metadata
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'zenodo_json',
            title: m.title || null,
            resource_type: m.resource_type?.type || null,
            publication_date: m.publication_date || null,
            publisher: m.imprint?.publisher || 'Zenodo',
            creators: Array.isArray(m.creators) ? m.creators.map((c: any) => ({ name: c.name || '' })).filter((c: any) => c.name) : [],
            license: m.license?.id || null,
            access_rights: m.access_right === 'open' ? 'open' : (m.access_right === 'embargoed' ? 'embargoed' : 'restricted'),
            embargo_until: m.embargo_date || null,
            landing_page_url: stub.landing_page_url || json.links?.self_html || null,
          }
        }

        // 5. Crossref JSON
        if (json.message && (json.message.DOI || json.message.title)) {
          const msg = json.message
          const dp = msg.issued?.['date-parts']?.[0]
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'crossref_json',
            title: Array.isArray(msg.title) ? (msg.title[0] || null) : (msg.title || null),
            resource_type: msg.type || null,
            publication_date: Array.isArray(dp) ? dp.map((n: number, i: number) => i === 0 ? String(n) : String(n).padStart(2, '0')).join('-') : null,
            publisher: msg.publisher || null,
            creators: Array.isArray(msg.author) ? msg.author.map((a: any) => ({ name: [a.given, a.family].filter(Boolean).join(' ').trim() })).filter((c: any) => c.name) : [],
            landing_page_url: stub.landing_page_url || msg.URL || null,
          }
        }

        // 6. Software Heritage API JSON (SWHID)
        if ((json.object_type && json.object_id) || json.swhid) {
          const sha256 = typeof json.checksums?.sha256 === 'string' ? json.checksums.sha256 : null
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'swh_json',
            title: json.name || (json.object_type && json.object_id ? `${json.object_type}:${json.object_id}` : pid),
            resource_type: 'Software',
            publication_date: typeof json.date === 'string' ? json.date.slice(0, 10) : null,
            creators: json.author?.name ? [{ name: json.author.name }] : [],
            publisher: 'Software Heritage',
            access_rights: 'open',
            checksum: sha256 ? { algorithm: 'sha256', value: sha256 } : null,
            landing_page_url: stub.landing_page_url || json.browse_url || `https://archive.softwareheritage.org/${pid}`,
          }
        }

        // 7. Google Books Volumes JSON (ISBN)
        if (Array.isArray(json.items) && json.items[0]?.volumeInfo) {
          const v = json.items[0].volumeInfo
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'google_books_json',
            title: v.title || null,
            resource_type: 'Book',
            publication_date: v.publishedDate || null,
            creators: Array.isArray(v.authors) ? v.authors.map((name: string) => ({ name })) : [],
            publisher: v.publisher || null,
            landing_page_url: stub.landing_page_url || v.canonicalVolumeLink || v.infoLink || null,
          }
        }

        // 8. Handle System REST JSON (handle + values[])
        if (typeof json.handle === 'string' && Array.isArray(json.values)) {
          const urlEntry = json.values.find((v: any) => String(v.type || '').toUpperCase() === 'URL')
          const urlVal = typeof urlEntry?.data?.value === 'string' ? urlEntry.data.value : null
          return {
            ...stub,
            mode_resolved: 'metadata',
            source_format: 'handle_json',
            landing_page_url: stub.landing_page_url || (urlVal && isPublicHttpUrl(urlVal) ? urlVal : null),
          }
        }

        return {
          ...stub,
          mode_resolved: 'metadata',
          source_format: 'generic_json',
          title: json.title || json.name || null,
          resource_type: json.resource_type || json['@type'] || null,
          publisher: typeof json.publisher === 'string' ? json.publisher : (json.publisher?.name || null),
        }
      }
      catch {
        return stub
      }
    },
  }
}

export class ObraaPidmrAdapter {
  readonly obraaBaseUrl: string
  readonly obraaPortalUrl: string
  readonly timeoutMs: number
  readonly maxRetries: number
  readonly retryDelaysMs: number[]
  readonly userAgent: string
  private readonly obraaToken: string
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly pidmr: PidmrResolverLike

  constructor(options: ObraaPidmrAdapterOptions = {}) {
    this.obraaToken = (options.obraaToken || '').trim()
    this.obraaBaseUrl = (options.obraaBaseUrl || DEFAULT_OBRAA_BASE).replace(/\/+$/, '')
    this.obraaPortalUrl = (options.obraaPortalUrl || DEFAULT_OBRAA_PORTAL).replace(/\/+$/, '')
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    this.userAgent = options.userAgent || 'pidmr-obraa/0.1.0'
    this.fetchImpl = options.fetch || globalThis.fetch

    if (options.pidmrClient) {
      this.pidmr = options.pidmrClient
    }
    else {
      const primary = (options.pidmrBaseUrl || DEFAULT_PIDMR_BASE).replace(/\/+$/, '')
      const fallbacks = (options.pidmrFallbackBaseUrls || []).map(u => u.replace(/\/+$/, '')).filter(Boolean)
      this.pidmr = buildStandalonePidmrResolver(
        Array.from(new Set([primary, ...fallbacks])),
        this.timeoutMs,
        this.fetchImpl,
        this.userAgent,
      )
    }
  }

  private requireToken(): string {
    if (!this.obraaToken) {
      throw new Error('OBRAA partner API token is required (set obraaToken or OBRAA_API_TOKEN).')
    }
    return this.obraaToken
  }

  private sanitizeMessage(msg: string): string {
    if (!this.obraaToken)
      return msg
    return msg.split(this.obraaToken).join(maskToken(this.obraaToken))
  }

  /**
   * Executes a fetch against dx.obraa.org with bounded retries on HTTP 429,
   * HTTP 5xx, and transient network errors (honoring Retry-After headers).
   */
  private async fetchWithRetry(
    url: string,
    init: RequestInit,
  ): Promise<{ response: Response, retries: number }> {
    let attempt = 0
    while (true) {
      try {
        const response = await this.fetchImpl(url, {
          ...init,
          signal: AbortSignal.timeout(this.timeoutMs),
        })
        const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599)
        if (!retryable || attempt >= this.maxRetries) {
          return { response, retries: attempt }
        }
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
        const delayMs = retryAfterMs ?? (this.retryDelaysMs[attempt] ?? this.retryDelaysMs[this.retryDelaysMs.length - 1] ?? 1000)
        attempt += 1
        await sleep(delayMs)
      }
      catch (err) {
        if (attempt >= this.maxRetries)
          throw err
        const delayMs = this.retryDelaysMs[attempt] ?? this.retryDelaysMs[this.retryDelaysMs.length - 1] ?? 1000
        attempt += 1
        await sleep(delayMs)
      }
    }
  }

  async whoami(): Promise<ObraaWhoamiResponse> {
    const token = this.requireToken()
    const { response } = await this.fetchWithRetry(`${this.obraaBaseUrl}/api/partner/whoami`, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': this.userAgent,
      },
    })
    if (!response.ok) {
      throw new Error(`OBRAA whoami failed with HTTP ${response.status} (token ${maskToken(token)})`)
    }
    return await response.json() as ObraaWhoamiResponse
  }

  async importPid(rawPid: string, options: ImportPidOptions = {}): Promise<ImportPidResult> {
    const cleanPid = String(rawPid || '').trim()
    try {
      const token = this.requireToken()
      const fdo = await this.pidmr.resolveFdo(cleanPid)

      let payload: ObraaUpsertPayload
      try {
        payload = mapFdoToObraaPayload(fdo, options)
      }
      catch (mapErr) {
        const msg = mapErr instanceof Error ? mapErr.message : String(mapErr)
        if (msg.startsWith('SKIP_PRIVATE_URL:')) {
          const { pid } = canonicalizeForObraa(fdo.pid)
          return {
            pid,
            ok: true,
            action: 'skipped',
            error: msg.replace(/^SKIP_PRIVATE_URL:\s*/, ''),
          }
        }
        throw mapErr
      }

      const endpoint = `${this.obraaBaseUrl}/api/link/upsert${options.dryRun ? '?dryRun=true' : ''}`
      const sendUpsert = async (bodyPayload: ObraaUpsertPayload) => {
        return await this.fetchWithRetry(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            'User-Agent': this.userAgent,
          },
          body: JSON.stringify(bodyPayload),
        })
      }

      let { response: res, retries } = await sendUpsert(payload)
      let body = await res.json().catch(() => ({})) as Record<string, any>
      let healedImmutableSha256 = false

      // Self-healing: if initial sha256 was already sealed on v1, retry v2+ metadata update without sha256
      const errorCode = String(body?.data?.code || body?.code || body?.statusMessage || body?.message || '')
      if (res.status === 409 && payload.sha256 && errorCode.includes('IMMUTABLE_INITIAL_FINGERPRINT')) {
        const retryPayload: ObraaUpsertPayload = { ...payload }
        delete retryPayload.sha256
        const secondAttempt = await sendUpsert(retryPayload)
        res = secondAttempt.response
        retries += secondAttempt.retries
        body = await res.json().catch(() => ({})) as Record<string, any>
        payload = retryPayload
        healedImmutableSha256 = res.ok
      }

      // Self-healing #2: duplicate fingerprint already sealed under existingSlug
      if (res.status === 409 && errorCode.includes('DUPLICATE_FINGERPRINT') && body?.data?.existingSlug) {
        return {
          pid: String(body.data.existingSlug),
          ok: true,
          action: 'unchanged',
          status: 409,
          retries,
          payload,
          response: body,
        }
      }

      if (!res.ok) {
        return {
          pid: payload.pid,
          ok: false,
          action: 'error',
          status: res.status,
          retries,
          payload,
          response: body,
          error: this.sanitizeMessage(body.statusMessage || body.message || `HTTP ${res.status}`),
        }
      }

      const serverStatus = body.status || body.action
      const action = options.dryRun
        ? 'dry_run'
        : (serverStatus === 'updated' ? 'updated' : (serverStatus === 'unchanged' ? 'unchanged' : 'created'))

      return {
        pid: payload.pid,
        ok: true,
        action,
        status: res.status,
        retries,
        ...(healedImmutableSha256 ? { healedImmutableSha256: true } : {}),
        payload,
        response: body,
      }
    }
    catch (err) {
      return {
        pid: cleanPid,
        ok: false,
        action: 'error',
        error: this.sanitizeMessage(err instanceof Error ? err.message : String(err)),
      }
    }
  }

  async importBatch(
    pids: string[],
    options: ImportPidOptions & { delayMs?: number } = {},
  ): Promise<ImportPidResult[]> {
    const delayMs = options.delayMs ?? 0
    const results: ImportPidResult[] = []
    for (let i = 0; i < pids.length; i++) {
      const pid = pids[i].trim()
      if (!pid || pid.startsWith('#'))
        continue
      results.push(await this.importPid(pid, options))
      if (delayMs > 0 && i < pids.length - 1) {
        await sleep(delayMs)
      }
    }
    return results
  }

  /**
   * Tombstones a withdrawn or retracted PID in OBRAA (replaces hard deletion).
   */
  async tombstone(rawPid: string, reason: string = 'Withdrawn by registrar or rights holder'): Promise<TombstoneResult> {
    const { pid } = canonicalizeForObraa(rawPid)
    try {
      const token = this.requireToken()
      const cleanReason = reason.trim().length >= 3 ? reason.trim().slice(0, 2048) : 'Withdrawn by registrar or rights holder'
      const { response: res } = await this.fetchWithRetry(`${this.obraaBaseUrl}/api/link/tombstone`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': this.userAgent,
        },
        body: JSON.stringify({ pid, reason: cleanReason }),
      })
      const body = await res.json().catch(() => ({})) as Record<string, any>
      if (!res.ok) {
        return {
          pid,
          ok: false,
          status: res.status,
          response: body,
          error: this.sanitizeMessage(body.statusMessage || body.message || `HTTP ${res.status}`),
        }
      }
      return {
        pid,
        ok: true,
        status: res.status,
        tombstoneReason: body.tombstoneReason || cleanReason,
        tombstonedAt: typeof body.tombstonedAt === 'number' ? body.tombstonedAt : undefined,
        response: body,
      }
    }
    catch (err) {
      return {
        pid,
        ok: false,
        error: this.sanitizeMessage(err instanceof Error ? err.message : String(err)),
      }
    }
  }

  /**
   * Verifies that an OBRAA ARK satisfies all EOSC PIDMR 3-mode provider checks:
   * landingpage (HTTP 200), metadata (HTTP 200 + CORS * + all required obraa-asset-v1.0.json fields),
   * and resource URL presence.
   */
  async verifyProvider(rawArk: string): Promise<ProviderVerificationResult> {
    const { pid } = canonicalizeForObraa(rawArk)
    const encoded = pid.split('/').map(seg => encodeURIComponent(seg)).join('/')
    const lpUrl = `${this.obraaPortalUrl}/dx/${encoded}`
    const metaUrl = `${this.obraaPortalUrl}/api/manifest/${encoded}.json`

    const [lpRes, metaRes] = await Promise.all([
      this.fetchImpl(lpUrl, { headers: { 'User-Agent': this.userAgent }, signal: AbortSignal.timeout(this.timeoutMs) }),
      this.fetchImpl(metaUrl, { headers: { Accept: 'application/json', 'User-Agent': this.userAgent }, signal: AbortSignal.timeout(this.timeoutMs) }),
    ])

    const corsAllowed = metaRes.headers.get('access-control-allow-origin') === '*'
    let missingRequiredFields: string[] = [...REQUIRED_MANIFEST_FIELDS]
    let resourceUrl: string | null = null

    if (metaRes.ok) {
      const manifest = await metaRes.json().catch(() => null) as Record<string, unknown> | null
      if (manifest && typeof manifest === 'object') {
        missingRequiredFields = REQUIRED_MANIFEST_FIELDS.filter(f => !(f in manifest))
        resourceUrl = typeof manifest.url === 'string' && /^https?:\/\//i.test(manifest.url) ? manifest.url : null
      }
    }

    const lpOk = lpRes.status === 200
    const metaOk = metaRes.status === 200 && corsAllowed && missingRequiredFields.length === 0

    return {
      ark: pid,
      ok: lpOk && metaOk,
      landingpage: { url: lpUrl, status: lpRes.status, ok: lpOk },
      metadata: {
        url: metaUrl,
        status: metaRes.status,
        corsAllowed,
        missingRequiredFields,
        resourceUrl,
        ok: metaOk,
      },
    }
  }
}
