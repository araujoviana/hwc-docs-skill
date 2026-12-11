export type Locale = "en" | "cn" | "zh" | "pt";

export interface ServiceEntry {
  code: string;
  title: string;
  uri: string;
  category: string;
  description: string;
  locale: Locale;
}

export interface TocEntry {
  title: string;
  url: string;
  handbookCode: string;
  handbookName: string;
  level: number;
  breadcrumbs: string[];
}

export interface HandbookSummary {
  handbookCode: string;
  handbookName: string;
  pageCount: number;
  firstUrl: string;
}

export interface ArticleLink {
  text: string;
  url: string;
}

export interface ArticleResult {
  url: string;
  canonicalUrl: string;
  status: number;
  title: string;
  updatedAt: string | null;
  updatedYear: number | null;
  isStale: boolean;
  breadcrumbs: string[];
  markdown: string;
  totalChars: number;
  truncated: boolean;
  links: ArticleLink[];
}

export interface VerifyResult {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  reason?: string;
  title?: string;
  updatedAt?: string | null;
  isStale?: boolean;
}

export interface FetchOptions {
  noCache?: boolean;
  ttlMs?: number;
  timeoutMs?: number;
  retries?: number;
}
