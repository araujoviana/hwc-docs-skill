import * as cheerio from "cheerio";
import {
  DEFAULT_CATALOG_TTL_MS,
  fetchText,
  getBasePath,
} from "./client.ts";
import type { FetchOptions, Locale, ServiceEntry } from "./types.ts";

// Common HWC acronyms, product synonyms, and AWS/OSS equivalents -> official HWC service codes.
export const SERVICE_ALIASES: Record<string, string[]> = {
  k8s: ["cce", "cci"],
  kubernetes: ["cce", "cci"],
  container: ["cce", "cci", "swr"],
  serverless: ["functiongraph", "cci"],
  fg: ["functiongraph"],
  lambda: ["functiongraph"],
  s3: ["obs"],
  objectstorage: ["obs"],
  ec2: ["ecs"],
  vm: ["ecs"],
  ebs: ["evs"],
  disk: ["evs"],
  redis: ["dcs"],
  memcached: ["dcs"],
  cache: ["dcs"],
  kafka: ["dms", "kafka"],
  rabbitmq: ["dms", "rabbitmq"],
  rocketmq: ["dms", "rocketmq"],
  mq: ["dms"],
  elasticsearch: ["css"],
  opensearch: ["css"],
  es: ["css"],
  mongodb: ["dds"],
  mongo: ["dds"],
  redshift: ["dws"],
  warehouse: ["dws"],
  dataarts: ["dataartsstudio"],
  dgc: ["dataartsstudio"],
  kms: ["dew"],
  secrets: ["dew"],
  firewall: ["cfw", "waf"],
  llm: ["maas", "modelarts"],
  openai: ["maas"],
  pangu: ["pangulm", "maas"],
  registry: ["swr"],
  devops: ["codearts"],
  mysql: ["rds"],
  postgres: ["rds"],
  postgresql: ["rds"],
  sqlserver: ["rds"],
  opengauss: ["gaussdb"],
  gauss: ["gaussdb", "dws", "gaussdbfornosql"],
  nosql: ["gaussdbfornosql", "dds"],
  cassandra: ["gaussdbfornosql"],
  backup: ["cbr"],
  logs: ["lts"],
  audit: ["cts"],
  nat: ["natgateway"],
  dns: ["dns"],
  lb: ["elb"],
  loadbalancer: ["elb"],
  api: ["apig"],
  gateway: ["apig"],
  cdn: ["cdn"],
  vpn: ["vpn"],
  dc: ["dc"],
  directconnect: ["dc"],
};

function getCatalogUrl(locale: Locale): string {
  switch (locale) {
    case "en":
      return "https://portal.huaweicloud.com/rest/cbc/portaldocdataservice/v1/books/items?appId=INTL-EN_US";
    case "zh":
      return "https://portal.huaweicloud.com/rest/cbc/portaldocdataservice/v1/books/items?appId=INTL-ZH_CN";
    case "pt":
      return "https://portal.huaweicloud.com/rest/cbc/portaldocdataservice/v1/books/items?appId=INTL-PT_BR";
    case "cn":
      return "https://support.huaweicloud.com/support_all_doc_fragment.html";
  }
}

interface RawCatalogGroup {
  code?: string;
  name?: string;
  products?: Array<{
    code?: string;
    title?: string;
    uri?: string;
    description?: string;
  }>;
}

export function parseCatalogJson(
  jsonText: string,
  locale: Locale,
): ServiceEntry[] {
  const parsed = JSON.parse(jsonText) as { data?: RawCatalogGroup[] };
  const entries: ServiceEntry[] = [];
  const seen = new Set<string>();

  for (const group of parsed.data ?? []) {
    const category = (group.name || group.code || "Other").trim();
    for (const prod of group.products ?? []) {
      const code = (prod.code || "").trim().toLowerCase();
      const title = (prod.title || "").trim();
      const uri = (prod.uri || "").trim();
      if (!code || !uri) continue;
      if (seen.has(code)) continue;
      seen.add(code);
      entries.push({
        code,
        title: title || code.toUpperCase(),
        uri,
        category,
        description: (prod.description || "").trim(),
        locale,
      });
    }
  }
  return entries;
}

export function parseCatalogHtml(html: string, locale: Locale): ServiceEntry[] {
  const $ = cheerio.load(html);
  const base = getBasePath(locale);
  const entries: ServiceEntry[] = [];
  const seen = new Set<string>();

  $(".item").each((_, item) => {
    const category = $(item).find("dt").first().text().trim() || "Other";
    $(item)
      .find("dd")
      .each((__, dd) => {
        const a = $(dd).find("a").first();
        const rawHref = (a.attr("href") || "").trim();
        const title = a.text().trim();
        if (!rawHref || !title) return;

        const uri = rawHref.startsWith("http")
          ? rawHref
          : `${base}/${rawHref.replace(/^\/+/, "")}`;

        // Extract service code from URL like .../ecs/index.html or dd title attr.
        const urlMatch = uri.match(
          /support\.huaweicloud\.com\/(?:intl\/[a-z-]+\/)?([a-z0-9_-]+)\/index\.html/i,
        );
        const ddTitle = ($(dd).attr("title") || "").trim();
        const code = (
          urlMatch?.[1] ||
          ddTitle.split(/\s+/).pop() ||
          ""
        ).toLowerCase();

        if (!code || seen.has(code)) return;
        seen.add(code);
        entries.push({
          code,
          title,
          uri,
          category,
          description: "",
          locale,
        });
      });
  });

  return entries;
}

export async function loadCatalog(
  locale: Locale = "en",
  options: FetchOptions = {},
): Promise<ServiceEntry[]> {
  const url = getCatalogUrl(locale);
  const res = await fetchText(url, locale, {
    ttlMs: DEFAULT_CATALOG_TTL_MS,
    ...options,
  });

  if (res.status !== 200) {
    throw new Error(`Catalog request returned HTTP ${res.status} for ${url}`);
  }

  if (locale === "cn") {
    return parseCatalogHtml(res.body, locale);
  }
  return parseCatalogJson(res.body, locale);
}

function scoreServices(
  catalog: ServiceEntry[],
  query: string,
): Array<{ svc: ServiceEntry; score: number; nameScore: number }> {
  const q = query.trim().toLowerCase();

  const compact = q.replace(/[^a-z0-9]/g, "");
  const aliasCodes = new Set<string>(SERVICE_ALIASES[compact] ?? []);
  const tokens = q.split(/\s+/).filter(Boolean);
  for (const t of tokens) {
    const tc = t.replace(/[^a-z0-9]/g, "");
    for (const c of SERVICE_ALIASES[tc] ?? []) aliasCodes.add(c);
  }

  return catalog
    .map((svc) => {
      const code = svc.code.toLowerCase();
      const title = svc.title.toLowerCase();
      const desc = svc.description.toLowerCase();
      const cat = svc.category.toLowerCase();
      let score = 0;

      if (code === q || code === compact) score += 200;
      else if (aliasCodes.has(code)) score += 150;
      else if (code.startsWith(compact) && compact.length >= 2) score += 90;
      else if (code.includes(compact) && compact.length >= 2) score += 60;

      if (title === q) score += 180;
      else if (title.includes(q)) score += 100;

      for (const tok of tokens) {
        if (code === tok) score += 80;
        // Short Latin words ("de", "to") appear inside unrelated names.
        if (/^[a-z0-9]{1,2}$/.test(tok)) continue;
        if (code !== tok && code.includes(tok)) score += 35;
        if (title.includes(tok)) score += 45;
      }
      const nameScore = score;
      for (const tok of tokens) {
        if (/^[a-z0-9]{1,2}$/.test(tok)) continue;
        if (desc.includes(tok)) score += 15;
        if (cat.includes(tok)) score += 10;
      }

      return { svc, score, nameScore };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.svc.code.localeCompare(b.svc.code));
}

export function searchServices(
  catalog: ServiceEntry[],
  query: string,
  limit = 15,
): ServiceEntry[] {
  if (!query.trim()) return catalog.slice(0, limit);
  return scoreServices(catalog, query)
    .slice(0, limit)
    .map((item) => item.svc);
}

export function extractServiceCodeFromUri(uri: string): string | null {
  const m = uri.match(
    /support\.huaweicloud\.com\/(?:intl\/[a-z-]+\/)?([a-z0-9_-]+)\/index\.html/i,
  );
  return m?.[1]?.toLowerCase() ?? null;
}

export function resolveServiceCode(
  catalog: ServiceEntry[],
  input: string,
): { code: string; service?: ServiceEntry } {
  const q = input.trim().toLowerCase();
  const exact = catalog.find((s) => s.code.toLowerCase() === q);
  if (exact) {
    return {
      code: extractServiceCodeFromUri(exact.uri) || exact.code,
      service: exact,
    };
  }

  // Resolve only on the service's name, code or alias: a word in a description is too weak.
  const top = scoreServices(catalog, input).find((m) => m.nameScore > 0)?.svc;
  if (top) {
    return {
      code: extractServiceCodeFromUri(top.uri) || top.code,
      service: top,
    };
  }

  return { code: q };
}
