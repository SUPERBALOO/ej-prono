import { BIATHLON_NEWS_SOURCES, mergeBiathlonNews, parseBiathlonFeed } from "@/lib/biathlonNews";

export async function GET() {
  const results = await Promise.allSettled(BIATHLON_NEWS_SOURCES.map(async (source) => {
    const response = await fetch(source.feed, {
      headers: { "User-Agent": "EJ-Prono/1.0", Accept: "application/rss+xml, application/xml, text/xml" },
      next: { revalidate: 900 }, signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Flux ${source.name} : HTTP ${response.status}`);
    return parseBiathlonFeed(await response.text(), source);
  }));
  const groups = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const unavailableSources = results.flatMap((result, index) => {
    if (result.status === "fulfilled") return [];
    console.error(`Actualités biathlon : source ${BIATHLON_NEWS_SOURCES[index].name} indisponible`);
    return [BIATHLON_NEWS_SOURCES[index].name];
  });
  const news = mergeBiathlonNews(groups);
  return Response.json({ news, unavailableSources }, {
    status: news.length ? 200 : 503,
    headers: { "Cache-Control": news.length ? "public, s-maxage=900, stale-while-revalidate=86400" : "no-store" },
  });
}
