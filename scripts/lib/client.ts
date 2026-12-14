import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FetchOptions, Locale } from "./types.ts";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_CACHE_DIR =
  process.env.HWC_DOCS_CACHE_DIR || "/tmp/hwc-docs-cache";

export const DEFAULT_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TOC_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_ARTICLE_TTL_MS = 6 * 60 * 60 * 1000;

export interface HttpResponse {
  status: number;
  finalUrl: string;
  body: string;
  fromCache: boolean;
}

interface CacheEnvelope {
  status: number;
  finalUrl: string;
  fetchedAt: number;
  body: string;
}

function cacheKey(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 24);
}

/** Only official documentation pages can be read or verified as a citation. */
export function assertDocUrl(url: string): void {
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    // Reported below.
  }
  if (
    !parsed ||
    !/^https?:$/.test(parsed.protocol) ||
    parsed.hostname !== "support.huaweicloud.com"
  ) {
    throw new Error(
      `Not an official documentation page: ${url}. Only https://support.huaweicloud.com/ is supported.`,
    );
  }
}

export function getBasePath(locale: Locale): string {
  switch (locale) {
    case "en":
      return "https://support.huaweicloud.com/intl/en-us";
    case "zh":
      return "https://support.huaweicloud.com/intl/zh-cn";
    case "pt":
      return "https://support.huaweicloud.com/intl/pt-br";
    case "cn":
      return "https://support.huaweicloud.com";
  }
}

export function getAcceptLanguage(locale: Locale): string {
  switch (locale) {
    case "en":
      return "en-US,en;q=0.9";
    case "zh":
    case "cn":
      return "zh-CN,zh;q=0.9,en;q=0.5";
    case "pt":
      return "pt-BR,pt;q=0.9,en;q=0.5";
  }
}

export async function clearCache(): Promise<void> {
  await rm(DEFAULT_CACHE_DIR, { recursive: true, force: true });
}

const META_MARKER = "\n__HWC_DOCS_META__:";

async function fetchViaCurl(
  url: string,
  locale: Locale,
  timeoutMs: number,
): Promise<{ status: number; finalUrl: string; body: string }> {
  const timeoutSec = Math.max(5, Math.ceil(timeoutMs / 1000));
  const proc = Bun.spawn(
    [
      "curl",
      "-sS",
      "-L",
      "--compressed",
      "--max-time",
      String(timeoutSec),
      "-A",
      USER_AGENT,
      "-H",
      "Accept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      "-H",
      `Accept-Language: ${getAcceptLanguage(locale)}`,
      "-w",
      `${META_MARKER}%{http_code} %{url_effective}`,
      url,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`curl exited ${exitCode}: ${stderr.trim() || "network error"}`);
  }

  const markerIdx = stdout.lastIndexOf(META_MARKER);
  if (markerIdx === -1) {
    throw new Error("Unexpected curl output: missing status metadata");
  }

  const body = stdout.slice(0, markerIdx);
  const meta = stdout.slice(markerIdx + META_MARKER.length).trim();
  const spaceIdx = meta.indexOf(" ");
  const status = Number(spaceIdx === -1 ? meta : meta.slice(0, spaceIdx));
  const finalUrl = spaceIdx === -1 ? url : meta.slice(spaceIdx + 1).trim();

  return { status, finalUrl: finalUrl || url, body };
}

async function fetchViaNative(
  url: string,
  locale: Locale,
  timeoutMs: number,
): Promise<{ status: number; finalUrl: string; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept:
          "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": getAcceptLanguage(locale),
      },
    });
    const body = await res.text();
    return { status: res.status, finalUrl: res.url || url, body };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(
  url: string,
  locale: Locale = "en",
  options: FetchOptions = {},
): Promise<HttpResponse> {
  const {
    noCache = false,
    ttlMs = DEFAULT_ARTICLE_TTL_MS,
    timeoutMs = 20_000,
    retries = 2,
  } = options;

  const cacheFile = join(DEFAULT_CACHE_DIR, `${cacheKey(url)}.json`);

  if (!noCache && ttlMs > 0) {
    try {
      const info = await stat(cacheFile);
      if (Date.now() - info.mtimeMs < ttlMs) {
        const raw = await readFile(cacheFile, "utf8");
        const parsed = JSON.parse(raw) as CacheEnvelope;
        return {
          status: parsed.status,
          finalUrl: parsed.finalUrl,
          body: parsed.body,
          fromCache: true,
        };
      }
    } catch {
      // Cache miss or corrupt entry; proceed to live fetch.
    }
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      // Always use GET via curl (OpenSSL/HTTP2) first: Huawei Cloud /intl/ sits behind
      // Akamai + CloudWAF, which returns HTTP 404 to HEAD and HTTP 403 to Bun's TLS fingerprint.
      let res: { status: number; finalUrl: string; body: string };
      try {
        res = await fetchViaCurl(url, locale, timeoutMs);
      } catch (curlErr) {
        if (
          curlErr instanceof Error &&
          curlErr.message.includes("ENOENT")
        ) {
          res = await fetchViaNative(url, locale, timeoutMs);
        } else {
          throw curlErr;
        }
      }

      if (res.status >= 500 || res.status === 429) {
        if (attempt < retries) {
          await Bun.sleep(400 * (attempt + 1));
          continue;
        }
      }

      if (res.status === 200 && ttlMs > 0 && !noCache) {
        try {
          await mkdir(DEFAULT_CACHE_DIR, { recursive: true });
          const envelope: CacheEnvelope = {
            status: res.status,
            finalUrl: res.finalUrl || url,
            fetchedAt: Date.now(),
            body: res.body,
          };
          await writeFile(cacheFile, JSON.stringify(envelope), "utf8");
        } catch {
          // Non-fatal if cache directory is read-only.
        }
      }

      return {
        status: res.status,
        finalUrl: res.finalUrl || url,
        body: res.body,
        fromCache: false,
      };
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await Bun.sleep(400 * (attempt + 1));
      }
    }
  }

  const message =
    lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `Failed to fetch ${url} after ${retries + 1} attempt(s): ${message}`,
  );
}
