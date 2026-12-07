import { promises as fs } from 'fs';
import { stringify } from 'csv-stringify/sync';

// Downloads the IFRA transparency list from https://ifrafragrance.org/transparency-list
// and writes it as a CSV with the same columns as the original download.
//
// The page is a Craft CMS Sprig component: the table is rendered server-side and
// paginated through the `actions/sprig-core/components/render` endpoint. The
// component config is signed, but `limit` and `page` can be overridden per request,
// so a single request with a large limit usually returns the whole list.
//
// Usage: yarn scrape:ifra [output.csv]   (defaults to sources/ifra.csv)

const PAGE_URL = 'https://ifrafragrance.org/transparency-list';
const RENDER_URL = 'https://ifrafragrance.org/index.php/actions/sprig-core/components/render';
const PAGE_SIZE = 5000;
const HEADERS = ['CAS number', 'Principal name', 'Naturals (NCS) category'];
const COLUMNS = ['CAS n°', 'Principal name', 'Naturals (ncs) category'];
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === '#') {
      const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return String.fromCodePoint(value);
    }
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return named[code.toLowerCase()] ?? entity;
  });

const cleanText = (html: string): string =>
  decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

const fetchText = async (url: string, headers: Record<string, string> = {}): Promise<string> => {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers } });
  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status} ${response.statusText}`);
  }
  return response.text();
};

// Finds the signed Sprig config of the component that renders the transparency list.
const extractSprigConfig = (html: string): string => {
  const valsPattern = /data-hx-vals="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = valsPattern.exec(html)) !== null) {
    const vals = JSON.parse(decodeEntities(match[1]));
    const config = vals['sprig:config'];
    if (typeof config === 'string' && config.includes('transparency-list')) {
      return config;
    }
  }
  throw new Error('Could not find the Sprig config of the transparency list on the page');
};

const extractRows = (html: string): string[][] => {
  const tbody = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/);
  if (!tbody) {
    throw new Error('Could not find the table body in the response');
  }
  const rows: string[][] = [];
  const rowPattern = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(tbody[1])) !== null) {
    const cells: Record<string, string> = {};
    const cellPattern = /data-before="([^"]*)"[^>]*>\s*<div[^>]*class="c-table__content-inner"[^>]*>([\s\S]*?)<\/div>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) !== null) {
      cells[decodeEntities(cellMatch[1])] = cleanText(cellMatch[2]);
    }
    const missing = COLUMNS.filter((column) => !(column in cells));
    if (missing.length > 0) {
      throw new Error(`Unexpected table layout, missing columns ${missing.join(', ')} in row: ${rowMatch[1].slice(0, 200)}`);
    }
    rows.push(COLUMNS.map((column) => cells[column]));
  }
  return rows;
};

// Highest page number linked from the pagination, 1 if there is no pagination.
const extractLastPage = (html: string): number => {
  let lastPage = 1;
  const pagePattern = /&quot;page&quot;:&quot;(\d+)&quot;/g;
  let match: RegExpExecArray | null;
  while ((match = pagePattern.exec(html)) !== null) {
    lastPage = Math.max(lastPage, parseInt(match[1], 10));
  }
  return lastPage;
};

const fetchPage = async (config: string, page: number): Promise<string> => {
  const params = new URLSearchParams({
    'sprig:config': config,
    page: String(page),
    limit: String(PAGE_SIZE),
    query: '',
    orderBy: 'principalName',
    sortBy: 'asc',
  });
  return fetchText(`${RENDER_URL}?${params}`, { 'HX-Request': 'true' });
};

const main = async () => {
  const output = process.argv[2] ?? './sources/ifra.csv';

  const config = extractSprigConfig(await fetchText(PAGE_URL));

  const firstPage = await fetchPage(config, 1);
  const rows = extractRows(firstPage);
  // The server clamps out-of-range pages to the last one, so the page count has to
  // come from the pagination links rather than from an empty response.
  const lastPage = extractLastPage(firstPage);
  if (lastPage > 1) {
    console.warn(`The list doesn't fit in one page of ${PAGE_SIZE} rows, fetching ${lastPage} pages`);
  }
  for (let page = 2; page <= lastPage; page++) {
    rows.push(...extractRows(await fetchPage(config, page)));
  }

  if (rows.length === 0) {
    throw new Error('No rows found, the page layout has probably changed');
  }

  await fs.writeFile(output, stringify([HEADERS, ...rows]));
  console.log(`Wrote ${rows.length} substances to ${output}`);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
