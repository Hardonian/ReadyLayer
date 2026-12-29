# ReadyLayer Quickstart (30 Seconds to Your First Gate)

No account. No credit card. No API keys required to try ReadyLayer locally.

---

## Step 1: Clone & Install (20 seconds)

```bash
git clone https://github.com/Hardonian/ReadyLayer.git
cd ReadyLayer
npm install
```

---

## Step 2: Run the 30-Second Fun Tour (Zero Secrets!)

### 1. Watch ReadyLayer Catch 6 Rogue-Agent Attacks Live
```bash
npm run play:chaos
```
You'll see ReadyLayer's live defense scorecard block slopsquatted npm packages, Tier-0 RLS/CI tampering, `AGENTS.md` prompt injection, secret leakage, cloud metadata SSRF (`169.254.169.254`), and tampered replay bundles — in under a second.

### 2. Auto-Profile Your Repo DNA
```bash
npm run play:profile
```
Detects your languages, frameworks, lockfiles, test runners, CI providers, and recommends starter policy packs automatically.

### 3. Open the Interactive Terminal Cockpit (TUI)
```bash
npm run play:tui
```
Use `j` / `k` to browse findings, `f` to apply a deterministic autofix, `s` to save a replayable snapshot, `c` to export a shareable SVG Merge Confidence Certificate, and `q` to quit.

### 4. Launch the Full Web Dashboard in Zero-Secret Demo Mode
```bash
npm run demo:start
```
Visit **http://localhost:3000** and press **`⌘K` / `Ctrl+K`** to jump anywhere instantly.

---

## Step 3: Wire Your AI Coding Agent (1 Minute)

Automatically detect **Claude Code, Cursor, Windsurf, VS Code, or Cline** and attach ReadyLayer's MCP pre-tool & post-edit guard hooks:

```bash
# Preview which agent configs will be updated (dry-run)
npm run play:connect

# Apply non-destructively (keeps all your existing MCP servers intact)
npx tsx cli/readylayer-cli.ts connect --apply
```

---

## Step 4: Drop Into CI With Zero Secrets (2 Minutes)

Create `.github/workflows/readylayer.yml`:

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

---

## Step 5: Adopting on an Existing Repo Without Legacy Noise?

Use **Ratchet Mode** so ReadyLayer blocks *only* newly introduced violations from today onward:

```bash
# Snapshot existing baseline once
npx tsx cli/readylayer-cli.ts ratchet

# Future scans suppress legacy debt and block only new findings
npx tsx cli/readylayer-cli.ts scan --baseline .readylayer/baseline.json --json
```

---

## Step 6: Full Production Self-Hosted Setup (5 Minutes)

When you're ready for multi-tenant persistence, webhooks, and LLM-enhanced reviews:

```bash
cp .env.example .env
# Set DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
# SUPABASE_SERVICE_ROLE_KEY, and OPENAI_API_KEY (or ANTHROPIC_API_KEY)
npm run dev
```

## Verification Commands

```bash
npm run verify:fast      # Lint + strict TypeScript check
npm test                 # Full Vitest unit + security suite
npm run build            # Production Next.js build
npm run verify:docs      # Validate README commands and claim gates
npm run bench:cli:hot-path  # Measure CLI startup hot-path latency
```
