#!/usr/bin/env node
import fs from 'node:fs'
import process from 'node:process'
import { ObraaPidmrAdapter, summarizeImportBatch } from './adapter.ts'
import type { ObraaAiDisclosure } from './types.ts'

function printUsage(): void {
  console.log(`Usage:
  pidmr-obraa whoami
  pidmr-obraa import <pid-or-file> [--dry-run] [--no-tdm] [--ai-disclosure <level>]
  pidmr-obraa tombstone <pid> [--reason "<withdrawal reason>"]
  pidmr-obraa verify-provider <ark:35919/...>

Environment variables:
  OBRAA_API_TOKEN         Partner API token from https://obraa.org/organization
  OBRAA_API_URL           Optional (default: https://dx.obraa.org)
  PIDMR_API_URL           Optional (default: https://api.pidmr.argo.grnet.gr)
  OBRAA_TDM_RESERVATION   Optional (true or false; default: true)
  OBRAA_AI_DISCLOSURE     Optional (none, editorial_assist, computational_tool, synthetic)
  OBRAA_TIMEOUT_MS        Optional (default: 10000)`)
}

function loadDotEnv(): void {
  const envPath = `${process.cwd()}/.env`
  if (!fs.existsSync(envPath))
    return
  try {
    const raw = fs.readFileSync(envPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#'))
        continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx <= 0)
        continue
      const key = trimmed.slice(0, eqIdx).trim()
      let val = trimmed.slice(eqIdx + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith('\'') && val.endsWith('\''))) {
        val = val.slice(1, -1)
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val
      }
    }
  }
  catch {
    // Ignore unreadable .env files
  }
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const eqPrefix = `${flag}=`
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length)
      return args[i + 1]
    if (args[i].startsWith(eqPrefix))
      return args[i].slice(eqPrefix.length)
  }
  return undefined
}

async function main(): Promise<void> {
  loadDotEnv()
  const args = process.argv.slice(2)
  const cmd = args[0]

  if (!cmd || cmd === '--help' || cmd === '-h') {
    printUsage()
    return
  }

  const timeoutEnv = Number(process.env.OBRAA_TIMEOUT_MS)
  const adapter = new ObraaPidmrAdapter({
    obraaToken: process.env.OBRAA_API_TOKEN || process.env.OBRAA_PARTNER_TOKEN,
    obraaBaseUrl: process.env.OBRAA_API_URL || process.env.OBRAA_BASE_URL,
    pidmrBaseUrl: process.env.PIDMR_API_URL || process.env.PIDMR_BASE_URL,
    pidmrFallbackBaseUrls: ['https://api.pidmr.devel.argo.grnet.gr'],
    timeoutMs: Number.isFinite(timeoutEnv) && timeoutEnv > 0 ? timeoutEnv : undefined,
  })

  if (cmd === 'whoami') {
    const info = await adapter.whoami()
    console.log(JSON.stringify(info, null, 2))
    return
  }

  if (cmd === 'verify-provider') {
    const ark = args[1]
    if (!ark) {
      console.error('Error: Provide an ARK identifier (e.g. ark:35919/p1example1).')
      process.exit(1)
    }
    const res = await adapter.verifyProvider(ark)
    console.log(JSON.stringify(res, null, 2))
    process.exit(res.ok ? 0 : 1)
  }

  if (cmd === 'tombstone') {
    const pid = args[1]
    if (!pid) {
      console.error('Error: Provide a PID to tombstone.')
      process.exit(1)
    }
    const reason = getFlagValue(args, '--reason') || 'Withdrawn by registrar or rights holder'
    const res = await adapter.tombstone(pid, reason)
    console.log(JSON.stringify(res, null, 2))
    process.exit(res.ok ? 0 : 1)
  }

  if (cmd === 'import') {
    const target = args[1]
    if (!target) {
      console.error('Error: Provide a PID or a path to a newline-delimited PID file.')
      process.exit(1)
    }
    const dryRun = args.includes('--dry-run')
    const envTdm = process.env.OBRAA_TDM_RESERVATION
    const tdmReservation = args.includes('--no-tdm')
      ? false
      : (envTdm !== undefined ? envTdm.toLowerCase() !== 'false' : true)
    const aiDisclosure = (getFlagValue(args, '--ai-disclosure') || process.env.OBRAA_AI_DISCLOSURE) as ObraaAiDisclosure | undefined

    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
      const results = await adapter.importBatch(lines, { dryRun, tdmReservation, aiDisclosure, delayMs: 250 })
      const summary = summarizeImportBatch(results)
      console.log(JSON.stringify({ summary, results }, null, 2))
      process.exit(summary.failed > 0 ? 1 : 0)
    }
    else {
      const result = await adapter.importPid(target, { dryRun, tdmReservation, aiDisclosure })
      console.log(JSON.stringify(result, null, 2))
      process.exit(result.ok ? 0 : 1)
    }
  }

  console.error(`Unknown command: ${cmd}`)
  printUsage()
  process.exit(1)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
