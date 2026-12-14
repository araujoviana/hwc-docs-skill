---
name: hwc-docs
description: Use when looking up, scraping, verifying, or citing official Huawei Cloud (HWC) documentation, service limits, quotas, API references, or product guides on support.huaweicloud.com, especially when doc URLs return 404 or 403, web search gives redirect links, or exact verified citations and last-updated dates are needed.
---

# Huawei Cloud Documentation Reader (hwc-docs)

## Overview

Never guess `support.huaweicloud.com` URLs or cite Huawei Cloud limits from memory. Use the bundled TypeScript CLI (`hwc-docs.ts`) to resolve official service codes, search each service's live Table of Contents (`v3_support_leftmenu_fragment.html`), and extract clean GitHub-Flavored Markdown with verified HTTP status and last-updated dates.

**Companion skill:** Combine with `hwc-solutions-architect` for architecture decisions, competitive comparisons, and proposals.

## When to Use

- Looking up HWC service limits, quotas, flavors, cluster scales, networking, or API specs
- Verifying that a `support.huaweicloud.com` URL is live (not 404 or soft-404) before citing
- Scraping one or multiple official HWC doc pages into clean Markdown
- Checking China mainland docs (`--lang cn`) when English docs are thin or missing a new service (e.g., MaaS)

**Do NOT use for:** JS-rendered SPAs such as the HWC price calculator (`pricing/calculator.html`) or Terraform Registry (`registry.terraform.io`). Use `hwc-calculator` MCP or `terraform` MCP instead.

## CLI Usage

Invoke via Bun using `scripts/hwc-docs.ts` inside this skill's directory (typically `~/.gemini/config/skills/hwc-docs` or `~/.claude/skills/hwc-docs`). Cached reads in `/tmp/hwc-docs-cache` work offline; cache misses need network. Run `--help` for all flags:

```bash
CLI=<skill-dir>/scripts/hwc-docs.ts
bun run "$CLI" --help
```

### Standard Workflow

1. **Resolve service code** (supports acronyms and AWS/OSS aliases like `k8s`, `kafka`, `redis`, `maas`, `dws`):
   ```bash
   bun run "$CLI" services kafka
   ```
2. **Search the service's real TOC** for verified URLs (omit query to list handbooks):
   ```bash
   bun run "$CLI" toc cce "cluster types"
   bun run "$CLI" toc maas "API" --lang cn
   ```
3. **Read verified page(s) as Markdown** (use `batch` in one call when reading 2+ URLs):
   ```bash
   bun run "$CLI" read "https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html"
   bun run "$CLI" batch "<url1>" "<url2>" [--out-dir ./docs]
   ```
4. **Verify documentation URLs** you got elsewhere before citing (other sites are rejected):
   ```bash
   bun run "$CLI" verify "https://support.huaweicloud.com/intl/en-us/ecs/index.html"
   ```

### Before Citing a Number

Search matches page titles and paths, not page text, so the top hit can be a plausible page that does not answer the question.

- **Limits and quotas:** start with the hit tagged `[MAIN LIMITS PAGE]` (usually "Notes and Constraints"). Subject-specific limits may be in a specifications page instead.
- **Region:** a hit tagged `[REGIONAL MANUAL: ...]` applies to that region and is often older. Use it only if the customer is in that region, or say so in the citation.
- **Product and engine:** check which product, engine or edition the table is for. The RDS connections FAQ, for example, lists default values for MySQL only.
- **Not found:** if no page states the value, say that. Account quotas often appear only in the console.
- **Date:** give the URL and `Last Updated` date with the number.

In tables, a value that was one merged cell on the site is repeated in every row or column it covers.

## Quick Reference

| Task | Command |
|---|---|
| Find service code | `bun run "$CLI" services <keyword>` |
| List handbooks | `bun run "$CLI" toc <service>` |
| Find exact page URL | `bun run "$CLI" toc <service> "<keywords>"` |
| Read page | `bun run "$CLI" read "<url>" [--section "<heading>"] [--links]` |
| Scrape multiple pages | `bun run "$CLI" batch "<url1>" "<url2>" [--out-dir ./dir]` |
| Verify URLs | `bun run "$CLI" verify "<url1>" ["<url2>"]` |
| Switch locale | Add `--lang cn` (mainland ZH), `--lang pt`, or `--lang zh` |

## Common Mistakes and Red Flags

- **Running `curl -I` (HTTP HEAD) on `support.huaweicloud.com`:** Akamai/CloudWAF returns HTTP 404 to `HEAD` on valid pages. Always use `hwc-docs verify` or `GET`.
- **Using raw Node/Bun `fetch()` on `/intl/` URLs:** Akamai returns HTTP 403 to non-curl TLS fingerprints. `hwc-docs.ts` handles this automatically via `curl` GET.
- **Guessing URLs:** Always pull exact URLs from `toc <service> "<query>"`.
- **Ignoring dates:** Check `Last Updated` in `read` output and flag pre-2023 docs explicitly.
- **Using Playwright MCP for HWC docs:** Unnecessary; `support.huaweicloud.com` serves static HTML directly.
