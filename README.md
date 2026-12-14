# hwc-docs

Reliable Agent Skill + TypeScript CLI for discovering, searching, verifying, and scraping official Huawei Cloud documentation (`support.huaweicloud.com`).

## Why This Exists

AI agents frequently fail on Huawei Cloud documentation due to:
- **Hallucinated URLs** returning 404
- **HTTP `HEAD` (`curl -I`) returning 404** behind Huawei Cloud's Akamai/CloudWAF edge even on live pages
- **HTTP `403` on Node/Bun `fetch()`** for `/intl/` pages due to Akamai TLS fingerprinting
- **Opaque web-search redirect URLs** and noisy 80KB+ raw HTML pages

`hwc-docs` solves this deterministically by querying Huawei Cloud's official service catalog (184+ services), parsing each service's complete live Table of Contents (`v3_support_leftmenu_fragment.html`), fetching verified pages over `curl` GET with local disk caching, and converting articles into clean GitHub-Flavored Markdown with last-updated dates and automatic pre-2023 staleness warnings.

## Prerequisites

- [Bun](https://bun.sh/) (`>= 1.1`)
- `curl`

## Installation

### Claude Code

```bash
git clone https://github.com/araujoviana/hwc-docs-skill.git ~/.claude/skills/hwc-docs
cd ~/.claude/skills/hwc-docs && bun install
```

### Antigravity (`agy`)

```bash
git clone https://github.com/araujoviana/hwc-docs-skill.git ~/.gemini/config/skills/hwc-docs
cd ~/.gemini/config/skills/hwc-docs && bun install
```

### Both Claude Code and Antigravity (single source of truth)

```bash
git clone https://github.com/araujoviana/hwc-docs-skill.git ~/.gemini/config/skills/hwc-docs
cd ~/.gemini/config/skills/hwc-docs && bun install
ln -sfn ~/.gemini/config/skills/hwc-docs ~/.claude/skills/hwc-docs
```

## CLI Usage

```bash
# Resolve an official service code (supports aliases like k8s, kafka, redis, maas, dws)
bun run scripts/hwc-docs.ts services kafka

# List handbooks or search verified pages in a service's real TOC
bun run scripts/hwc-docs.ts toc cce "cluster types"
bun run scripts/hwc-docs.ts toc maas "API" --lang cn

# Read a verified page as clean GFM Markdown + last-updated date
bun run scripts/hwc-docs.ts read "https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html"

# Scrape multiple verified pages concurrently
bun run scripts/hwc-docs.ts batch "<url1>" "<url2>" --out-dir ./docs

# Verify URLs via GET (never HEAD)
bun run scripts/hwc-docs.ts verify "https://support.huaweicloud.com/intl/en-us/ecs/index.html"
```

Supported locales via `--lang`: `en` (intl English, default), `cn` (China mainland Chinese, fastest updates), `zh` (intl Chinese), `pt` (intl Brazilian Portuguese).

## Behaviour to Know

- Merged table cells are repeated in every row and column they cover, so values stay under the right header.
- Questions about limits list the service's main limits page first. Regional manuals are labelled and ranked lower unless the query names the region.
- Unknown services, and URLs outside `support.huaweicloud.com`, return an error and a non-zero exit code.

## Tests

```bash
bun test          # Offline unit tests
bun run smoke     # Live integration test across 27 Huawei Cloud services
```
