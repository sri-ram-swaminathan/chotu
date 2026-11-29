// Small web helpers the engine uses itself (watched pages, /add, homepage links).
// Web SEARCH is no longer here: Claude searches with its own tools while researching.
import { fetchWithTimeout, htmlToText, truncate } from "../lib/util";

/** Fetch a page and return readable text. Returns null instead of throwing — callers handle missing pages. */
export async function fetchPage(url: string, maxChars = 5000): Promise<{ url: string; title: string; text: string } | null> {
  try {
    const res = await fetchWithTimeout(url, { headers: { accept: "text/html" } }, 12000);
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return null;
    const html = await res.text();
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? url;
    return { url: res.url || url, title, text: truncate(htmlToText(html), maxChars) };
  } catch {
    return null;
  }
}

/** Find same-site links on a homepage that look like about/team/careers/blog pages. */
export async function interestingLinks(homepage: string): Promise<string[]> {
  try {
    const res = await fetchWithTimeout(homepage, {}, 12000);
    if (!res.ok) return [];
    const html = await res.text();
    const base = new URL(res.url || homepage);
    const links = new Set<string>();
    for (const [, href] of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
      try {
        const u = new URL(href!, base);
        if (u.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
        if (/\/(about|team|company|careers|jobs|mission|blog|news|customers|product|pricing)(\/|$)/i.test(u.pathname)) {
          links.add(u.origin + u.pathname);
        }
      } catch { /* bad href */ }
    }
    return [...links].slice(0, 8);
  } catch {
    return [];
  }
}
