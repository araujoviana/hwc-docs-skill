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

// Regional copies carry the region in the handbook segment: /ae-ad-1-usermanual-kafka/...
const REGION_SEGMENT = /^([a-z]+(?:-[a-z]+)+-\d+)-/i;
const LIMITS_WORD = /constraint|restriction|limitation|quota|restriç|limitaç|cota|约束|限制|配额/i;
// The whole title must be generic: "Command Restrictions" is about commands, not service limits.
const GENERIC_TITLE =
  /^(?:(?:notes|usage|service|description|constraints?|restrictions?|limitations?|quotas?|and|observações|notas|uso|serviço|restrições|limitações|cotas?|e|de|do)(?:\s+|$))+$|^(?:使用|服务|配额|约束|限制|说明|条件|与|和|及)+$/i;
const LIMITS_QUERY =
  /(?<![a-z])(?:max|maximum|min|minimum|largest|limits?|limitations?|quotas?|constraints?|restrictions?|limites?|cotas?)(?![a-z])|m[áa]xim|m[íi]nim|restriç|limitaç|约束|限制|配额|最大|最小|上限/i;
const REGION_QUERY: Array<[RegExp, string]> = [
  [/abu\s*dhabi/i, "ae-ad"],
  [/kuala\s*lumpur/i, "my-kualalumpur"],
  [/ankara/i, "tr-central"],
  [/\bally\b/i, "ally"],
];
const STOPWORDS = new Set(["the", "an", "of", "for", "to", "in", "on", "is", "per", "and", "de", "do", "da", "por", "um"]);
const MAX_LIMITS_PAGES = 2;

function handbookSegment(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return (parts[0] === "intl" ? parts[2] : parts[0]) ?? "";
  } catch {
    return "";
  }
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
        const segment = handbookSegment(url);
        const region = segment.match(REGION_SEGMENT)?.[1];
        if (region) entry.region = region;
        if (segment.startsWith("productdesc-") && LIMITS_WORD.test(title) && GENERIC_TITLE.test(title)) {
          entry.isLimitsPage = true;
        }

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
  if (!/^[a-z0-9_-]+$/i.test(serviceCode)) {
    throw new Error(
      `No Huawei Cloud service matches "${serviceCode}". Run "services <query>" to find the official service code.`,
    );
  }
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
  // Huawei Cloud answers HTTP 200 with an empty menu for service codes that do not exist.
  if (entries.length === 0) {
    throw new Error(
      `Service "${serviceCode}" has no documentation in ${locale}. Run "services <query>" to find the official service code.`,
    );
  }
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

  const allTokens = q.split(/[\s/_,.-]+/).filter((t) => t.length >= 2);
  const meaningful = allTokens.filter((t) => !STOPWORDS.has(t));
  const tokens = meaningful.length > 0 ? meaningful : allTokens;
  const wantedRegion = REGION_QUERY.find(([re]) => re.test(q))?.[1];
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

      // Regional copies can be older and describe other limits, so the main manual comes first
      // unless the query names that region.
      if (score > 0) {
        if (wantedRegion && entry.region?.startsWith(wantedRegion)) score += 300;
        else if (!entry.region) score += Math.min(entry.level, 5);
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

  // A regional page still beats main-manual pages that match fewer of the words asked for.
  const bestMainMatch = Math.max(
    0,
    ...scored.filter((i) => !i.entry.region).map((i) => i.matchedTokens),
  );
  for (const item of scored) {
    const requested = wantedRegion && item.entry.region?.startsWith(wantedRegion);
    if (item.entry.region && !requested && item.matchedTokens <= bestMainMatch) item.score *= 0.5;
  }
  scored.sort((a, b) => b.score - a.score);

  const ranked = scored.map((item) => item.entry);
  if (!LIMITS_QUERY.test(q) || wantedRegion) return ranked.slice(0, limit);

  // Limits often live in a table on a page whose title does not mention the subject,
  // so title search alone cannot find them.
  const limitsPages = [
    ...ranked.filter((e) => e.isLimitsPage),
    ...pool.filter((e) => e.isLimitsPage && !ranked.includes(e)),
  ].slice(0, MAX_LIMITS_PAGES);
  return [...limitsPages, ...ranked.filter((e) => !limitsPages.includes(e))].slice(0, limit);
}
