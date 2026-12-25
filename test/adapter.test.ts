import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  canonicalizeForObraa,
  isPublicHttpUrl,
  mapFdoToObraaPayload,
  mapToObraaResourceType,
  maskToken,
  ObraaPidmrAdapter,
  summarizeImportBatch,
} from '../src/index.ts'

function jsonResponse(body: unknown, status: number = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('canonicalizeForObraa, isPublicHttpUrl, and mapFdoToObraaPayload', () => {
  it('canonicalizes all 12 schemes consistently with dx.obraa.org', () => {
    assert.deepEqual(canonicalizeForObraa('https://doi.org/10.5281/zenodo.11192206'), { pid: '10.5281/zenodo.11192206', scheme: 'doi' })
    assert.deepEqual(canonicalizeForObraa('10.5240/1234-5678-90AB-CDEF-1234-G'), { pid: '10.5240/1234-5678-90AB-CDEF-1234-G', scheme: 'eidr' })
    assert.deepEqual(canonicalizeForObraa('ark:/35919/p1abc12345'), { pid: 'ark:35919/p1abc12345', scheme: 'ark' })
    assert.deepEqual(canonicalizeForObraa('https://digital.library.unt.edu/ark:/67531/metapth346554'), { pid: 'ark:67531/metapth346554', scheme: 'ark' })
    assert.deepEqual(canonicalizeForObraa('hdl/21.1111/test'), { pid: 'hdl:21.1111/test', scheme: 'handle' })
    assert.deepEqual(canonicalizeForObraa('0000-0003-F322-0000-E-0000-0000-W'), { pid: 'isan:0000-0003-F322-0000-E-0000-0000-W', scheme: 'isan' })
    assert.deepEqual(canonicalizeForObraa('USRC17607839'), { pid: 'isrc:US-RC1-76-07839', scheme: 'isrc' })
    assert.deepEqual(canonicalizeForObraa('979-0-3217-6543-6'), { pid: 'ismn:979-0-3217-6543-6', scheme: 'ismn' })
    assert.deepEqual(canonicalizeForObraa('978-3-14-028030-3'), { pid: 'isbn:978-3-14-028030-3', scheme: 'isbn' })
    assert.deepEqual(canonicalizeForObraa('2049-3630'), { pid: 'issn:2049-3630', scheme: 'issn' })
    assert.deepEqual(canonicalizeForObraa('swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd'), { pid: 'swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd', scheme: 'swhid' })
    assert.deepEqual(canonicalizeForObraa('arXiv:2301.12345'), { pid: 'arxiv:2301.12345', scheme: 'arxiv' })
  })

  it('rejects localhost and private LAN URLs via isPublicHttpUrl', () => {
    assert.equal(isPublicHttpUrl('https://zenodo.org/records/11192206'), true)
    assert.equal(isPublicHttpUrl('http://localhost:8080/paper'), false)
    assert.equal(isPublicHttpUrl('http://127.0.0.1/paper'), false)
    assert.equal(isPublicHttpUrl('http://192.168.1.50/paper'), false)
    assert.equal(isPublicHttpUrl('http://10.0.0.5/paper'), false)
    assert.equal(isPublicHttpUrl('http://172.16.0.1/paper'), false)
    assert.equal(isPublicHttpUrl('https://repo.internal/item/1'), false)
    assert.equal(isPublicHttpUrl('ftp://example.org/file.pdf'), false)
  })

  it('maps Zenodo and ISAN cleanly, preserves ai_disclosure, and never fabricates sha256', () => {
    const zenodoPayload = mapFdoToObraaPayload({
      pid: '10.5281/zenodo.11192206',
      provider: 'zenodo',
      mode_resolved: 'metadata',
      landing_page_url: 'https://zenodo.org/records/11192206',
      metadata_url: 'https://zenodo.org/api/records/11192206',
      resource_url: 'https://zenodo.org/api/records/11192206',
      title: 'PIDMR Dataset',
      resource_type: 'dataset',
      publication_date: '2024-05',
      creators: [{ name: 'Alice' }],
      publisher: 'Zenodo',
      license: 'cc-by-4.0',
      access_rights: 'open',
      embargo_until: null,
      checksum: { algorithm: 'md5', value: 'befcc10168de953adc4420ddf493e479' },
      source_format: 'zenodo_json',
    }, { aiDisclosure: 'editorial_assist' })
    assert.equal(zenodoPayload.resource_type, 'Dataset')
    assert.equal(zenodoPayload.release_date, '2024-05-01')
    assert.equal(zenodoPayload.sha256, undefined)
    assert.equal(zenodoPayload.ai_disclosure, 'editorial_assist')
    assert.equal(zenodoPayload.source_platform, 'pidmr')
    assert.equal(zenodoPayload.tdm_reservation, true)

    const validSha = 'a'.repeat(64)
    const isanPayload = mapFdoToObraaPayload({
      pid: '0000-0003-F322-0000-E-0000-0000-W',
      provider: 'ISAN',
      mode_resolved: 'landingpage',
      landing_page_url: 'https://web.isan.org/public/en/isan/0000-0003-F322-0000-E-0000-0000-W',
      metadata_url: null,
      resource_url: null,
      title: null,
      resource_type: null,
      publication_date: null,
      creators: [],
      publisher: null,
      license: null,
      access_rights: 'unknown',
      embargo_until: null,
      checksum: { algorithm: 'sha-256', value: validSha },
      source_format: 'landingpage_only',
    }, { defaultTitle: 'Independent Short Film' })
    assert.equal(isanPayload.scheme, 'isan')
    assert.equal(isanPayload.resource_type, 'Audiovisual')
    assert.equal(isanPayload.title, 'Independent Short Film')
    assert.equal(isanPayload.sha256, validSha)
    assert.equal(mapToObraaResourceType(null, 'swhid'), 'Software')
    assert.equal(maskToken('ob_partner_secret1234'), 'ob_partner_***1234')
  })
})

describe('ObraaPidmrAdapter', () => {
  it('verifies partner credentials via whoami()', async () => {
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      fetch: async (input, init) => {
        assert.equal(String(input), 'https://dx.example/api/partner/whoami')
        assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer ob_partner_test123')
        return jsonResponse({
          ok: true,
          role: 'partner',
          partnerId: 'org-test',
          name: 'Test Org',
          defaultNaan: '35919',
          allowedShoulders: ['p1', 'v1'],
          allowedSchemes: ['ark', 'doi', 'isan'],
          rateLimitPerMin: 120,
          dryRunSupported: true,
        })
      },
    })
    const info = await adapter.whoami()
    assert.equal(info.partnerId, 'org-test')
    assert.ok(info.allowedSchemes.includes('isan'))
  })

  it('skips private/localhost URLs cleanly without calling dx.obraa.org', async () => {
    let called = false
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      pidmrClient: {
        async resolveFdo(pid) {
          return {
            pid,
            provider: 'ark',
            mode_resolved: 'landingpage',
            landing_page_url: 'http://localhost:3000/draft/1',
            metadata_url: null,
            resource_url: null,
            title: 'Local Draft',
            resource_type: 'Other',
            publication_date: null,
            creators: [],
            publisher: null,
            license: null,
            access_rights: 'unknown',
            embargo_until: null,
            checksum: null,
            source_format: 'landingpage_only',
          }
        },
      },
      fetch: async () => {
        called = true
        return jsonResponse({ ok: true })
      },
    })

    const res = await adapter.importPid('ark:35919/p1localdraft')
    assert.equal(res.ok, true)
    assert.equal(res.action, 'skipped')
    assert.equal(called, false)
  })

  it('self-heals 409 IMMUTABLE_INITIAL_FINGERPRINT by retrying without sha256', async () => {
    const bodies: any[] = []
    const validSha = 'b'.repeat(64)
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      pidmrClient: {
        async resolveFdo(pid) {
          return {
            pid,
            provider: 'doi',
            mode_resolved: 'metadata',
            landing_page_url: 'https://example.org/work/v2',
            metadata_url: 'https://api.datacite.org/dois/10.1234/v2',
            resource_url: null,
            title: 'Updated Paper v2',
            resource_type: 'JournalArticle',
            publication_date: '2025-05-01',
            creators: [{ name: 'Jane Doe' }],
            publisher: 'Open Press',
            license: 'CC-BY-4.0',
            access_rights: 'open',
            embargo_until: null,
            checksum: { algorithm: 'sha256', value: validSha },
            source_format: 'datacite_json',
          }
        },
      },
      fetch: async (_input, init) => {
        const parsed = JSON.parse(String(init?.body))
        bodies.push(parsed)
        if (bodies.length === 1) {
          return jsonResponse({ statusMessage: 'IMMUTABLE_INITIAL_FINGERPRINT' }, 409)
        }
        return jsonResponse({ status: 'updated' }, 200)
      },
    })

    const res = await adapter.importPid('10.1234/v2')
    assert.equal(res.ok, true)
    assert.equal(res.action, 'updated')
    assert.equal(res.healedImmutableSha256, true)
    assert.equal(bodies.length, 2)
    assert.equal(bodies[0].sha256, validSha)
    assert.equal(bodies[1].sha256, undefined)
  })

  it('retries HTTP 429 with backoff and succeeds', async () => {
    let attempts = 0
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      retryDelaysMs: [1, 1],
      pidmrClient: {
        async resolveFdo(pid) {
          return {
            pid,
            provider: 'doi',
            mode_resolved: 'metadata',
            landing_page_url: 'https://example.org/work/retry',
            metadata_url: null,
            resource_url: null,
            title: 'Rate-Limited Work',
            resource_type: 'Dataset',
            publication_date: '2025-01-01',
            creators: [],
            publisher: null,
            license: null,
            access_rights: 'open',
            embargo_until: null,
            checksum: null,
            source_format: 'datacite_json',
          }
        },
      },
      fetch: async () => {
        attempts += 1
        if (attempts === 1)
          return jsonResponse({ message: 'Too Many Requests' }, 429, { 'Retry-After': '0' })
        return jsonResponse({ status: 'created' }, 201)
      },
    })

    const res = await adapter.importPid('10.1234/retry')
    assert.equal(res.ok, true)
    assert.equal(res.action, 'created')
    assert.equal(res.retries, 1)
    assert.equal(attempts, 2)
  })

  it('tombstones a withdrawn PID via POST /api/link/tombstone', async () => {
    let seenBody: any = null
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      fetch: async (input, init) => {
        assert.equal(String(input), 'https://dx.example/api/link/tombstone')
        seenBody = JSON.parse(String(init?.body))
        return jsonResponse({
          success: true,
          slug: '10.5281/zenodo.11192206',
          status: 'tombstoned',
          tombstoneReason: seenBody.reason,
          tombstonedAt: 1735123200,
        })
      },
    })

    const res = await adapter.tombstone('https://doi.org/10.5281/zenodo.11192206', 'Withdrawn by author')
    assert.equal(res.ok, true)
    assert.equal(res.pid, '10.5281/zenodo.11192206')
    assert.equal(res.tombstoneReason, 'Withdrawn by author')
    assert.equal(seenBody.pid, '10.5281/zenodo.11192206')
  })

  it('parses standalone ARK ERC and arXiv OAI-DC XML without pidmr-ts injected', async () => {
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      pidmrBaseUrl: 'https://pidmr.example',
      fetch: async (input, init) => {
        const u = String(input)
        if (u.includes('pidMode=landingpage'))
          return jsonResponse({ url: 'https://arxiv.org/abs/2301.12345' })
        if (u.includes('pidMode=metadata'))
          return jsonResponse({ url: 'https://export.arxiv.org/oai2?identifier=2301.12345' })
        if (u.includes('export.arxiv.org')) {
          return new Response(
            '<oai_dc:dc><dc:title>Standalone XML Paper</dc:title><dc:creator>Ada Lovelace</dc:creator><dc:date>2023-01-15</dc:date></oai_dc:dc>',
            { status: 200, headers: { 'Content-Type': 'application/xml' } },
          )
        }
        const payload = JSON.parse(String(init?.body))
        assert.equal(payload.title, 'Standalone XML Paper')
        assert.deepEqual(payload.creators, ['Ada Lovelace'])
        assert.equal(payload.resource_type, 'Preprint')
        assert.equal(payload.sha256, undefined)
        return jsonResponse({ status: 'created' }, 201)
      },
    })

    const res = await adapter.importPid('arXiv:2301.12345')
    assert.equal(res.ok, true)
    assert.equal(res.action, 'created')

    const summary = summarizeImportBatch([res])
    assert.deepEqual(summary, { total: 1, created: 1, updated: 0, unchanged: 0, dry_run: 0, skipped: 0, failed: 0 })
  })

  it('parses standalone Software Heritage { object_type, object_id } and reports live dx.obraa.org status: unchanged', async () => {
    const adapter = new ObraaPidmrAdapter({
      obraaToken: 'ob_partner_test123',
      obraaBaseUrl: 'https://dx.example',
      pidmrBaseUrl: 'https://pidmr.example',
      fetch: async (input, init) => {
        const u = String(input)
        if (u.includes('pidMode=landingpage'))
          return jsonResponse({ url: 'https://archive.softwareheritage.org/swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd' })
        if (u.includes('pidMode=metadata'))
          return jsonResponse({ url: 'https://archive.softwareheritage.org/api/1/resolve/swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd' })
        if (u.includes('archive.softwareheritage.org/api/1/resolve/')) {
          return jsonResponse({
            object_type: 'dir',
            object_id: 'a287b76446a4d6cd0c31392ba72979952c7c29dd',
            browse_url: 'https://archive.softwareheritage.org/browse/directory/a287b764/',
          })
        }
        const payload = JSON.parse(String(init?.body))
        assert.equal(payload.title, 'dir:a287b76446a4d6cd0c31392ba72979952c7c29dd')
        assert.equal(payload.resource_type, 'Software')
        assert.equal(payload.access_rights, 'open')
        assert.equal(payload.sha256, undefined)
        return jsonResponse({ status: 'unchanged' }, 200)
      },
    })

    const res = await adapter.importPid('swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd')
    assert.equal(res.ok, true)
    assert.equal(res.action, 'unchanged')
  })

  it('verifies OBRAA 3-mode provider readiness (landingpage, metadata CORS, required fields, url)', async () => {
    const adapter = new ObraaPidmrAdapter({
      obraaPortalUrl: 'https://portal.example',
      fetch: async (input) => {
        const u = String(input)
        if (u.includes('/dx/'))
          return new Response('<html></html>', { status: 200 })
        return jsonResponse(
          {
            pid: 'ark:35919/p1example1',
            scheme: 'ark',
            version: 1,
            concept_pid: 'ark:35919/p1example1',
            status: 'active',
            resource_type: 'JournalArticle',
            access_rights: 'open',
            title: 'Verified Work',
            release_date: '2025-01-01',
            creators: [{ name: 'Author' }],
            rights: { status: 'open_license', tdm_reservation: true },
            ai_disclosure: 'none',
            title_chain: { holders: [], transfers: [] },
            integrity: { verified: true, registered_at: '2025-01-01T00:00:00Z' },
            url: 'https://external.example/paper.pdf',
          },
          200,
          { 'Access-Control-Allow-Origin': '*' },
        )
      },
    })

    const check = await adapter.verifyProvider('ark:35919/p1example1')
    assert.equal(check.ok, true)
    assert.equal(check.metadata.corsAllowed, true)
    assert.deepEqual(check.metadata.missingRequiredFields, [])
    assert.equal(check.metadata.resourceUrl, 'https://external.example/paper.pdf')
  })
})
