# ReadyLayer

**The open-source governance, provenance, and safety control plane for AI-generated code.**

Put deterministic policy gates, package slopsquatting defense, prompt-injection firewalls, one-click autofixes, and cryptographically replayable attestations around Cursor, Claude Code, Windsurf, Copilot, and CI — **100% self-hosted, zero phone-home, zero secrets required to start.**

[![CI](https://github.com/Hardonian/ReadyLayer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hardonian/ReadyLayer/actions/workflows/ci.yml)
[![Security gates](https://github.com/Hardonian/ReadyLayer/actions/workflows/security-gates.yml/badge.svg?branch=main)](https://github.com/Hardonian/ReadyLayer/actions/workflows/security-gates.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

```mermaid
flowchart LR
  A["AI Agent / Developer<br/>(Claude Code · Cursor · IDE · PR)"] --> B["MCP & LSP Guard Hooks<br/>Preflight · Prompt Firewall · Autofix"]
  B --> C["Deterministic Policy Engine<br/>Static · Slopsquatting · Blast Radius"]
  C --> D["Verifiable Proof<br/>decision_hash · SARIF 2.1.0 · in-toto/DSSE · SVG Cert"]
```

---

## Quick Start

Try ReadyLayer in **30 seconds with zero API keys, zero database, and zero signup**:

```bash
git clone https://github.com/Hardonian/ReadyLayer.git
cd ReadyLayer
npm install

# 1. Watch ReadyLayer defeat 6 rogue-agent attacks live (Chaos Guard)
npm run play:chaos

# 2. Auto-profile this repo's DNA & recommended policy packs
npm run play:profile

# 3. Launch the interactive terminal cockpit (TUI)
npm run play:tui
```

Want to click around the full web dashboard with **zero credentials**?

```bash
npm run demo:start
```

Open **http://localhost:3000** (press `⌘K` / `Ctrl+K` anywhere in the dashboard for instant Command Palette navigation).

Want the full persistent production web app with Postgres + Supabase + LLM enrichment?

```bash
cp .env.example .env
# Fill in DATABASE_URL, Supabase keys, and an LLM API key in .env
npm run dev
```

For a step-by-step interactive walkthrough, see [QUICKSTART.md](./QUICKSTART.md).

---

## Why Teams Love Using ReadyLayer

| Problem with AI Coding Velocity | What ReadyLayer Gives You |
|---|---|
| **Hallucinated / Slopsquatted Packages** | Inspects npm, PyPI, Cargo, and Go diffs for typosquatting, homoglyphs, synthetic AI stems, and unverified URL specifiers. |
| **Silent Perimeter Drift** | Classifies every touched file (`TIER_0_CRITICAL` → `TIER_3_SAFE`) and blocks autonomous merges on CI workflows, RLS SQL, auth guards, and lockfiles. |
| **Poisoned `AGENTS.md` / `.cursorrules`** | Prompt-injection firewall catches instruction overrides, Trojan Source bidi Unicode, and credential exfiltration directives. |
| **"Why did CI block me?"** | Deterministic `policy_version_hash` + `decision_hash` with offline `readylayer replay`, causal DAGs, and one-click `readylayer fix` suggestions. |
| **Legacy Noise on Day 1** | Smart Ratchet mode (`readylayer ratchet`) fingerprints existing debt so CI blocks **only** newly introduced issues. |
| **Enterprise Audit Proof** | Signed `in-toto v1.0` / Sigstore DSSE envelopes, CycloneDX 1.6 AIBOM, SARIF 2.1.0, JUnit XML, Merkle proofs, and shareable SVG Merge Confidence Certificates. |

---

## Drop-In Integrations (Pick Your 1-Minute Path)

### 1. Zero-Secret GitHub Action (No Account Needed)
Add `.github/workflows/readylayer.yml` — runs locally in GitHub Actions, writes a PR step summary, SARIF 2.1.0 report, replay snapshot, and SVG Merge Confidence Certificate:

```yaml
name: ReadyLayer Governance
on: [pull_request]
jobs:
  govern:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Hardonian/ReadyLayer@main
        with:
          format: sarif
          generate-certificate: 'true'
          save-snapshot: 'true'
```

### 2. Wire Your AI Coding Agent via MCP (1 Command)
Auto-detects **Claude Code, Cursor, Windsurf, VS Code, and Cline** and non-destructively adds ReadyLayer's MCP guard server (`preflight_check`, `post_edit_verify`, `scan_package`, `scan_prompt_injection`, `autofix_code`, `replay_decision`, `distill_rule`, `chaos_guard`):

```bash
npm run play:connect
# Add --apply when ready to write the merged MCP config
npx tsx cli/readylayer-cli.ts connect --apply
```

### 3. Live Editor Squiggles & Quick-Fixes (Any LSP Editor)
Point VS Code, Cursor, Neovim, Zed, Helix, or Emacs at ReadyLayer's built-in stdio Language Server:

```bash
npx tsx cli/readylayer-cli.ts lsp
```

---

## CLI Cheat Sheet (Deterministic Exit Codes: `0` Pass · `2` Policy Block · `1` Error)

| Command | What It Does |
|---|---|
| `npx tsx cli/readylayer-cli.ts chaos-guard` | Runs 6 live adversarial red-team scenarios (slopsquatting, RLS tamper, prompt injection, secret leak, SSRF IMDS, replay tamper). |
| `npx tsx cli/readylayer-cli.ts profile` | Auto-detects languages, frameworks, lockfiles, CI, RLS, and recommends starter policy packs. |
| `npx tsx cli/readylayer-cli.ts scan --json --save-snapshot` | Fast concurrent cached scan emitting `policy_version_hash`, `decision_hash`, and a replayable snapshot. |
| `npx tsx cli/readylayer-cli.ts replay <decision_hash>` | Offline byte-for-byte deterministic replay of any saved governance verdict. |
| `npx tsx cli/readylayer-cli.ts fix <file> [--apply]` | Generates or applies minimal deterministic autofix patches + GitHub `suggestion` blocks. |
| `npx tsx cli/readylayer-cli.ts firewall AGENTS.md` | Scans agent instruction files for hidden prompt injection & Trojan Source Unicode. |
| `npx tsx cli/readylayer-cli.ts policy-pack add ai-slop-shield` | Installs curated OSS policy packs and pins SHA-256 checksums in `.readylayer.lock`. |
| `npx tsx cli/readylayer-cli.ts ratchet` | Snapshots legacy findings so future `--baseline` scans block only new violations. |
| `npx tsx cli/readylayer-cli.ts distill incident.diff --incident INC-1 --title "..."` | Turns a production outage diff into a permanent policy YAML rule + Vitest fixture. |
| `npx tsx cli/readylayer-cli.ts cert --output badge.svg` | Renders a shareable dark/light SVG Merge Confidence Certificate. |
| `npx tsx cli/readylayer-cli.ts tui` | Opens the interactive keyboard-driven governance cockpit (`j/k`, `f` fix, `s` snapshot, `c` cert). |

---

## Architecture Overview

- `app/` — Next.js App Router dashboard, public pages, webhooks, and control-plane APIs (`/api/v1/*`, `/api/v1/evaluate/diff`, `/api/v1/evaluate/chaos`, `/api/v1/certificates/badge`, `/api/v1/policies/compile-nl`, `/api/v1/trust-center`)
- `cli/` — Deterministic CLI, LSP daemon, TUI cockpit, and MCP launcher (`cli/readylayer-cli.ts`)
- `lib/` — Core engines: `agent-guard/` (blast radius, slopsquatting, prompt firewall, Chaos Guard, in-toto & Sigstore DSSE), `autofix/`, `explainability/`, `moat/`, `provenance/` (replay, SARIF/JUnit, Merkle log), `interop/` (OPA/Rego, OTLP, OCSF, Terraform), `security/` (SSRF guard, timing-safe webhooks), and `fleet/`
- `services/` — Review Guard, Test Engine, Doc Sync, Policy Engine, Static Analysis, and JobForge workers
- `tools/ready-layer-runner/` & `crates/` — Go and Rust deterministic runner companions
- `prisma/` & `supabase/migrations/` — Schema, composite indexes, and `ENABLE` + `FORCE ROW LEVEL SECURITY` tenant isolation migrations

## Security & Verification

- **Fail-closed defaults**: Constant-time `crypto.timingSafeEqual` webhook verification, replay protection, redirect-aware SSRF blocking, Pino + inline secret redaction, and `FORCE ROW LEVEL SECURITY` across tenant tables.
- **Zero phone-home**: OSS core executes offline with zero hidden telemetry.
- **Verify locally**:
  - `npm run verify:fast` (ESLint + strict `tsc --noEmit`)
  - `npm test` (Vitest unit, integration, security, and negative tenant isolation suite)
  - `npm run build` (full production Next.js build)
  - `npm run verify:docs` (README command & marketing claim gates)

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [GOVERNANCE.md](./GOVERNANCE.md). Licensed under [Apache 2.0](./LICENSE).
