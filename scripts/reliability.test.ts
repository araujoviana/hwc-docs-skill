import { describe, expect, test } from "bun:test";
import { parseArticleHtml, readArticle, verifyUrl } from "./lib/article.ts";
import { parseCatalogJson, resolveServiceCode } from "./lib/catalog.ts";
import { parseTocHtml, searchToc } from "./lib/toc.ts";

const URL_ = "https://support.huaweicloud.com/intl/en-us/productdesc-cce/x.html";
const md = (body: string) =>
  parseArticleHtml(
    `<html><head><title>T</title></head><body><div id="articleBoxWithoutHead">${body}</div></body></html>`,
    URL_,
  ).markdown;

describe("tables keep every value in its own column", () => {
  test("repeats rowspan values in the rows they cover", () => {
    const out = md(`<table><tr><th>Item</th><th>Standard</th><th>VPC</th><th>Turbo</th></tr>
      <tr><td>Ingress</td><td>All</td><td rowspan="2">v1.27</td><td rowspan="2">v1.34</td></tr>
      <tr><td>Egress</td><td>v1.23</td></tr></table>`);
    expect(out).toContain("| Ingress | All | v1.27 | v1.34 |");
    expect(out).toContain("| Egress | v1.23 | v1.27 | v1.34 |");
  });

  test("shifts nothing when the merged cell is in the first column", () => {
    const out = md(`<table><tr><th>Category</th><th>Item</th><th>Quota</th></tr>
      <tr><td rowspan="2">Compute</td><td>Instances</td><td>1,000</td></tr>
      <tr><td>Cores</td><td>8,000</td></tr></table>`);
    expect(out).toContain("| Compute | Cores | 8,000 |");
  });

  test("repeats colspan values and handles rowspan with colspan", () => {
    const out = md(`<table><tr><th>A</th><th>B</th><th>C</th></tr>
      <tr><td rowspan="2" colspan="2">X</td><td>1</td></tr><tr><td>2</td></tr>
      <tr><td>Cap</td><td colspan="2">Same</td></tr></table>`);
    expect(out).toContain("| X | X | 1 |");
    expect(out).toContain("| X | X | 2 |");
    expect(out).toContain("| Cap | Same | Same |");
  });

  test("keeps lists, paragraphs, line breaks and pipes on one table row", () => {
    const out = md(`<table><tr><th>Item</th><th>Value</th></tr>
      <tr><td><p>a</p><p>b</p></td><td><ul><li>one<ul><li>deep</li></ul></li><li>two</li></ul></td></tr>
      <tr><td>x<br>y</td><td>p|q <code>r|s</code></td></tr></table>`);
    expect(out).toContain("| a<br>b | • one<br>• deep<br>• two |");
    expect(out).toContain("| x<br>y | p\\|q `r\\|s` |");
  });

  test("uses a single separator for a two-row header", () => {
    const out = md(`<table><thead><tr><th rowspan="2">T</th><th colspan="2">Net</th></tr>
      <tr><th>In</th><th>Out</th></tr></thead><tbody><tr><td>a</td><td>1</td><td>2</td></tr></tbody></table>`);
    expect(out.match(/:?--/g)?.length).toBe(3);
    expect(out).toContain("| T | In | Out |");
  });

  test("renders tables without a header row as Markdown, keeping the caption", () => {
    const out = md(`<p>Intro</p><table><caption>Table 2 Dims</caption><tr><th>Max</th><td>5</td></tr><tr><th>CPS</th><td>6</td></tr></table>`);
    expect(out).not.toContain("<table");
    expect(out).toContain("Table 2 Dims\n\n|");
    expect(out).toContain("| Max | 5 |");
    expect(out).toContain("| CPS | 6 |");
  });

  test("keeps the contents of a nested table inside its cell", () => {
    const out = md(`<table><tr><th>A</th><th>B</th></tr><tr><td>k</td><td><table><tr><td>n1</td><td>5</td></tr><tr><td>n2</td><td>6</td></tr></table></td></tr></table>`);
    expect(out).toContain("| k | n1: 5<br>n2: 6 |");
  });
});

describe("search prefers the main manual", () => {
  const li = (path: string, title: string, hb: string) =>
    `<li><a href="https://support.huaweicloud.com/intl/en-us/${hb}/${path}.html" data-handbookcode="${hb}">${title}</a></li>`;
  const entries = parseTocHtml(
    `<ul class="side-nav">
      <li><a href="javascript:">More Documents</a><ul>
        ${li("f", "Maximum Message Size", "ae-ad-1-usermanual-kafka")}
        ${li("c", "Notes and Constraints", "ally-visitor-1-usermanual-kafka")}
        ${li("q", "Viewing Messages", "tr-central-201-usermanual-kafka")}</ul></li>
      <li><a href="javascript:">User Guide</a><ul>${li("q", "Viewing Messages", "usermanual-kafka")}</ul></li>
      <li><a href="javascript:">Service Overview</a><ul>${li("c", "Notes and Constraints", "productdesc-kafka")}</ul></li>
    </ul>`,
    "en",
  );

  test("puts the main limits page first for limit questions", () => {
    for (const q of ["maximum message size", "message.max.bytes", "constraints", "tamanho máximo"]) {
      expect(searchToc(entries, q)[0].url).toContain("/productdesc-kafka/c.html");
    }
  });

  test("does not add the limits page to other questions", () => {
    const hits = searchToc(entries, "viewing messages");
    expect(hits[0].url).toContain("/usermanual-kafka/q.html");
    expect(hits.some((h) => h.url.includes("/productdesc-kafka/"))).toBe(false);
  });

  test("labels regional manuals and honours a requested region", () => {
    const regional = searchToc(entries, "viewing messages").find((h) => h.region);
    expect(regional?.region).toBe("tr-central-201");
    expect(searchToc(entries, "viewing messages ankara")[0].region).toBe("tr-central-201");
  });

  test("does not label subject-specific restrictions as the limits page", () => {
    const toc = (t: string) => parseTocHtml(`<ul class="side-nav">${li("x", t, "productdesc-dcs")}</ul>`, "en")[0];
    for (const t of ["Command Restrictions", "Other Command Usage Restrictions"]) expect(toc(t).isLimitsPage).toBeUndefined();
    for (const t of ["Notes and Constraints", "Service Quotas", "Quota Description", "Observações e restrições", "约束与限制"]) expect(toc(t).isLimitsPage).toBe(true);
  });

  test("keeps a regional page on top when it is the only full match", () => {
    expect(searchToc(entries, "maximum message size").map((h) => h.url)[1]).toContain("/ae-ad-1-");
  });

  test("respects the handbook filter and the limit", () => {
    const hits = searchToc(entries, "maximum message", { handbook: "ae-ad-1", limit: 1 });
    expect(hits.length).toBe(1);
    expect(hits[0].region).toBe("ae-ad-1");
  });
});

describe("invalid input fails loudly", () => {
  const catalog = parseCatalogJson(
    JSON.stringify({ data: [{ name: "Dev", products: [
      { code: "codeartsrepo", title: "CodeArts Repo", uri: "https://support.huaweicloud.com/intl/en-us/codeartsrepo/index.html", description: "banco" },
      { code: "rds", title: "Relational Database Service", uri: "https://support.huaweicloud.com/intl/en-us/rds/index.html", description: "" },
    ] }] }),
    "en",
  );

  test("does not turn unrelated words into a service", () => {
    expect(resolveServiceCode(catalog, "banco de dados").service).toBeUndefined();
    expect(resolveServiceCode(catalog, "postgres").code).toBe("rds");
    expect(resolveServiceCode(catalog, "relational database").code).toBe("rds");
  });

  test("rejects addresses outside the documentation site without fetching", async () => {
    for (const u of ["https://example.com/", "https://www.huaweicloud.com/intl/en-us/pricing/calculator.html", "https://support.huaweicloud.com.evil.test/", "--version", "file:///etc/passwd"]) {
      const r = await verifyUrl(u);
      expect(r.ok).toBe(false);
      expect(r.reason).toContain("support.huaweicloud.com");
      await expect(readArticle(u)).rejects.toThrow("support.huaweicloud.com");
    }
  });
});
