# pidmr-obraa

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25638345.svg)](https://doi.org/10.5281/zenodo.25638345)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](https://nodejs.org/)
[![EOSC PIDMR](https://img.shields.io/badge/EOSC-PIDMR%2050%2B%20Providers-1f6feb.svg)](https://faircore4eosc.eu/eosc-core-components/eosc-pid-meta-resolver-pidmr)

Universal TypeScript adapter and CLI that connects any persistent identifier resolved through the **EOSC PID Meta Resolver (PIDMR)** to **OBRAA** ([obraa.org](https://obraa.org)) for automatic **Internet Archive preservation**, **AI scraper consent**, **file authenticity**, and **global discovery**.

This repository is the OBRAA-specific companion to the neutral community SDK [`pidmr-ts`](https://github.com/pinoyseoul/pidmr-ts). Use `pidmr-ts` when you only want to query EOSC PIDMR. Use `pidmr-obraa` when you want to register, sync, or tombstone existing DOIs, ARKs, Handles, ISANs, EIDRs, ISRCs, ISMNs, ISBNs, ISSNs, SWHIDs, URNs, or arXiv IDs in OBRAA without installing a platform-specific plugin.

## Why Use This Adapter

Most repositories, archives, studios, and presses already mint persistent identifiers across DOI, ARK, Handle, ISAN, ISBN, or Software Heritage, yet still face four everyday operational gaps:

- **Internet Archive Preservation:** Landing pages break over time. Once registered with OBRAA, your public landing page is automatically queued for Internet Archive (Wayback Machine) snapshotting.
- **AI Scraper Consent:** Registering a work with OBRAA emits machine-readable AI opt-out signals (`TDM-Reservation: 1`, `Content-Usage: ai=n`, `Content-Signal: ai-train=no`, `X-Robots-Tag: noai, noimageai`) on its resolution endpoints by default.
- **File Authenticity:** When an upstream provider publishes a real SHA-256 checksum, OBRAA records it alongside the identifier so anyone can verify file integrity without uploading files. If the upstream record has no SHA-256 (or only MD5/SHA-1), the field is omitted and never invented.
- **Global Discovery:** Registered records are indexed in the public [obraa.org](https://obraa.org) portal, exported over OAI-PMH (Dublin Core and DataCite 4.6), and submitted to search engines via IndexNow.

OBRAA is a metadata and resolver service, not a file host. This adapter sends only a small JSON metadata payload under 3 KB. Your files, manuscripts, media masters, and user accounts remain on your own systems.

## Architecture

```mermaid
flowchart LR
    P["50+ PID Systems<br/>(DOI, ARK, Handle, ISAN, EIDR,<br/>ISBN, ISRC, SWHID, arXiv, ...)"] --> M["EOSC PIDMR / pidmr-ts<br/>(3-mode resolution & FDO normalization)"]
    M --> A["pidmr-obraa<br/>(canonicalization, SSRF guard,<br/>self-healing retry)"]
    A -->|"POST /api/link/upsert<br/>POST /api/link/tombstone<br/>(JSON metadata < 3 KB)"| D["dx.obraa.org"]
    D --> IA["Internet Archive<br/>(Wayback Machine)"]
    D --> AI["AI Scraper Consent<br/>(TDM-Reservation / Content-Usage)"]
    D --> O["obraa.org Portal<br/>(Search, OAI-PMH, IndexNow)"]
```

## What Is Sent and What Stays Local

| Sent to OBRAA (`dx.obraa.org`) | Never Sent (Stays Local) |
| :--- | :--- |
| Canonical PID and scheme (`doi`, `ark`, `isan`, `isbn`, `swhid`, etc.) | Source files, PDFs, media masters, or datasets |
| Public landing page URL | Private, draft, or `localhost` / LAN URLs |
| Title, creators, release date, resource type, publisher, license | User accounts, emails, passwords, or private notes |
| Access rights (`open`, `restricted`, `embargoed`, `metadata_only`) and embargo date | Non-SHA-256 checksums (`md5`, `sha1`) |
| Upstream SHA-256 checksum (only when published by the source provider) | Internal database credentials or partner tokens in logs |
| AI scraper consent (`tdm_reservation`) and optional `ai_disclosure` | Unrelated host platform configuration |

## Setup

### 1. Get an OBRAA Partner API Token

Sign in at [obraa.org/organization](https://obraa.org/organization) and generate a Partner API token (`ob_partner_...`).

### 2. Install and Configure

```bash
git clone https://github.com/pinoyseoul/pidmr-obraa.git
cd pidmr-obraa
cp .env.example .env
```

Set `OBRAA_API_TOKEN` in `.env` or export it in your shell:

```bash
export OBRAA_API_TOKEN="ob_partner_your_token_here"
```

### Environment Variables

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `OBRAA_API_TOKEN` | Yes | | Partner API token from `obraa.org/organization`. |
| `OBRAA_API_URL` | No | `https://dx.obraa.org` | OBRAA resolver API base URL. |
| `PIDMR_API_URL` | No | `https://api.pidmr.argo.grnet.gr` | EOSC PIDMR API base URL (automatically falls back to `api.pidmr.devel.argo.grnet.gr` and canonical resolvers). |
| `OBRAA_TDM_RESERVATION` | No | `true` | Set to `false` to opt in to AI text and data mining. |
| `OBRAA_AI_DISCLOSURE` | No | `none` | Optional disclosure tag: `none`, `editorial_assist`, `computational_tool`, or `synthetic`. |
| `OBRAA_TIMEOUT_MS` | No | `10000` | Per-request HTTP timeout in milliseconds. |

## Admin CLI

Run commands directly on Node 22+ (no build step required):

```bash
# 1. Verify your partner token and allowed schemes
node src/cli.ts whoami

# 2. Dry-run a single PID (validates payload without writing to OBRAA)
node src/cli.ts import 10.5281/zenodo.11192206 --dry-run

# 3. Register a single PID (DOI, ARK, ISAN, ISBN, SWHID, arXiv, etc.)
node src/cli.ts import 10.5281/zenodo.11192206

# 4. Batch-import a newline-delimited list of PIDs (outputs summary + per-PID results)
node src/cli.ts import pids.txt --dry-run
node src/cli.ts import pids.txt --ai-disclosure editorial_assist

# 5. Tombstone a withdrawn or retracted PID
node src/cli.ts tombstone 10.5281/zenodo.11192206 --reason "Withdrawn by author request"

# 6. Verify that an OBRAA ARK passes EOSC PIDMR 3-mode provider checks
node src/cli.ts verify-provider ark:35919/p1example1
```

## Programmatic Usage

Works standalone with zero runtime dependencies, or with [`pidmr-ts`](https://github.com/pinoyseoul/pidmr-ts) injected as `pidmrClient`:

```ts
import { ObraaPidmrAdapter, summarizeImportBatch } from 'pidmr-obraa'
import { PidmrClient } from 'pidmr-ts'

const pidmrClient = new PidmrClient({
  baseUrl: 'https://api.pidmr.argo.grnet.gr',
  fallbackBaseUrls: ['https://api.pidmr.devel.argo.grnet.gr'],
})

const adapter = new ObraaPidmrAdapter({
  obraaToken: process.env.OBRAA_API_TOKEN!,
  pidmrClient,
})

const result = await adapter.importPid('10.5281/zenodo.11192206', {
  tdmReservation: true,
  aiDisclosure: 'none',
})

console.log(result.action, result.pid)

const batch = await adapter.importBatch([
  '10.5281/zenodo.11192206',
  '0000-0003-F322-0000-E-0000-0000-W',
  'swh:1:dir:a287b76446a4d6cd0c31392ba72979952c7c29dd',
], { delayMs: 250 })

console.log(summarizeImportBatch(batch))
```

## EOSC PIDMR Provider Configuration

This repository also includes [providers/obraa-provider.json](providers/obraa-provider.json) so `obraa.org` / `dx.obraa.org` can be registered as a 3-mode (`landingpage`, `metadata`, `resource`) provider in EOSC PIDMR for OBRAA-minted ARKs (`^ark:\/?35919\/[a-z0-9][a-z0-9._/-]{2,}$`).

## Notes

- **Private URL Safeguard:** Localhost, `.local`, `.internal`, and private RFC1918 IP destinations are automatically skipped with `action: "skipped"` instead of failing with an SSRF `400` error.
- **Immutable Fingerprint Self-Healing:** Once an initial `sha256` is sealed on v1 in OBRAA, a v2+ update carrying a different checksum returns HTTP `409 IMMUTABLE_INITIAL_FINGERPRINT`. The adapter automatically retries the update without `sha256` (`healedImmutableSha256: true`) so metadata updates still succeed cleanly.
- **Rate-Limit and Transient Failure Backoff:** HTTP `429` and `5xx` responses automatically retry up to 2 times honoring `Retry-After` headers or exponential backoff (`600ms`, `1500ms`). Partner tokens are always masked (`ob_partner_***xxxx`) in error messages.
- **No Checksum Fabrication:** Non-SHA-256 checksums (`md5`, `sha1`) and missing checksums are omitted from the payload. The adapter never invents a `sha256`.

## License

Apache-2.0. See [LICENSE](LICENSE).
