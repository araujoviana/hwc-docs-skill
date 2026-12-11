import * as cheerio from "cheerio";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { DEFAULT_ARTICLE_TTL_MS, fetchText } from "./client.ts";
import type {
  ArticleLink,
  ArticleResult,
  FetchOptions,
  Locale,
  VerifyResult,
} from "./types.ts";

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
  });
  td.use(gfm);

  // Preserve fenced code blocks cleanly even when wrapped in HWC divs/spans.
  td.addRule("hwcCodeBlock", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const text = (node.textContent || "").replace(/\r\n/g, "\n").trimEnd();
      return `\n\n\`\`\`\n${text}\n\`\`\`\n\n`;
    },
  });

  return td;
}

function resolveHref(raw: string | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("mailto:")
  ) {
    return null;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

export function detectLocaleFromUrl(url: string): Locale {
  if (url.includes("/intl/pt-br/")) return "pt";
  if (url.includes("/intl/zh-cn/")) return "zh";
  if (url.includes("/intl/en-us/")) return "en";
  if (url.includes("support.huaweicloud.com/") && !url.includes("/intl/")) {
    return "cn";
  }
  return "en";
}

function parseUpdatedYear(updatedAt: string | null): number | null {
  if (!updatedAt) return null;
  const match = updatedAt.match(/\b(20\d{2})\b/);
  return match ? Number(match[1]) : null;
}

export function isSoft404(html: string, title: string): boolean {
  const lowerTitle = title.toLowerCase();
  if (
    lowerTitle.includes("404") ||
    lowerTitle.includes("page not found") ||
    lowerTitle.includes("页面不存在")
  ) {
    return true;
  }
  if (
    !html.includes("articleBoxWithoutHead") &&
    !html.includes("help-center-document") &&
    (html.includes("404 Not Found") || html.includes("error-404"))
  ) {
    return true;
  }
  return false;
}

export function extractSection(markdown: string, sectionQuery: string): string {
  const q = sectionQuery.trim().toLowerCase();
  if (!q) return markdown;

  const lines = markdown.split("\n");
  let startIdx = -1;
  let startLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.+)$/);
    if (m && m[2].toLowerCase().includes(q)) {
      startIdx = i;
      startLevel = m[1].length;
      break;
    }
  }

  if (startIdx === -1) {
    return `Section matching "${sectionQuery}" not found in this document.\n\nAvailable headings:\n${lines
      .filter((l) => /^#{1,6}\s+/.test(l))
      .join("\n")}`;
  }

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+/);
    if (m && m[1].length <= startLevel) {
      endIdx = i;
      break;
    }
  }

  return lines.slice(startIdx, endIdx).join("\n").trim();
}

export function parseArticleHtml(
  html: string,
  url: string,
  status = 200,
  options: { section?: string; maxChars?: number } = {},
): ArticleResult {
  const $ = cheerio.load(html);

  const canonicalUrl =
    $('link[rel="canonical"]').attr("href")?.trim() || url;

  const title =
    $("h1.topicTitle-h1").first().text().replace(/\s+/g, " ").trim() ||
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    $("title").first().text().replace(/\s+/g, " ").trim() ||
    "Untitled";

  if (isSoft404(html, title)) {
    throw new Error(
      `Soft 404 or missing document content at ${url} (title: "${title}")`,
    );
  }

  const updatedAt =
    $(".updateTime .updateInfo").first().text().replace(/\s+/g, " ").trim() ||
    $("time[datetime]").first().attr("datetime")?.trim() ||
    null;

  const updatedYear = parseUpdatedYear(updatedAt);
  const isStale = updatedYear !== null && updatedYear < 2023;

  const breadcrumbs: string[] = [];
  $(".crumbs a, .crumbs span, .breadcrumb a, .breadcrumb span").each((_, el) => {
    const t = $(el).text().replace(/\s+/g, " ").trim();
    if (t && t !== ">" && t !== "/" && !breadcrumbs.includes(t)) {
      breadcrumbs.push(t);
    }
  });

  // Pick the primary content container.
  let $content = $("#articleBoxWithoutHead").first();
  if ($content.length === 0) {
    $content = $(".help-center-document").first();
  }
  if ($content.length === 0) {
    $content = $("main, article, body").first();
  }

  // Clone into an isolated fragment so mutations are clean.
  const $clean = cheerio.load(`<div id="__root">${$content.html() || ""}</div>`);
  const $root = $clean("#__root");

  // Strip noise elements.
  $root
    .find(
      "script, style, noscript, iframe, .updateTime, .help-detail-feedback, .doc-bottom-feedback, .relevant-content, .help-view-share, .share-content, .help-view-pdf, .copy-btn, .code-copy, .copied, .copy-tip, .doc-tips, #helpAdDiv",
    )
    .remove();

  // Remove duplicate H1 inside body if we render title in header.
  $root.find("h1.topicTitle-h1").first().remove();

  // Resolve all links and collect internal doc cross-links.
  const links: ArticleLink[] = [];
  const seenLinks = new Set<string>();
  $root.find("a[href]").each((_, a) => {
    const $a = $clean(a);
    const resolved = resolveHref($a.attr("href"), canonicalUrl);
    if (!resolved) {
      $a.removeAttr("href");
      return;
    }
    $a.attr("href", resolved);
    const text = $a.text().replace(/\s+/g, " ").trim();
    if (
      text &&
      resolved.includes("support.huaweicloud.com") &&
      !seenLinks.has(resolved)
    ) {
      seenLinks.add(resolved);
      links.push({ text, url: resolved });
    }
  });

  // Convert HWC note/caution/notice boxes into clean blockquotes.
  $root
    .find(".note, .notice, .caution, .warning, .danger")
    .each((_, el) => {
      const $el = $clean(el);
      if ($el.closest("blockquote").length > 0) return;
      const inner = $el.html() || "";
      $el.replaceWith(`<blockquote>${inner}</blockquote>`);
    });

  // Normalize table cells so multiline <p>, <div>, or <pre> inside <td>/<th> doesn't break GFM tables.
  $root.find("td, th").each((_, cell) => {
    const $cell = $clean(cell);
    $cell.find("pre").each((__, pre) => {
      const $pre = $clean(pre);
      const codeText = $pre.text().replace(/\s+/g, " ").trim();
      $pre.replaceWith(`<code>${codeText}</code>`);
    });
    $cell.find("p, div").each((__, block) => {
      const $b = $clean(block);
      $b.replaceWith(`${$b.html() || ""}<br>`);
    });
    const normalized = ($cell.html() || "")
      .replace(/(<br\s*\/?>\s*)+$/gi, "")
      .replace(/\s*\n\s*/g, " ")
      .trim();
    $cell.html(normalized);
  });

  const td = createTurndown();
  let markdown = td
    .turndown($root.html() || "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (options.section) {
    markdown = extractSection(markdown, options.section);
  }

  const totalChars = markdown.length;
  const maxChars = options.maxChars ?? 30_000;
  let truncated = false;
  if (maxChars > 0 && markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars).trimEnd()}\n\n...[truncated: ${totalChars - maxChars} more chars; use --section "<heading>" or --max-chars ${totalChars} to read more]`;
    truncated = true;
  }

  return {
    url,
    canonicalUrl,
    status,
    title,
    updatedAt,
    updatedYear,
    isStale,
    breadcrumbs,
    markdown,
    totalChars,
    truncated,
    links,
  };
}

export async function readArticle(
  url: string,
  options: FetchOptions & { section?: string; maxChars?: number } = {},
): Promise<ArticleResult> {
  const locale = detectLocaleFromUrl(url);
  const res = await fetchText(url, locale, {
    ttlMs: DEFAULT_ARTICLE_TTL_MS,
    ...options,
  });

  if (res.status !== 200) {
    throw new Error(
      `HTTP ${res.status} fetching ${url}. Do not guess Huawei Cloud doc URLs — use "toc <service> <query>" to get verified URLs.`,
    );
  }

  return parseArticleHtml(res.body, res.finalUrl, res.status, {
    section: options.section,
    maxChars: options.maxChars,
  });
}

export async function verifyUrl(
  url: string,
  options: FetchOptions = {},
): Promise<VerifyResult> {
  const locale = detectLocaleFromUrl(url);
  try {
    const res = await fetchText(url, locale, {
      ttlMs: DEFAULT_ARTICLE_TTL_MS,
      ...options,
    });
    if (res.status !== 200) {
      return {
        url,
        finalUrl: res.finalUrl,
        status: res.status,
        ok: false,
        reason: `HTTP ${res.status}`,
      };
    }

    const $ = cheerio.load(res.body);
    const title =
      $("h1.topicTitle-h1").first().text().replace(/\s+/g, " ").trim() ||
      $("title").first().text().replace(/\s+/g, " ").trim();

    if (isSoft404(res.body, title)) {
      return {
        url,
        finalUrl: res.finalUrl,
        status: res.status,
        ok: false,
        reason: `Soft 404 (title: "${title}")`,
        title,
      };
    }

    const hasDocContent =
      $("#articleBoxWithoutHead").length > 0 ||
      $(".help-center-document").length > 0 ||
      $(".side-nav").length > 0;

    if (!hasDocContent && res.body.length < 15_000) {
      return {
        url,
        finalUrl: res.finalUrl,
        status: res.status,
        ok: false,
        reason: "Possible JS-rendered SPA shell or empty page",
        title,
      };
    }

    const updatedAt =
      $(".updateTime .updateInfo").first().text().replace(/\s+/g, " ").trim() ||
      $("time[datetime]").first().attr("datetime")?.trim() ||
      null;
    const year = parseUpdatedYear(updatedAt);

    return {
      url,
      finalUrl: res.finalUrl,
      status: res.status,
      ok: true,
      title,
      updatedAt,
      isStale: year !== null && year < 2023,
    };
  } catch (err) {
    return {
      url,
      finalUrl: url,
      status: 0,
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
