import { describe, expect, test } from "bun:test";
import {
  extractSection,
  isSoft404,
  parseArticleHtml,
} from "./lib/article.ts";
import {
  parseCatalogHtml,
  parseCatalogJson,
  resolveServiceCode,
  searchServices,
} from "./lib/catalog.ts";
import { parseTocHtml, searchToc, summarizeHandbooks } from "./lib/toc.ts";

describe("catalog parser and resolver", () => {
  const sampleJson = JSON.stringify({
    data: [
      {
        code: "Compute",
        name: "Compute",
        products: [
          {
            code: "ecs",
            title: "Elastic Cloud Server",
            uri: "https://support.huaweicloud.com/intl/en-us/ecs/index.html",
            description: "Scalable virtual machines",
          },
          {
            code: "cce",
            title: "Cloud Container Engine",
            uri: "https://support.huaweicloud.com/intl/en-us/cce/index.html",
            description: "Managed Kubernetes clusters",
          },
        ],
      },
      {
        code: "AI",
        name: "AI",
        products: [
          {
            code: "maas",
            title: "ModelArts Studio",
            uri: "https://support.huaweicloud.com/intl/en-us/maas/index.html",
            description: "Model as a Service",
          },
        ],
      },
    ],
  });

  test("parses official catalog JSON", () => {
    const list = parseCatalogJson(sampleJson, "en");
    expect(list.length).toBe(3);
    expect(list[0].code).toBe("ecs");
    expect(list[2].title).toBe("ModelArts Studio");
  });

  test("resolves aliases like k8s -> cce and llm -> maas", () => {
    const list = parseCatalogJson(sampleJson, "en");
    expect(resolveServiceCode(list, "k8s").code).toBe("cce");
    expect(resolveServiceCode(list, "openai").code).toBe("maas");
    expect(searchServices(list, "ec2", 5)[0].code).toBe("ecs");
  });

  test("parses China mainland HTML catalog", () => {
    const html = `
      <div class="item">
        <dt>AI</dt>
        <dl><dd title="ModelArts Studio maas"><a href="https://support.huaweicloud.com/maas/index.html">ModelArts Studio</a></dd></dl>
      </div>
    `;
    const list = parseCatalogHtml(html, "cn");
    expect(list.length).toBe(1);
    expect(list[0].code).toBe("maas");
    expect(list[0].uri).toBe("https://support.huaweicloud.com/maas/index.html");
  });
});

describe("TOC parser and search", () => {
  const sampleToc = `
    <ul class="side-nav">
      <li class="nav-item level1">
        <a href="javascript:" p-href="https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0001.html" data-handbookcode="usermanual-cce">User Guide</a>
        <ul level="2">
          <li class="nav-item level2">
            <a href="https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html" data-handbookcode="usermanual-cce">Comparison Between Cluster Types</a>
          </li>
          <li class="nav-item level2">
            <a href="https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0281.html" data-handbookcode="usermanual-cce">Container Network Overview</a>
          </li>
        </ul>
      </li>
      <li class="nav-item level1">
        <a href="https://support.huaweicloud.com/intl/en-us/api-cce/cce_02_0001.html" data-handbookcode="api-cce">API Reference</a>
      </li>
    </ul>
  `;

  test("extracts nested breadcrumbs and deduplicates handbooks", () => {
    const entries = parseTocHtml(sampleToc, "en");
    expect(entries.length).toBe(4);
    const cmp = entries.find((e) => e.url.includes("cce_10_0342"));
    expect(cmp?.breadcrumbs).toEqual([
      "User Guide",
      "Comparison Between Cluster Types",
    ]);
    const summary = summarizeHandbooks(entries);
    expect(summary.length).toBe(2);
    expect(summary[0].handbookCode).toBe("usermanual-cce");
    expect(summary[0].pageCount).toBe(3);
  });

  test("ranks exact title matches first", () => {
    const entries = parseTocHtml(sampleToc, "en");
    const hits = searchToc(entries, "cluster types");
    expect(hits[0].url).toContain("cce_10_0342.html");
  });
});

describe("article HTML parser", () => {
  const sampleArticle = `
    <!DOCTYPE html>
    <html>
      <head>
        <link rel="canonical" href="https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html" />
        <title>Comparison Between Cluster Types_CCE-Huawei Cloud</title>
      </head>
      <body>
        <div class="updateTime">Updated on <span class="updateInfo">2026-09-21 GMT+08:00</span></div>
        <div id="articleBoxWithoutHead">
          <h1 class="topicTitle-h1">Comparison Between Cluster Types</h1>
          <h2>Cluster Scale</h2>
          <table>
            <thead><tr><th>Type</th><th>Max Nodes</th></tr></thead>
            <tbody>
              <tr><td><p>CCE Standard</p></td><td><p>2,000</p></td></tr>
              <tr><td><p>CCE Turbo</p></td><td><p>20,000</p></td></tr>
            </tbody>
          </table>
          <div class="note"><p>Note: Turbo uses Cloud Native Network 2.0.</p></div>
          <h2>Related</h2>
          <p>See <a href="cce_10_0281.html">Network Overview</a>.</p>
          <div class="help-detail-feedback">Was this helpful?</div>
        </div>
      </body>
    </html>
  `;

  test("extracts title, date, GFM table, resolved links, and strips feedback noise", () => {
    const res = parseArticleHtml(
      sampleArticle,
      "https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html",
    );
    expect(res.title).toBe("Comparison Between Cluster Types");
    expect(res.updatedAt).toBe("2026-09-21 GMT+08:00");
    expect(res.isStale).toBe(false);
    expect(res.markdown).toContain("| CCE Turbo | 20,000 |");
    expect(res.markdown).toContain("> Note: Turbo uses Cloud Native Network 2.0.");
    expect(res.markdown).not.toContain("Was this helpful?");
    expect(res.links[0].url).toBe(
      "https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0281.html",
    );
  });

  test("flags pre-2023 docs as stale", () => {
    const oldHtml = sampleArticle.replace("2026-09-21", "2022-05-10");
    const res = parseArticleHtml(
      oldHtml,
      "https://support.huaweicloud.com/intl/en-us/usermanual-cce/cce_10_0342.html",
    );
    expect(res.updatedYear).toBe(2022);
    expect(res.isStale).toBe(true);
  });

  test("extracts a single section cleanly", () => {
    const md = "## Intro\nHello\n## Cluster Scale\nMax 20,000\n## Related\nLinks";
    const sec = extractSection(md, "cluster scale");
    expect(sec).toBe("## Cluster Scale\nMax 20,000");
  });

  test("detects soft 404 pages", () => {
    expect(isSoft404("<html><body>404 Not Found</body></html>", "404")).toBe(
      true,
    );
  });
});
