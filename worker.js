/**
 * ╔══════════════════════════════════════════════════════════════╗
 * ║          BAZAAR PULSE — Cloudflare Worker                   ║
 * ║  Fetches & parses RSS feeds → returns clean JSON            ║
 * ║  Deploy at: https://dash.cloudflare.com/workers             ║
 * ╚══════════════════════════════════════════════════════════════╝
 *
 * FREE TIER: 100,000 requests/day, 10ms CPU/request — plenty for personal use.
 *
 * SETUP STEPS (after reading this file):
 *   1. Go to https://dash.cloudflare.com → Workers & Pages → Create Worker
 *   2. Paste this entire file into the editor
 *   3. Click "Deploy"
 *   4. Copy your worker URL (e.g. https://bazaar-pulse.yourname.workers.dev)
 *   5. Paste it into the frontend HTML as WORKER_URL
 */

// ─── RSS Feed Registry ────────────────────────────────────────────────────────
// Add / remove feeds here freely. Each entry needs: id, name, url, category.
// Note: Some sites block scraping. Alternatives provided where needed.
const RSS_FEEDS = [
  // ── Global Macro / Forex ──────────────────────────────────────────────────
  {
    id: "dailyfx",
    name: "DailyFX",
    // DailyFX doesn't publish a public RSS; use their news sitemap alternative
    url: "https://www.dailyfx.com/feeds/all",
    category: "Forex",
    fallbackUrl: "https://feeds.feedburner.com/dailyfx/market-news",
  },
  {
    id: "reuters_markets",
    name: "Reuters Markets",
    url: "https://feeds.reuters.com/reuters/businessNews",
    category: "Global",
  },
  {
    id: "ft_markets",
    name: "Financial Times",
    url: "https://www.ft.com/rss/home/uk",
    category: "Global",
  },

  // ── Indian Business News ──────────────────────────────────────────────────
  {
    id: "moneycontrol",
    name: "MoneyControl",
    url: "https://www.moneycontrol.com/rss/latestnews.xml",
    category: "Indian Markets",
  },
  {
    id: "moneycontrol_markets",
    name: "MoneyControl Markets",
    url: "https://www.moneycontrol.com/rss/marketreports.xml",
    category: "Indian Markets",
  },
  {
    id: "cnbctv18",
    name: "CNBC TV18",
    url: "https://www.cnbctv18.com/rss/business.xml",
    category: "Indian Markets",
  },
  {
    id: "economic_times",
    name: "Economic Times",
    url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
    category: "Indian Markets",
  },
  {
    id: "et_economy",
    name: "ET Economy",
    url: "https://economictimes.indiatimes.com/news/economy/rssfeeds/1373380680.cms",
    category: "Policy",
  },
  {
    id: "business_standard",
    name: "Business Standard",
    url: "https://www.business-standard.com/rss/markets-106.rss",
    category: "Indian Markets",
  },
  {
    id: "mint_markets",
    name: "Mint",
    url: "https://www.livemint.com/rss/markets",
    category: "Indian Markets",
  },
  {
    id: "mint_economy",
    name: "Mint Economy",
    url: "https://www.livemint.com/rss/economy",
    category: "Policy",
  },
  {
    id: "hindu_business",
    name: "The Hindu BusinessLine",
    url: "https://www.thehindubusinessline.com/feeder/default.rss",
    category: "Indian Markets",
  },
  {
    id: "ndtv_profit",
    name: "NDTV Profit",
    url: "https://feeds.feedburner.com/ndtvprofit-latest",
    category: "Indian Markets",
  },

  // ── Commodities ───────────────────────────────────────────────────────────
  {
    id: "oilprice",
    name: "OilPrice.com",
    url: "https://oilprice.com/rss/main",
    category: "Commodity",
  },

  // ── Global / US Markets ───────────────────────────────────────────────────
  {
    id: "investing_com",
    name: "Investing.com",
    url: "https://www.investing.com/rss/news.rss",
    category: "Global",
  },
  {
    id: "marketwatch",
    name: "MarketWatch",
    url: "https://feeds.marketwatch.com/marketwatch/topstories/",
    category: "Global",
  },
];

// ─── CORS Headers ─────────────────────────────────────────────────────────────
// These allow your frontend (any origin) to call this worker.
// For production, replace "*" with your actual site URL for security.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",        // Change to "https://yourdomain.com" in prod
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json",
};

// ─── Main Handler ─────────────────────────────────────────────────────────────
export default {
  async fetch(request, env, ctx) {
    // Handle CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    // Route: GET /feeds?sources=moneycontrol,cnbctv18&limit=10
    if (url.pathname === "/feeds" || url.pathname === "/") {
      return handleFeedsRequest(url);
    }

    // Route: GET /sources  →  list all available sources
    if (url.pathname === "/sources") {
      return jsonResponse(
        RSS_FEEDS.map(({ id, name, category }) => ({ id, name, category }))
      );
    }

    return jsonResponse({ error: "Not found. Use /feeds or /sources" }, 404);
  },
};

// ─── Feed Request Handler ─────────────────────────────────────────────────────
async function handleFeedsRequest(url) {
  // Parse query params
  const sourcesParam = url.searchParams.get("sources"); // comma-separated feed IDs
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "8"), 30);

  // Decide which feeds to fetch
  let feedsToFetch = RSS_FEEDS;
  if (sourcesParam) {
    const requested = sourcesParam.split(",").map((s) => s.trim().toLowerCase());
    feedsToFetch = RSS_FEEDS.filter((f) => requested.includes(f.id));
    if (!feedsToFetch.length) {
      return jsonResponse({ error: "No matching sources found", availableSources: RSS_FEEDS.map(f => f.id) }, 400);
    }
  }

  // Fetch all feeds in parallel (Cloudflare handles this very efficiently)
  const results = await Promise.allSettled(
    feedsToFetch.map((feed) => fetchAndParseFeed(feed, limit))
  );

  // Collect successful results
  const articles = [];
  const errors = [];

  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      articles.push(...result.value);
    } else {
      errors.push({ source: feedsToFetch[i].name, error: result.reason?.message || "Unknown error" });
    }
  });

  // Sort by date descending, newest first
  articles.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));

  return jsonResponse({
    success: true,
    count: articles.length,
    fetchedAt: new Date().toISOString(),
    articles: articles.slice(0, limit * feedsToFetch.length), // cap total
    errors: errors.length ? errors : undefined,
  });
}

// ─── Fetch & Parse a Single RSS Feed ─────────────────────────────────────────
async function fetchAndParseFeed(feed, limit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000); // 5s timeout

  let response;
  try {
    response = await fetch(feed.url, {
      signal: controller.signal,
      headers: {
        // Polite user agent — some servers block default CF UA
        "User-Agent": "BazaarPulse/1.0 RSS Reader (financial news aggregator)",
        "Accept": "application/rss+xml, application/xml, text/xml, */*",
      },
    });
  } catch (err) {
    // Try fallback URL if defined
    if (feed.fallbackUrl) {
      response = await fetch(feed.fallbackUrl, {
        headers: { "User-Agent": "BazaarPulse/1.0 RSS Reader" },
      });
    } else {
      throw err;
    }
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${feed.name}`);
  }

  const xml = await response.text();
  return parseRSS(xml, feed, limit);
}

// ─── RSS / Atom XML Parser ────────────────────────────────────────────────────
// Pure string-based parser — no DOM APIs available in Workers.
function parseRSS(xml, feed, limit) {
  const articles = [];

  // Detect format: RSS vs Atom
  const isAtom = xml.includes("<feed") && xml.includes("xmlns=\"http://www.w3.org/2005/Atom\"");

  // Pick the right item tag
  const itemTag = isAtom ? "entry" : "item";
  const items = extractTags(xml, itemTag).slice(0, limit);

  for (const item of items) {
    try {
      const title    = decodeEntities(extractTag(item, "title"));
      const link     = extractTag(item, "link") ||
                       extractAttr(item, "link", "href"); // Atom uses <link href="..."/>
      const desc     = decodeEntities(stripHtml(extractTag(item, "description") ||
                                                extractTag(item, "summary") ||
                                                extractTag(item, "content")));
      const pubDate  = extractTag(item, "pubDate") ||
                       extractTag(item, "published") ||
                       extractTag(item, "updated") ||
                       new Date().toISOString();
      const category = extractTag(item, "category") || feed.category;
      const author   = extractTag(item, "author") ||
                       extractTag(item, "dc:creator") || "";

      if (!title) continue; // skip empty items

      articles.push({
        id:          slugify(title).slice(0, 60) + "-" + Date.now(),
        source:      feed.name,
        sourceId:    feed.id,
        category:    feed.category,
        headline:    title.slice(0, 200),
        summary:     desc.slice(0, 400),
        url:         link,
        publishedAt: parseDate(pubDate),
        timeAgo:     timeAgo(parseDate(pubDate)),
        author:      author.replace(/<[^>]+>/g, "").trim(),
        tags:        category ? [category] : [],
      });
    } catch (_) {
      // Skip malformed items silently
    }
  }

  return articles;
}

// ─── XML Helpers ──────────────────────────────────────────────────────────────

/** Extract all occurrences of <tag>...</tag> */
function extractTags(xml, tag) {
  const results = [];
  const openTag  = `<${tag}`;
  const closeTag = `</${tag}>`;
  let start = 0;
  while (true) {
    const open = xml.indexOf(openTag, start);
    if (open === -1) break;
    const close = xml.indexOf(closeTag, open);
    if (close === -1) break;
    results.push(xml.slice(open, close + closeTag.length));
    start = close + closeTag.length;
  }
  return results;
}

/** Extract the text content of the FIRST <tag>...</tag> in a string */
function extractTag(xml, tag) {
  const openTag  = `<${tag}`;
  const closeTag = `</${tag}>`;
  const open = xml.indexOf(openTag);
  if (open === -1) return "";
  const contentStart = xml.indexOf(">", open) + 1;
  const close = xml.indexOf(closeTag, contentStart);
  if (close === -1) return "";
  let content = xml.slice(contentStart, close).trim();
  // Unwrap CDATA
  if (content.startsWith("<![CDATA[")) {
    content = content.slice(9, content.lastIndexOf("]]>")).trim();
  }
  return content;
}

/** Extract a specific attribute from a self-closing tag like <link href="..."/> */
function extractAttr(xml, tag, attr) {
  const re = new RegExp(`<${tag}[^>]+${attr}="([^"]+)"`, "i");
  const m = xml.match(re);
  return m ? m[1] : "";
}

/** Strip HTML tags from a string */
function stripHtml(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Decode common HTML entities */
function decodeEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .trim();
}

// ─── Date Helpers ─────────────────────────────────────────────────────────────
function parseDate(str) {
  try {
    const d = new Date(str);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function timeAgo(isoStr) {
  const diffMs  = Date.now() - new Date(isoStr).getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1)   return "just now";
  if (diffMin < 60)  return `${diffMin}m ago`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24)    return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD}d ago`;
}

// ─── Misc Utils ───────────────────────────────────────────────────────────────
function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: CORS_HEADERS,
  });
}
