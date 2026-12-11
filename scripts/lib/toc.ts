import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import { DEFAULT_TOC_TTL_MS, fetchText, getBasePath } from "./client.ts";
import type {
  FetchOptions,
  HandbookSummary,
  Locale,
  TocEntry,
} from "./types.ts";

export function getTocUrl(serviceCode: string, locale: Locale): string {
  const base = getBasePath(locale);
  return `${base}/${serviceCode.toLowerCase()}/v3_support_leftmenu_fragment.html`;
}

function normalizeUrl(raw: string | undefined, locale: Locale): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("javascript:") || trimmed === "#") {
    return null;
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    return `https://support.huaweicloud.com${trimmed}`;
  }
  return `${getBasePath(locale)}/${trimmed}`;
}

export function parseTocHtml(html: string, locale: Locale): TocEntry[] {
  const $ = cheerio.load(html);
  const entries: TocEntry[] = [];
  const seen = new Map<string, number>();

  function walkList(
    ul: cheerio.Cheerio<AnyNode>,
    ancestors: string[],
    handbookName: string,
    handbookCode: string,
  ): void {
    ul.children("li").each((_, li) => {
      const $li = $(li);
      const $a = $li.children("a").first();
      const title = $a.text().replace(/\s+/g, " ").trim();
      const rawHref = $a.attr("href");
      const rawPHref = $a.attr("p-href");
      const url = normalizeUrl(rawHref, locale) || normalizeUrl(rawPHref, locale);
      const itemHandbookCode =
        ($a.attr("data-handbookcode") || handbookCode || "").trim();

      const level = ancestors.length + 1;
      const currentHandbookName = level === 1 ? title || handbookName : handbookName;
      const currentBreadcrumbs = title ? [...ancestors, title] : ancestors;

      if (title && url) {
        const entry: TocEntry = {
          title,
          url,
          handbookCode: itemHandbookCode,
          handbookName: currentHandbookName,
          level,
          breadcrumbs: currentBreadcrumbs,
        };

        const existingIdx = seen.get(url);
        if (existingIdx === undefined) {
          seen.set(url, entries.length);
          entries.push(entry);
        } else if (
          entry.breadcrumbs.length > entries[existingIdx].breadcrumbs.length
        ) {
          // Prefer the deeper, more specific leaf node over a parent folder pointing to the same first page.
          entries[existingIdx] = entry;
        }
      }

      const $childUls = $li.children("ul");
      if ($childUls.length > 0) {
        $childUls.each((__, childUl) => {
          walkList(
            $(childUl),
            currentBreadcrumbs,
            currentHandbookName,
            itemHandbookCode,
          );
        });
      }
    });
  }

  const $rootUls = $("ul.side-nav");
  if ($rootUls.length > 0) {
    $rootUls.each((_, ul) => walkList($(ul), [], "", ""));
  } else {
    $("ul")
      .first()
      .each((_, ul) => walkList($(ul), [], "", ""));
  }

  return entries;
}

export async function loadToc(
  serviceCode: string,
  locale: Locale = "en",
  options: FetchOptions = {},
): Promise<{ tocUrl: string; entries: TocEntry[]; fromCache: boolean }> {
  const tocUrl = getTocUrl(serviceCode, locale);
  const res = await fetchText(tocUrl, locale, {
    ttlMs: DEFAULT_TOC_TTL_MS,
    timeoutMs: 45_000,
    ...options,
  });

  if (res.status !== 200) {
    throw new Error(
      `TOC not found for service "${serviceCode}" (${locale}): HTTP ${res.status} at ${tocUrl}. Run "services <query>" to verify the official service code.`,
    );
  }

  const entries = parseTocHtml(res.body, locale);
  return { tocUrl, entries, fromCache: res.fromCache };
}

export function summarizeHandbooks(entries: TocEntry[]): HandbookSummary[] {
  const map = new Map<string, HandbookSummary>();
  for (const e of entries) {
    const key = e.handbookCode || e.handbookName || "general";
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        handbookCode: e.handbookCode || key,
        handbookName: e.handbookName || key,
        pageCount: 1,
        firstUrl: e.url,
      });
    } else {
      existing.pageCount += 1;
    }
  }
  return [...map.values()];
}

export function searchToc(
  entries: TocEntry[],
  query: string,
  options: { handbook?: string; limit?: number } = {},
): TocEntry[] {
  const { handbook, limit = 20 } = options;
  let pool = entries;

  if (handbook) {
    const hb = handbook.trim().toLowerCase();
    pool = pool.filter(
      (e) =>
        e.handbookCode.toLowerCase().includes(hb) ||
        e.handbookName.toLowerCase().includes(hb),
    );
  }

  const q = query.trim().toLowerCase();
  if (!q) {
    return pool.slice(0, limit);
  }

  const tokens = q.split(/[\s/_,.-]+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    return pool.slice(0, limit);
  }

  const scored = pool
    .map((entry) => {
      const title = entry.title.toLowerCase();
      const path = entry.breadcrumbs.join(" > ").toLowerCase();
      const hb = `${entry.handbookCode} ${entry.handbookName}`.toLowerCase();
      const url = entry.url.toLowerCase();

      let score = 0;
      if (title === q) score += 250;
      else if (title.includes(q)) score += 140;
      else if (path.includes(q)) score += 90;

      let matchedTokens = 0;
      for (const tok of tokens) {
        let hit = false;
        if (title.includes(tok)) {
          score += 45;
          hit = true;
        }
        if (path.includes(tok)) {
          score += 20;
          hit = true;
        }
        if (hb.includes(tok)) {
          score += 10;
          hit = true;
        }
        if (url.includes(tok)) {
          score += 8;
          hit = true;
        }
        if (hit) matchedTokens++;
      }

      // Strong bonus when ALL query tokens appear in the entry.
      if (matchedTokens === tokens.length && tokens.length > 1) {
        score += 80;
      }

      // Penalize secondary regional mirror handbooks ("More Documents > ... (Region)")
      // unless the user's query explicitly mentions a region.
      const isSecondaryMirror =
        entry.breadcrumbs[0]?.toLowerCase() === "more documents" ||
        /\([^)]*region\)/i.test(path);
      const queryMentionsRegion =
        /\b(region|abu\s*dhabi|kuala\s*lumpur|hong\s*kong|singapore|sao\s*paulo|mexico|chile|turkey|egypt|ireland|johannesburg|riyadh)\b/i.test(
          q,
        );

      if (score > 0) {
        if (isSecondaryMirror && !queryMentionsRegion) {
          score -= 40;
        } else {
          score += Math.min(entry.level, 5);
        }
      }

      return { entry, score, matchedTokens };
    })
    .filter((item) => item.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.matchedTokens - a.matchedTokens ||
        a.entry.title.length - b.entry.title.length,
    );

  return scored.slice(0, limit).map((item) => item.entry);
}
