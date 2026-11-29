export const BIATHLON_NEWS_SOURCES = [
  { id: "biathlon-live", name: "Biathlon Live", feed: "https://biathlonlive.com/feed/", url: "https://biathlonlive.com/" },
  { id: "ffs", name: "FFS", feed: "https://ffs.fr/actualites/categories/biathlon/feed/", url: "https://ffs.fr/actualites/categories/biathlon/" },
] as const;

export type NewsSource = typeof BIATHLON_NEWS_SOURCES[number];
export type BiathlonNewsItem = {
  title: string;
  url: string;
  date: string | null;
  source: NewsSource["id"];
  sourceName: string;
};

function rssText(value: string) {
  const entities: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", rsquo: "’", lsquo: "‘", ndash: "–", mdash: "—", hellip: "…" };
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, code: string) => {
      const point = code.toLowerCase().startsWith("x") ? parseInt(code.slice(1), 16) : Number(code);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : "";
    })
    .replace(/&([a-z]+);/gi, (entity, name: string) => entities[name.toLowerCase()] ?? entity)
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export function parseBiathlonFeed(xml: string, source: NewsSource): BiathlonNewsItem[] {
  if (xml.length > 2_000_000 || !/<rss\b/i.test(xml) || !/<channel\b/i.test(xml)) throw new Error(`Flux ${source.name} invalide.`);
  const items: BiathlonNewsItem[] = [];
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const title = rssText(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
    const link = rssText(block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? "");
    if (!title || !link) continue;
    let url: URL;
    try { url = new URL(link); } catch { continue; }
    const hostname = new URL(source.url).hostname;
    if (url.protocol !== "https:" || url.username || url.password || ![hostname, `www.${hostname}`].includes(url.hostname)) continue;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (key.startsWith("utm_")) url.searchParams.delete(key);
    const rawDate = rssText(block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] ?? "");
    const timestamp = Date.parse(rawDate);
    items.push({ title: title.slice(0, 300), url: url.href, date: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
      source: source.id, sourceName: source.name });
    if (items.length >= 20) break;
  }
  if (!items.length) throw new Error(`Aucune actualité lisible dans le flux ${source.name}.`);
  return items;
}

export function mergeBiathlonNews(groups: BiathlonNewsItem[][]) {
  const unique = new Map<string, BiathlonNewsItem>();
  for (const item of groups.flat()) if (!unique.has(item.url)) unique.set(item.url, item);
  return [...unique.values()].sort((a, b) => (b.date ? Date.parse(b.date) : 0) - (a.date ? Date.parse(a.date) : 0) || a.url.localeCompare(b.url));
}
