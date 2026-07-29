# CLAUDE.md

This file provides guidance to AI assistants (Claude and others) working in this repository.

---

## Repository Overview

**Name:** claudemomo
**Purpose:** Parallel sub-agent orchestration system using the Anthropic SDK.
**Runtime:** Node.js 20+, TypeScript (ESM)
**Remote:** `Peakingmomentum/claudemomo`

> **Sibling project:** `dealmind/` — full Next.js 14 SaaS scaffold (Supabase + Stripe + Claude + Google OAuth). See `dealmind/README.md` for setup. The two projects are independent.

---

## Project Structure

```
/
├── src/
│   ├── index.ts          # Entry point — example usage
│   ├── orchestrator.ts   # Orchestrator agent (plans + aggregates)
│   ├── worker.ts         # Worker agent (executes one sub-task)
│   ├── meta-ads.ts       # Meta Marketing API client (campaigns/ad sets/creatives/ads)
│   └── types.ts          # Shared TypeScript interfaces
├── dist/                 # Compiled JS output (git-ignored)
├── package.json
├── tsconfig.json
├── .gitignore
└── CLAUDE.md             # This file
```

---

## Architecture

```
User Task
    │
    ▼
Orchestrator Agent
    │  calls dispatch_tasks tool
    ▼
┌──────────────────────────────────┐
│  Promise.all (parallel workers)  │
│  ┌──────────┐  ┌──────────┐  …  │
│  │ Worker 1 │  │ Worker 2 │      │
│  └──────────┘  └──────────┘      │
└──────────────────────────────────┘
    │  all results collected
    ▼
Orchestrator Agent (synthesis pass)
    │
    ▼
Final Answer
```

### Key files

| File | Role |
|---|---|
| `src/orchestrator.ts` | Calls Claude to plan sub-tasks, fans out to workers via `Promise.all`, then asks Claude to synthesise results |
| `src/worker.ts` | Runs one focused Claude agent loop until it calls `report_result` |
| `src/meta-ads.ts` | Meta (Facebook/Instagram) Marketing API client — create/update campaigns, ad sets, creatives, ads; fetch insights |
| `src/types.ts` | `SubTask`, `WorkerResult`, `OrchestratorResult` |
| `src/index.ts` | Wires everything together with an example task |

---

## Development Workflow

### Prerequisites

- Node.js 20+
- `ANTHROPIC_API_KEY` environment variable set

### Setup

```bash
npm install
```

### Running

```bash
# Run with ts-node (no compile step)
ANTHROPIC_API_KEY=sk-... npm run dev

# Compile then run
npm run build
ANTHROPIC_API_KEY=sk-... npm start
```

### Type-checking

```bash
npm run typecheck
```

### Extending the system

- **Add worker tools:** Edit `WORKER_TOOLS` in `src/worker.ts`.
- **Change the model:** Update the `model` field in `client.messages.create` calls.
- **Cap concurrency:** Wrap `Promise.all` with a concurrency limiter (e.g. `p-limit`).
- **Custom task:** Edit `EXAMPLE_TASK` in `src/index.ts` or call `runOrchestrator` directly.

---

## Integrations

### Google Super MCP (optional)

Set `SMITHERY_API_KEY` to give workers access to Gmail, Drive, Calendar, Sheets, and more via the hosted [Google Super MCP server](https://smithery.ai/server/googlesuper). See `buildGoogleSuperMcpServer` in `src/worker.ts`.

### Meta Ads (optional)

Set `META_ACCESS_TOKEN` and `META_AD_ACCOUNT_ID` to give workers the `meta_ads_*` tools (`src/meta-ads.ts`) for creating and managing Facebook/Instagram ad campaigns via the Marketing API. Neither is required — when unset, the Meta Ads tools are simply omitted from the worker's toolset.

**One-time setup (done in Meta's dashboards, not in code):**

1. Create/verify a **Business** in [Meta Business Manager](https://business.facebook.com) and confirm the target ad account lives under it.
2. Create an app at [developers.facebook.com](https://developers.facebook.com), add the **Marketing API** product.
3. In Business Manager → Business Settings → **System Users**, create a system user, assign it to the ad account with `ads_management` permission, and **generate a token** for it. Meta may require Business Verification before granting live ad-spend access — this can take several days and is entirely on Meta's side.
4. Set env vars:
   - `META_ACCESS_TOKEN` — the system user token.
   - `META_AD_ACCOUNT_ID` — the ad account id (`act_...`, the `act_` prefix is added automatically if omitted).
   - `META_API_VERSION` — optional, defaults to `v21.0`.

**Safety guardrail:** every `meta_ads_*` tool that can create or activate a campaign/ad set/ad defaults to `status: "PAUSED"`. Setting `status: "ACTIVE"` (which starts spending real budget) is refused unless the tool call also passes `confirm_live_spend: true` — see `guardLiveSpend` in `src/meta-ads.ts`.

---

## Work In Progress: Meta Ads Integration (PR #6)

**Status as of this writing:** open, draft, mergeable, no CI configured, no review comments. Not yet merged.

- **Branch:** `claude/meta-api-ads-integration-4gjdeq`
- **PR:** [Peakingmomentum/claudemomo#6](https://github.com/Peakingmomentum/claudemomo/pull/6) — "Add Meta Marketing API integration for running ad campaigns"
- **What's done:** `src/meta-ads.ts` (Marketing API client) + `meta_ads_*` tools wired into `src/worker.ts`, `npm run typecheck` and `npm run build` both pass. See the "Meta Ads" section above for the full setup/usage docs — that content is already final, not draft.
- **What's still open (from the PR's test plan):**
  - [ ] End-to-end test against a real (test) ad account: `meta_ads_create_campaign` → `meta_ads_create_ad_set` → `meta_ads_create_creative` → `meta_ads_create_ad` → `meta_ads_get_insights`. Requires `META_ACCESS_TOKEN` + `META_AD_ACCOUNT_ID` for an actual Meta Business Manager system user (see setup steps above) — this can't be done without live credentials.
  - [ ] Confirm the `meta_ads_*` tools are absent from the worker's toolset when those env vars are unset.
  - The PR is still marked **draft** — mark it ready for review once the above is verified, or merge as-is if a human reviewer decides the guardrails are sufficient without live-account testing.
- **A background PR-watch loop (hourly check-in) was running against this PR but has been cancelled per user request (2026-07-29).** No automated check-in is currently scheduled. Whoever picks this up should manually check PR #6's status, CI, and review comments going forward, or set up a new watch if needed.

---

## Branch Strategy

- **Feature development:** Always work on a dedicated branch, never commit directly to `main`.
- **Branch naming:** `feature/<short-description>`, `fix/<issue-id>`, or `claude/<session-id>`.
- **Current AI branch:** `claude/claude-md-mm8oxmrnhgfem9m3-En1K1`

### Pushing

```bash
git push -u origin <branch-name>
```

If push fails due to a network error, retry up to 4 times with exponential backoff: 2 s, 4 s, 8 s, 16 s.

---

## AI Assistant Instructions

### General Principles

1. **Read before editing.** Always read a file before modifying it.
2. **Minimal changes.** Only change what is explicitly requested or clearly necessary.
3. **No speculative features.** Do not add abstractions, logging, or utilities for hypothetical needs.
4. **Security first.** Never introduce OWASP Top 10 vulnerabilities. Fix any noticed immediately.
5. **Confirm before destructive actions.** Force-push, file deletion, etc. — confirm first.

### File Operations

| Task | Preferred tool |
|---|---|
| Read a file | `Read` tool |
| Edit a file | `Edit` tool |
| Create a file | `Write` tool |
| Search files | `Glob` tool |
| Search content | `Grep` tool |

### Git Operations

- Check `git status` and `git diff` before committing.
- Stage specific files — never `git add -A` blindly.
- Never commit `.env` or credential files.
- Use HEREDOC format for commit messages:

```bash
git commit -m "$(cat <<'EOF'
Short summary line

Optional longer description.
EOF
)"
```

---

## Key Conventions

- **Language/runtime:** TypeScript, Node.js 20+, ESM (`"type": "module"`)
- **Module format:** `.js` extensions in import paths (TypeScript ESM requirement)
- **Package manager:** npm
- **Model:** `claude-sonnet-4-6` (update as newer models release)
- **API style:** Direct Anthropic SDK — no framework abstraction layer

---

## Updating This File

Keep CLAUDE.md current. Update it when:

- New top-level directories or major modules are added.
- Build, test, or run commands change.
- New conventions are adopted.
- Environment variables or external dependencies are introduced.
