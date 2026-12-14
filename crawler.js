// 抓取模块：支持 HTML + CSS 选择器、JSON 接口、已有 RSS 透传
import { load } from "cheerio";
import { HttpsProxyAgent } from "https-proxy-agent";

const DEFAULT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; SupplyChainRSS/1.0; +https://github.com/supplychain-hot)",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

// ── 代理支持 ────────────────────────────────────────────────────────────────────

function getProxyAgent(url) {
  const u = new URL(url);
  const proxy = (u.protocol === "https:" ? process.env.HTTPS_PROXY : process.env.HTTP_PROXY)
    || (u.protocol === "https:" ? process.env.https_proxy : process.env.http_proxy);
  if (!proxy) return null;

  // NO_PROXY 例外（localhost 等）
  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (noProxy.some((p) => u.hostname === p || u.hostname.endsWith("." + p))) return null;

  return new HttpsProxyAgent(proxy);
}

// ── 对外入口 ────────────────────────────────────────────────────────────────────

export async function crawlFeed(config) {
  try {
    const fetchConfig = config.fetch;
    const headers = { ...DEFAULT_HEADERS, ...(fetchConfig.headers || {}) };
    const agent = getProxyAgent(fetchConfig.url);
    const fetchOpts = { headers, redirect: "follow" };
    if (agent) fetchOpts.agent = agent;
    const res = await fetch(fetchConfig.url, fetchOpts);

    if (!res.ok) {
      console.error(`[${config.slug}] HTTP ${res.status} ${res.statusText}`);
      return { items: [], error: `HTTP ${res.status}` };
    }

    const contentType = res.headers.get("content-type") || "";

    if (fetchConfig.type === "rss" || contentType.includes("rss") || contentType.includes("xml")) {
      return await parseExistingRSS(await res.text(), config);
    }
    if (fetchConfig.type === "json" || contentType.includes("json")) {
      return parseJSON(await res.json(), config);
    }
    return parseHTML(await res.text(), config, fetchConfig.url);
  } catch (e) {
    console.error(`[${config.slug}] 抓取失败: ${e.message}`);
    return { items: [], error: e.message };
  }
}

// ── HTML + CSS 选择器 ───────────────────────────────────────────────────────────

function parseHTML(html, config, baseUrl) {
  const $ = load(html);
  const fc = config.fetch;
  const items = [];

  const nodes = $(fc.itemSelector).toArray();

  for (const node of nodes.slice(0, fc.maxItems || 30)) {
    const el = $(node);

    let title = "";
    if (fc.titleSelector) {
      const t = el.find(fc.titleSelector).first();
      title = t.attr("title") || t.text().trim();
    } else {
      title = el.text().trim();
    }

    let url = "";
    if (fc.linkSelector) {
      const a = el.find(fc.linkSelector).first();
      url = a.attr("href") || "";
    } else {
      const a = el.find("a").first();
      url = a.attr("href") || "";
    }
    url = resolveUrl(url, baseUrl);

    let date = "";
    if (fc.dateSelector) {
      const d = el.find(fc.dateSelector).first();
      date = d.attr("datetime") || d.attr("time") || d.text().trim();
    } else {
      // 尝试从常见时间元素拿
      const timeEl = el.find("time").first();
      if (timeEl.length) {
        date = timeEl.attr("datetime") || timeEl.text().trim();
      }
    }

    let summary = "";
    if (fc.summarySelector) {
      const s = el.find(fc.summarySelector).first();
      summary = s.text().trim().slice(0, 300);
    }

    if (title && url) {
      items.push({
        title,
        url,
        date: parseDate(date),
        summary,
      });
    }
  }

  // 按日期倒序
  items.sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  console.log(`[${config.slug}] HTML 抓到 ${items.length} 条`);
  return { items };
}

// ── JSON 接口 ──────────────────────────────────────────────────────────────────

function parseJSON(data, config) {
  const fc = config.fetch;
  // 从嵌套路径拿数组
  const itemsArr = fc.itemsPath
    ? fc.itemsPath.split(".").reduce((obj, key) => obj?.[key], data)
    : data;

  if (!Array.isArray(itemsArr)) {
    console.error(`[${config.slug}] JSON 不是数组（itemsPath: ${fc.itemsPath || "root"}）`);
    return { items: [] };
  }

  const items = itemsArr.slice(0, fc.maxItems || 30).map((raw) => {
    const title = firstNonEmpty(raw, fc.titlePaths || ["title", "name", "headline"]);
    let url = firstNonEmpty(raw, fc.urlPaths || ["url", "link", "href", "source_url"]);
    if (fc.urlTemplate && url && !/^https?:\/\//.test(url)) {
      url = fc.urlTemplate.replace("{url}", url);
    }
    const dateRaw = firstNonEmpty(raw, fc.datePaths || ["published_at", "pub_date", "created_at", "time", "date"]);
    const summary = firstNonEmpty(raw, fc.summaryPaths || ["summary", "description", "intro"]);

    return {
      title: String(title || "").trim(),
      url: url || "",
      date: parseDate(String(dateRaw || "")),
      summary: summary ? String(summary).trim().slice(0, 300) : "",
    };
  }).filter((i) => i.title && i.url);

  items.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  console.log(`[${config.slug}] JSON 抓到 ${items.length} 条`);
  return { items };
}

function firstNonEmpty(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return null;
}

// ── 已有的 RSS/Atom 透传 ────────────────────────────────────────────────────────

function parseExistingRSS(xml, config) {
  const $ = load(xml, { xmlMode: true });
  const items = [];

  // RSS 2.0
  $("channel > item").each((_, node) => {
    const el = $(node);
    items.push({
      title: el.find("title").text().trim(),
      url: el.find("link").text().trim(),
      date: parseDate(el.find("pubDate").text() || el.find("dc\\:date").text()),
      summary: stripTags(el.find("description").text()).slice(0, 300),
    });
  });

  // Atom
  if (items.length === 0) {
    $("entry").each((_, node) => {
      const el = $(node);
      const linkEl = el.find("link[rel='alternate']").first() || el.find("link").first();
      items.push({
        title: el.find("title").text().trim(),
        url: linkEl.attr("href") || "",
        date: parseDate(el.find("published").text() || el.find("updated").text()),
        summary: stripTags(el.find("summary").text() || el.find("content").text()).slice(0, 300),
      });
    });
  }

  console.log(`[${config.slug}] RSS 透传 ${items.length} 条`);
  return { items };
}

// ── 工具函数 ────────────────────────────────────────────────────────────────────

function resolveUrl(url, base) {
  if (!url) return "";
  if (/^https?:\/\//.test(url)) return url;
  if (url.startsWith("//")) return "http:" + url;
  if (url.startsWith("/")) {
    const u = new URL(base);
    return u.origin + url;
  }
  return new URL(url, base).href;
}

function stripTags(s) {
  return (s || "").replace(/<[^>]+>/g, "").trim();
}

function parseDate(s) {
  if (!s) return "";
  // ISO / RFC822 / 各种中文格式都扔给 Date
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toUTCString();
  return "";
}
