import type {
  ImportPidOptions,
  NormalizedFdoRecordLike,
  ObraaAccessRights,
  ObraaAiDisclosure,
  ObraaScheme,
  ObraaUpsertPayload,
} from './types.ts'

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i
const VALID_AI_DISCLOSURES = new Set<ObraaAiDisclosure>([
  'none',
  'editorial_assist',
  'computational_tool',
  'synthetic',
])

/**
 * Guards against localhost, private LAN IPs, and non-public hosts that dx.obraa.org
 * rejects under SSRF protection.
 */
export function isPublicHttpUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl)
    return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  }
  catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return false

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host === '0.0.0.0' || host === '::1')
    return false
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost'))
    return false

  // IPv4 private / loopback / link-local / CGNAT ranges
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const a = Number(ipv4[1])
    const b = Number(ipv4[2])
    if (a === 10 || a === 127 || a === 0)
      return false
    if (a === 192 && b === 168)
      return false
    if (a === 169 && b === 254)
      return false
    if (a === 172 && b >= 16 && b <= 31)
      return false
    if (a === 100 && b >= 64 && b <= 127)
      return false
  }

  // IPv6 unique local (fc00::/7) and link-local (fe80::/10)
  if (/^(?:fc|fd|fe[89ab])/i.test(host))
    return false

  return true
}

/**
 * Canonicalizes a PID string to match dx.obraa.org's 12-scheme baseline.
 */
export function canonicalizeForObraa(rawPid: string): { pid: string, scheme: ObraaScheme } {
  let clean = String(rawPid || '').trim()
  clean = clean
    .replace(/^https?:\/\/(?:(?:dx\.)?doi\.org\/|(?:api\.)?datacite\.org\/dois\/|dx\.obraa\.org\/|(?:www\.)?obraa\.org\/dx\/)/i, '')
    .replace(/^https?:\/\/(?:www\.)?n2t\.net\//i, '')
    .replace(/^https?:\/\/hdl\.handle\.net\//i, 'hdl:')
    .replace(/^https?:\/\/[^/]+\/(ark:\/?\d{4,9}\/[\w\-./]+)/i, '$1')
    .replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf)\/(.+?)(?:\.pdf)?$/i, 'arxiv:$1')
    .replace(/^https?:\/\/archive\.softwareheritage\.org\/(swh:[1-9]:.+)$/i, '$1')
    .replace(/^doi:/i, '')
    .replace(/^ark:\/+/i, 'ark:')
    .replace(/^hdl\//i, 'hdl:')

  const lower = clean.toLowerCase()

  if (/^10\.5240\//i.test(clean))
    return { pid: clean, scheme: 'eidr' }
  if (/^10\.\d{4,9}\//i.test(clean))
    return { pid: clean, scheme: 'doi' }
  if (lower.startsWith('ark:'))
    return { pid: clean, scheme: 'ark' }
  if (lower.startsWith('swh:'))
    return { pid: clean.replace(/^swh:/i, 'swh:'), scheme: 'swhid' }
  if (lower.startsWith('urn:'))
    return { pid: clean.replace(/^urn:/i, 'urn:'), scheme: 'urn' }
  if (lower.startsWith('arxiv:'))
    return { pid: `arxiv:${clean.replace(/^arxiv:/i, '')}`, scheme: 'arxiv' }
  if (/^(?:isan:)?(?:[0-9a-f]{4}-){3}[0-9a-f]{4}/i.test(clean))
    return { pid: `isan:${clean.replace(/^isan:/i, '').toUpperCase()}`, scheme: 'isan' }
  const isrcMatch = clean.match(/^(?:isrc:)?([A-Z]{2})-?([A-Z0-9]{3})-?(\d{2})-?(\d{5})$/i)
  if (isrcMatch)
    return { pid: `isrc:${isrcMatch[1].toUpperCase()}-${isrcMatch[2].toUpperCase()}-${isrcMatch[3]}-${isrcMatch[4]}`, scheme: 'isrc' }
  if (/^(?:ismn:)?979-?0-?\d{4,9}-?\d{1,5}-?\d$/i.test(clean))
    return { pid: `ismn:${clean.replace(/^ismn:/i, '')}`, scheme: 'ismn' }
  if (/^(?:isbn:|(?:978|979)-?[1-9])/i.test(clean) || /^\d{1,5}-\d{1,7}-\d{1,7}-[\dX]$/i.test(clean))
    return { pid: `isbn:${clean.replace(/^isbn:/i, '').toUpperCase()}`, scheme: 'isbn' }
  if (/^(?:issn:)?\d{4}-\d{3}[\dX]$/i.test(clean))
    return { pid: `issn:${clean.replace(/^issn:/i, '').toUpperCase()}`, scheme: 'issn' }
  if (lower.startsWith('hdl:') || /^(?!10\.)[1-9]\d{0,4}(?:\.[\w.-]+)?\//.test(clean)) {
    return { pid: lower.startsWith('hdl:') ? clean : `hdl:${clean}`, scheme: 'handle' }
  }

  return { pid: clean, scheme: 'ark' }
}

/**
 * Maps arbitrary upstream resource_type strings and PID schemes to DataCite 4.6/4.7 + Patent.
 */
export function mapToObraaResourceType(rawType: string | null | undefined, scheme: ObraaScheme): string {
  const lower = String(rawType || '').trim().toLowerCase()
  if (lower.includes('audiovisual') || lower.includes('video') || lower.includes('film') || lower.includes('movie') || lower.includes('movingimage')) return 'Audiovisual'
  if (lower.includes('sound') || lower.includes('audio') || lower.includes('music')) return 'Sound'
  if (lower.includes('image') || lower.includes('figure') || lower.includes('photo') || lower.includes('stillimage')) return 'Image'
  if (lower.includes('patent')) return 'Patent'
  if (lower.includes('dataset')) return 'Dataset'
  if (lower.includes('notebook')) return 'ComputationalNotebook'
  if (lower.includes('workflow')) return 'Workflow'
  if (lower.includes('software') || lower.includes('code')) return 'Software'
  if (lower.includes('poster')) return 'Poster'
  if (lower.includes('presentation') || lower.includes('slides')) return 'Presentation'
  if (lower.includes('proceeding')) return 'ConferenceProceeding'
  if (lower.includes('conference')) return 'ConferencePaper'
  if (lower.includes('preprint') || lower.includes('posted-content')) return 'Preprint'
  if (lower.includes('thesis') || lower.includes('dissertation')) return 'Dissertation'
  if (lower.includes('book-chapter') || lower.includes('chapter')) return 'BookChapter'
  if (lower.includes('book') || lower.includes('monograph')) return 'Book'
  if (lower.includes('collection')) return 'Collection'
  if (lower.includes('report')) return 'Report'
  if (lower === 'journal' || lower === 'journal-issue' || lower === 'journal-volume') return 'Journal'
  if (lower.includes('article') || lower.includes('journal')) return 'JournalArticle'

  if (scheme === 'isan' || scheme === 'eidr') return 'Audiovisual'
  if (scheme === 'isrc' || scheme === 'ismn') return 'Sound'
  if (scheme === 'swhid') return 'Software'
  if (scheme === 'isbn') return 'Book'
  if (scheme === 'issn') return 'Journal'
  if (scheme === 'arxiv') return 'Preprint'
  return 'Other'
}

/**
 * Converts a normalized PIDMR FDO record into a clean dx.obraa.org /api/link/upsert payload.
 * Never fabricates a sha256 checksum if the upstream provider did not publish one.
 */
export function mapFdoToObraaPayload(
  fdo: NormalizedFdoRecordLike,
  options: ImportPidOptions = {},
): ObraaUpsertPayload {
  const { pid, scheme } = canonicalizeForObraa(fdo.pid)
  const targetUrl = (fdo.landing_page_url || fdo.resource_url || options.defaultUrl || '').trim()
  if (!isPublicHttpUrl(targetUrl)) {
    throw new Error(`SKIP_PRIVATE_URL: No public http/https destination URL resolved for PID "${pid}".`)
  }

  const creators = fdo.creators.length > 0
    ? fdo.creators.map(c => c.name.trim()).filter(Boolean)
    : (options.defaultCreators || [])

  const validSha256 = fdo.checksum
    && fdo.checksum.algorithm.replace(/[^a-z0-9]/gi, '').toLowerCase() === 'sha256'
    && SHA256_HEX_REGEX.test(fdo.checksum.value.trim())
    ? fdo.checksum.value.trim().toLowerCase()
    : undefined

  const accessRights: ObraaAccessRights | undefined =
    fdo.access_rights === 'open'
    || fdo.access_rights === 'restricted'
    || fdo.access_rights === 'embargoed'
    || fdo.access_rights === 'metadata_only'
      ? fdo.access_rights
      : undefined

  const aiDisclosure: ObraaAiDisclosure | undefined =
    options.aiDisclosure && VALID_AI_DISCLOSURES.has(options.aiDisclosure)
      ? options.aiDisclosure
      : undefined

  const title = (fdo.title || options.defaultTitle || pid).trim().slice(0, 400)
  const rawDate = fdo.publication_date?.trim() || ''
  const releaseDate = rawDate
    ? (/^\d{4}$/.test(rawDate)
        ? `${rawDate}-01-01`
        : /^\d{4}-\d{2}$/.test(rawDate)
          ? `${rawDate}-01`
          : /^\d{4}-\d{2}-\d{2}T/i.test(rawDate)
            ? rawDate.slice(0, 10)
            : rawDate)
    : undefined

  return {
    pid,
    scheme,
    url: targetUrl,
    title,
    ...(creators.length > 0 ? { creators } : {}),
    ...(releaseDate ? { release_date: releaseDate } : {}),
    resource_type: options.defaultResourceType || mapToObraaResourceType(fdo.resource_type, scheme),
    ...(fdo.publisher || options.defaultPublisher ? { publisher: (fdo.publisher || options.defaultPublisher || '').trim().slice(0, 240) } : {}),
    ...(fdo.license ? { license: fdo.license.trim().slice(0, 120) } : {}),
    ...(accessRights ? { access_rights: accessRights } : {}),
    ...(fdo.embargo_until ? { embargo_until: fdo.embargo_until.trim().slice(0, 32) } : {}),
    ...(validSha256 ? { sha256: validSha256 } : {}),
    tdm_reservation: options.tdmReservation !== false,
    ...(aiDisclosure ? { ai_disclosure: aiDisclosure } : {}),
    source_platform: 'pidmr',
    ...(options.dryRun ? { dryRun: true } : {}),
  }
}
