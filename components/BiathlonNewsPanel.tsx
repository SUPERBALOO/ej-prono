"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Newspaper } from "lucide-react";
import { BIATHLON_NEWS_SOURCES, type BiathlonNewsItem } from "@/lib/biathlonNews";

export default function BiathlonNewsPanel() {
  const [news, setNews] = useState<BiathlonNewsItem[]>([]);
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch("/api/biathlon/news", { signal: controller.signal });
        if (!response.ok) throw new Error("Actualités indisponibles");
        const data: { news: BiathlonNewsItem[]; unavailableSources: string[] } = await response.json();
        if (!controller.signal.aborted) { setNews(data.news); setUnavailable(data.unavailableSources); setError(false); }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 900_000);
    const visible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", visible);
    return () => { controller.abort(); window.clearInterval(interval); document.removeEventListener("visibilitychange", visible); };
  }, []);

  const visibleNews = news.filter((item) => !source || item.source === source).slice(0, 3);
  return (
    <section id="actus-biathlon" aria-labelledby="biathlon-news-heading" className="scroll-mt-4 rounded-2xl border border-[#42536A] bg-[#314357] p-5 sm:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h2 id="biathlon-news-heading" className="flex items-center gap-3 text-2xl font-bold"><Newspaper aria-hidden="true" className="text-[#E5C4A8]" />Actus Biathlon</h2>
        <label className="flex items-center gap-2 text-sm text-slate-200">Source
          <select value={source} onChange={(event) => setSource(event.target.value)} className="rounded-lg border border-[#62738A] bg-[#223246] p-2 text-white">
            <option value="">Toutes les sources</option>
            {BIATHLON_NEWS_SOURCES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      </div>
      {loading && <p role="status" className="text-slate-300">Chargement des dernières nouvelles…</p>}
      {error && <p role="status" className="mb-3 text-sm text-amber-200">Les actualités sont momentanément indisponibles.{news.length ? " Les derniers titres reçus restent affichés." : ""}</p>}
      {!error && unavailable.length > 0 && <p className="mb-3 text-sm text-amber-200">Source temporairement indisponible : {unavailable.join(", ")}.</p>}
      {!loading && !error && !visibleNews.length && <p className="text-slate-300">Aucune actualité disponible pour cette source.</p>}
      <div className="grid gap-4 lg:grid-cols-3">
        {visibleNews.map((item) => <a key={item.url} href={item.url} target="_blank" rel="noopener noreferrer"
          className="flex flex-col rounded-xl bg-[#223246] p-5 transition hover:-translate-y-0.5 hover:ring-2 hover:ring-[#C7A27F] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#E5C4A8]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="rounded-full bg-[#C7A27F] px-2 py-1 font-bold text-[#1E3047]">{item.sourceName}</span>
            {item.date && <time dateTime={item.date} className="text-slate-300">{new Date(item.date).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}</time>}
          </div>
          <h3 className="mb-5 flex-1 font-bold leading-snug">{item.title}</h3>
          <span className="inline-flex items-center gap-1 text-sm font-semibold text-[#E5C4A8]">Lire l’article <ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> sur {item.sourceName}, nouvel onglet</span></span>
        </a>)}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-[#E5C4A8]">
        {BIATHLON_NEWS_SOURCES.map((item) => <a key={item.id} href={item.url} target="_blank" rel="noopener noreferrer" className="hover:underline">Toutes les actualités {item.name} ↗</a>)}
      </div>
    </section>
  );
}
