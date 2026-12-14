#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readArticle, verifyUrl } from "./lib/article.ts";
import {
  loadCatalog,
  resolveServiceCode,
  searchServices,
} from "./lib/catalog.ts";
import { clearCache } from "./lib/client.ts";
import { loadToc, searchToc, summarizeHandbooks } from "./lib/toc.ts";
import type { ArticleResult, Locale } from "./lib/types.ts";

const HELP_TEXT = `hwc-docs — Reliable CLI for official Huawei Cloud documentation (support.huaweicloud.com)

USAGE:
  bun run scripts/hwc-docs.ts <command> [args] [options]

COMMANDS:
  services [query]              List or search official HWC services (184+ services, alias-aware)
  toc <service> [query]         List handbooks or search verified pages in a service's real TOC
  search <service> <query>      Alias for "toc <service> <query>" (supports comma-separated services)
  read <url>                    Fetch & convert a verified doc page to clean GFM Markdown + date
  verify <url> [url2...]        Verify URLs via GET (never HEAD) and report status, title, date
  batch <url1> [url2...]        Fetch multiple verified pages concurrently (optional --out-dir)
  clear-cache                   Clear local disk cache (/tmp/hwc-docs-cache)

OPTIONS:
  --lang <en|cn|zh|pt>          Locale: en (intl EN, default), cn (China mainland ZH, fastest updates),
                                zh (intl ZH), pt (intl PT-BR)
  --handbook <filter>           Filter TOC results by handbook code or name (e.g. usermanual, api, faq)
  --limit <n>                   Max results to show (default: 15)
  --section <heading>           Extract only the matching Markdown section from "read"
  --max-chars <n>               Max Markdown chars for "read" (default: 30000; 0 = unlimited)
  --links                       Include internal support.huaweicloud.com cross-links in "read"
  --out-dir <dir>               Save batch results as Markdown files into <dir>
  --concurrency <n>             Max concurrent fetches for "batch" (default: 4)
  --no-cache                    Bypass local disk cache
  --json                        Output machine-readable JSON
  -h, --help                    Show this help message

EXAMPLES:
  bun run scripts/hwc-docs.ts services kafka
  bun run scripts/hwc-docs.ts toc cce "cluster scale"
  bun run scripts/hwc-docs.ts toc maas "OpenAI" --lang en
  bun run scripts/hwc-docs.ts toc maas "API" --lang cn
  bun run scripts/hwc-docs.ts read "https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html"
  bun run scripts/hwc-docs.ts verify "https://support.huaweicloud.com/intl/en-us/ecs/index.html"
`;

function parseLocale(raw?: string): Locale {
  const val = (raw || "en").toLowerCase();
  if (val === "en" || val === "en-us") return "en";
  if (val === "cn" || val === "zh-cn-mainland") return "cn";
  if (val === "zh" || val === "zh-cn") return "zh";
  if (val === "pt" || val === "pt-br") return "pt";
  throw new Error(`Invalid --lang "${raw}". Use one of: en, cn, zh, pt.`);
}

function formatArticleMarkdown(article: ArticleResult, showLinks: boolean): string {
  const lines: string[] = [];
  lines.push(`# ${article.title}`);
  lines.push("");
  lines.push(`- **URL:** ${article.canonicalUrl}`);
  lines.push(`- **Status:** HTTP ${article.status}`);
  if (article.updatedAt) {
    const staleTag = article.isStale
      ? " **[WARNING: PRE-2023 STALE DOC — verify currency]**"
      : "";
    lines.push(`- **Last Updated:** ${article.updatedAt}${staleTag}`);
  } else {
    lines.push(`- **Last Updated:** Not specified on page`);
  }
  if (article.breadcrumbs.length > 0) {
    lines.push(`- **Path:** ${article.breadcrumbs.join(" > ")}`);
  }
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(article.markdown);

  if (showLinks && article.links.length > 0) {
    lines.push("");
    lines.push("---");
    lines.push("");
    lines.push("## Internal Documentation Links");
    for (const link of article.links) {
      lines.push(`- [${link.text}](${link.url})`);
    }
  }
  return lines.join("\n");
}

function sanitizeFilename(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "doc"
  );
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const runners = Array.from(
    { length: Math.min(Math.max(1, concurrency), items.length) },
    () => next(),
  );
  await Promise.all(runners);
  return results;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      lang: { type: "string", default: "en" },
      handbook: { type: "string" },
      limit: { type: "string", default: "15" },
      section: { type: "string" },
      "max-chars": { type: "string", default: "30000" },
      links: { type: "boolean", default: false },
      "out-dir": { type: "string" },
      concurrency: { type: "string", default: "4" },
      "no-cache": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log(HELP_TEXT);
    return;
  }

  const command = positionals[0].toLowerCase();
  const locale = parseLocale(values.lang);
  const limit = Number(values.limit) || 15;
  const maxChars = Number(values["max-chars"]);
  const noCache = Boolean(values["no-cache"]);
  const asJson = Boolean(values.json);

  switch (command) {
    case "clear-cache": {
      await clearCache();
      console.log("Cache cleared.");
      return;
    }

    case "services": {
      const query = positionals.slice(1).join(" ");
      const catalog = await loadCatalog(locale, { noCache });
      const results = query
        ? searchServices(catalog, query, limit)
        : catalog.slice(0, limit);

      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      if (results.length === 0) {
        console.log(`No Huawei Cloud services found matching "${query}" (lang=${locale}).`);
        return;
      }

      console.log(
        `Found ${results.length} service(s) (total catalog: ${catalog.length}, lang=${locale}):\n`,
      );
      console.log("| Code | Service | Category | Index URL |");
      console.log("|---|---|---|---|");
      for (const s of results) {
        console.log(`| \`${s.code}\` | ${s.title} | ${s.category} | ${s.uri} |`);
      }
      return;
    }

    case "toc":
    case "search": {
      const serviceArg = positionals[1];
      if (!serviceArg) {
        throw new Error(`Usage: hwc-docs ${command} <service[,service2]> [query]`);
      }
      const query = positionals.slice(2).join(" ");
      const catalog = await loadCatalog(locale, { noCache });
      const serviceInputs = serviceArg
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const allMatches: Array<{
        serviceCode: string;
        title: string;
        url: string;
        handbookCode: string;
        handbookName: string;
        breadcrumbs: string[];
        region?: string;
        isLimitsPage?: boolean;
      }> = [];

      for (const svcInput of serviceInputs) {
        const resolved = resolveServiceCode(catalog, svcInput);
        if (resolved.service && resolved.code !== svcInput.toLowerCase()) {
          console.error(
            `Note: "${svcInput}" resolved to ${resolved.code} (${resolved.service.title}).`,
          );
        }
        const { entries } = await loadToc(resolved.code, locale, { noCache });

        if (!query && !values.handbook && serviceInputs.length === 1) {
          const summaries = summarizeHandbooks(entries);
          if (asJson) {
            console.log(
              JSON.stringify(
                {
                  serviceCode: resolved.code,
                  serviceTitle: resolved.service?.title || resolved.code,
                  locale,
                  totalPages: entries.length,
                  handbooks: summaries,
                },
                null,
                2,
              ),
            );
            return;
          }

          console.log(
            `# ${resolved.service?.title || resolved.code.toUpperCase()} (\`${resolved.code}\`, lang=${locale}) — ${entries.length} verified pages\n`,
          );
          console.log("| Handbook | Code | Pages | First URL |");
          console.log("|---|---|---:|---|");
          for (const h of summaries) {
            console.log(
              `| ${h.handbookName} | \`${h.handbookCode}\` | ${h.pageCount} | ${h.firstUrl} |`,
            );
          }
          console.log(
            `\nTip: Run \`toc ${resolved.code} "<keywords>"\` or \`--handbook <code>\` to find exact page URLs.`,
          );
          return;
        }

        const hits = searchToc(entries, query, {
          handbook: values.handbook,
          limit,
        });
        for (const h of hits) {
          allMatches.push({
            serviceCode: resolved.code,
            title: h.title,
            url: h.url,
            handbookCode: h.handbookCode,
            handbookName: h.handbookName,
            breadcrumbs: h.breadcrumbs,
            region: h.region,
            isLimitsPage: h.isLimitsPage,
          });
        }
      }

      const trimmed = allMatches.slice(0, limit);
      if (asJson) {
        console.log(JSON.stringify(trimmed, null, 2));
        return;
      }

      if (trimmed.length === 0) {
        console.log(
          `No TOC pages matched "${query}" in ${serviceArg} (lang=${locale}). Try broader keywords or --lang cn.`,
        );
        return;
      }

      console.log(
        `Top ${trimmed.length} verified page(s) for "${query || values.handbook}" in ${serviceArg} (lang=${locale}):\n`,
      );
      for (const m of trimmed) {
        const tag = m.region
          ? ` [REGIONAL MANUAL: ${m.region}, limits may differ]`
          : m.isLimitsPage
            ? " [MAIN LIMITS PAGE]"
            : "";
        console.log(`- **${m.title}**${tag}`);
        console.log(`  - Path: ${m.breadcrumbs.join(" > ")}`);
        console.log(`  - URL: ${m.url}`);
      }
      return;
    }

    case "read": {
      const url = positionals[1];
      if (!url) {
        throw new Error("Usage: hwc-docs read <url>");
      }
      const article = await readArticle(url, {
        noCache,
        section: values.section,
        maxChars: Number.isNaN(maxChars) ? 30_000 : maxChars,
      });

      if (asJson) {
        console.log(JSON.stringify(article, null, 2));
        return;
      }

      console.log(formatArticleMarkdown(article, Boolean(values.links)));
      return;
    }

    case "verify": {
      const urls = positionals.slice(1);
      if (urls.length === 0) {
        throw new Error("Usage: hwc-docs verify <url> [url2...]");
      }
      const results = await runWithConcurrency(urls, 4, (u) =>
        verifyUrl(u, { noCache }),
      );

      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      for (const r of results) {
        if (r.ok) {
          const stale = r.isStale ? " [STALE <2023]" : "";
          console.log(
            `OK (HTTP ${r.status}) | ${r.title || "Untitled"} | Updated: ${r.updatedAt || "N/A"}${stale}\n  ${r.finalUrl}`,
          );
        } else {
          console.log(
            `FAIL (HTTP ${r.status}) | ${r.reason || "Unknown error"}\n  ${r.url}`,
          );
        }
      }
      if (results.some((r) => !r.ok)) {
        process.exitCode = 1;
      }
      return;
    }

    case "batch": {
      const urls = positionals.slice(1);
      if (urls.length === 0) {
        throw new Error("Usage: hwc-docs batch <url1> [url2...] [--out-dir dir]");
      }
      const concurrency = Number(values.concurrency) || 4;
      const outDir = values["out-dir"];
      if (outDir) {
        await mkdir(outDir, { recursive: true });
      }

      const results = await runWithConcurrency(urls, concurrency, async (u) => {
        try {
          const article = await readArticle(u, {
            noCache,
            section: values.section,
            maxChars: Number.isNaN(maxChars) ? 30_000 : maxChars,
          });
          return { ok: true as const, url: u, article };
        } catch (err) {
          return {
            ok: false as const,
            url: u,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      });

      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      if (outDir) {
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          if (r.ok) {
            const filename = `${String(i + 1).padStart(2, "0")}-${sanitizeFilename(r.article.title)}.md`;
            const target = join(outDir, filename);
            await writeFile(
              target,
              formatArticleMarkdown(r.article, Boolean(values.links)),
              "utf8",
            );
            console.log(`SAVED: ${target} (${r.article.totalChars} chars)`);
          } else {
            console.error(`ERROR: ${r.url} — ${r.error}`);
          }
        }
        return;
      }

      for (const r of results) {
        if (r.ok) {
          console.log(formatArticleMarkdown(r.article, Boolean(values.links)));
          console.log("\n========================================\n");
        } else {
          console.error(`ERROR fetching ${r.url}: ${r.error}`);
        }
      }
      return;
    }

    default:
      throw new Error(
        `Unknown command "${command}". Run with --help to see available commands.`,
      );
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
