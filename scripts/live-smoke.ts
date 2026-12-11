#!/usr/bin/env bun
import { readArticle } from "./lib/article.ts";
import { loadCatalog, resolveServiceCode } from "./lib/catalog.ts";
import { loadToc, searchToc } from "./lib/toc.ts";

const TEST_SERVICES = [
  { input: "ecs", query: "specifications" },
  { input: "cce", query: "cluster types" },
  { input: "cci", query: "overview" },
  { input: "functiongraph", query: "quotas" },
  { input: "obs", query: "bucket" },
  { input: "evs", query: "disk types" },
  { input: "cbr", query: "overview" },
  { input: "vpc", query: "quotas" },
  { input: "elb", query: "overview" },
  { input: "apig", query: "quotas" },
  { input: "cdn", query: "overview" },
  { input: "rds", query: "specifications" },
  { input: "gaussdb", query: "overview" },
  { input: "dws", query: "overview" },
  { input: "dds", query: "overview" },
  { input: "dcs", query: "specifications" },
  { input: "kafka", query: "specifications" },
  { input: "swr", query: "overview" },
  { input: "roma", query: "overview" },
  { input: "iam", query: "permissions" },
  { input: "cfw", query: "overview" },
  { input: "waf", query: "overview" },
  { input: "dew", query: "kms" },
  { input: "lts", query: "overview" },
  { input: "mrs", query: "overview" },
  { input: "dli", query: "overview" },
  { input: "maas", query: "OpenAI" },
];

interface SmokeResult {
  input: string;
  resolvedCode: string;
  tocPages: number;
  url: string;
  title: string;
  updatedAt: string;
  chars: number;
  ok: boolean;
  error?: string;
}

async function main() {
  const start = Date.now();
  const catalog = await loadCatalog("en");
  console.log(`Loaded official EN catalog: ${catalog.length} services\n`);

  const results: SmokeResult[] = [];
  const concurrency = 4;
  let cursor = 0;

  async function worker() {
    while (cursor < TEST_SERVICES.length) {
      const idx = cursor++;
      const item = TEST_SERVICES[idx];
      try {
        const resolved = resolveServiceCode(catalog, item.input);
        const { entries } = await loadToc(resolved.code, "en");
        if (entries.length === 0) {
          throw new Error("TOC parsed 0 entries");
        }
        const hits = searchToc(entries, item.query, { limit: 3 });
        const target = hits[0] || entries[0];
        const article = await readArticle(target.url, { maxChars: 10_000 });
        if (article.markdown.length < 50) {
          throw new Error(
            `Markdown too short (${article.markdown.length} chars) for ${target.url}`,
          );
        }
        results[idx] = {
          input: item.input,
          resolvedCode: resolved.code,
          tocPages: entries.length,
          url: article.canonicalUrl,
          title: article.title,
          updatedAt: article.updatedAt || "N/A",
          chars: article.totalChars,
          ok: true,
        };
      } catch (err) {
        results[idx] = {
          input: item.input,
          resolvedCode: item.input,
          tocPages: 0,
          url: "",
          title: "",
          updatedAt: "",
          chars: 0,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);

  console.log("| Input | Code | TOC Pages | Sample Article | Updated | Chars | Status |");
  console.log("|---|---|---:|---|---|---:|---|");
  for (const r of results) {
    const status = r.ok ? "PASS" : `FAIL: ${r.error}`;
    const shortTitle = r.title.slice(0, 42);
    console.log(
      `| \`${r.input}\` | \`${r.resolvedCode}\` | ${r.tocPages} | ${shortTitle} | ${r.updatedAt} | ${r.chars} | ${status} |`,
    );
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`\nSummary: ${passed}/${results.length} services passed in ${elapsed}s.`);

  if (failed.length > 0) {
    console.error("\nFailures:");
    for (const f of failed) {
      console.error(`- ${f.input}: ${f.error}`);
    }
    process.exit(1);
  }
}

main();
