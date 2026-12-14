import type * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";

// Private-use characters survive Turndown untouched; restoreTableTokens() turns them into Markdown.
const BR = "";
const PIPE = "";

const BLOCKS = "p, div, blockquote, dt, dd, h1, h2, h3, h4, h5, h6";
const MAX_COLSPAN = 100;

/** Flatten a cell to inline HTML, because a GFM table row must fit on one line. */
function flattenCell($: cheerio.CheerioAPI, cell: Element): string {
  const $cell = $(cell);

  $cell.find("pre").each((_, pre) => {
    const code = $("<code></code>").text($(pre).text().replace(/\s+/g, " ").trim());
    $(pre).replaceWith(code);
  });
  $cell.find("br").each((_, br) => {
    $(br).replaceWith(BR);
  });
  // Reverse document order handles nested lists and blocks from the inside out.
  for (const li of $cell.find("li").toArray().reverse()) {
    const $li = $(li);
    const marker = $li.parent().is("ol") ? `${$li.index() + 1}.` : "•";
    $li.replaceWith(`${BR}${marker} ${($li.html() || "").trim()}${BR}`);
  }
  for (const el of $cell.find(`ul, ol, ${BLOCKS}`).toArray().reverse()) {
    $(el).replaceWith(`${BR}${$(el).html() || ""}${BR}`);
  }

  return ($cell.html() || "")
    .replace(/&#xe000;/gi, BR)
    .replace(/&#xe001;/gi, PIPE)
    .replace(/\s+/g, " ")
    .replace(new RegExp(`(?:\\s*${BR}\\s*)+`, "g"), BR)
    .replace(new RegExp(`^${BR}|${BR}$`, "g"), "")
    .replace(/\|/g, PIPE)
    .trim();
}

function span(raw: string | undefined, zeroMeans: number): number {
  const n = Number.parseInt(raw ?? "1", 10);
  if (n === 0) return zeroMeans;
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** Expand rowspan/colspan so each row has one value per column. */
function buildGrid($: cheerio.CheerioAPI, rows: Element[]): string[][] {
  const grid: string[][] = rows.map(() => []);

  rows.forEach((row, r) => {
    let col = 0;
    $(row)
      .children("td, th")
      .each((_, cell) => {
        while (grid[r][col] !== undefined) col++;
        const html = flattenCell($, cell as Element);
        const rowsLeft = rows.length - r;
        const height = Math.min(span($(cell).attr("rowspan"), rowsLeft), rowsLeft);
        const width = Math.min(span($(cell).attr("colspan"), 1), MAX_COLSPAN);
        for (let y = r; y < r + height; y++) {
          for (let x = col; x < col + width; x++) grid[y][x] ??= html;
        }
        col += width;
      });
  });

  const columns = Math.max(0, ...grid.map((row) => row.length));
  return grid.map((row) => Array.from({ length: columns }, (_, i) => row[i] ?? ""));
}

/**
 * Rewrite every table as a plain header + body grid. Huawei Cloud tables use merged cells for
 * quotas and version matrices; Markdown has no merged cells, so dropping them moves values into
 * the wrong column without any visible error.
 */
export function normalizeTables(
  $: cheerio.CheerioAPI,
  $root: cheerio.Cheerio<AnyNode>,
): void {
  for (const table of $root.find("table").toArray().reverse()) {
    const $table = $(table);
    const rows = $table.find("tr").toArray() as Element[];
    const firstRow = $(rows[0]);
    const hasHeader =
      firstRow.parent().is("thead") ||
      (firstRow.children("th").length > 0 && firstRow.children("td").length === 0);
    const grid = buildGrid($, rows).filter((row) => row.some(Boolean));
    const caption = $table.children("caption").first().html()?.trim();

    if (grid.length === 0) {
      $table.remove();
      continue;
    }

    if ($table.parents("td, th").length > 0) {
      const lines = grid.map((row) =>
        row.length === 2 ? `${row[0]}: ${row[1]}` : row.join(" / "),
      );
      $table.replaceWith(`<div>${[caption, ...lines].filter(Boolean).join(BR)}</div>`);
      continue;
    }

    const header = hasHeader ? grid[0] : grid[0].map(() => "");
    const body = hasHeader ? grid.slice(1) : grid;
    const toRow = (cells: string[], tag: string) =>
      `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
    $table.replaceWith(
      `${caption ? `<p>${caption}</p>` : ""}<table><thead>${toRow(header, "th")}</thead><tbody>${body
        .map((row) => toRow(row, "td"))
        .join("")}</tbody></table>`,
    );
  }
}

export function restoreTableTokens(markdown: string): string {
  return markdown.replaceAll(BR, "<br>").replaceAll(PIPE, "\\|");
}
