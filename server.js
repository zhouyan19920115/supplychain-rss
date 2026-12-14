// SupplyChain RSS 生成器——HTTP 服务 + 定时刷新
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import cron from "node-cron";
import { crawlFeed } from "./crawler.js";
import { buildRSS } from "./rss.js";
import { log } from "./utils.js";

const PORT = process.env.PORT || 8787;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_BASE = process.env.PUBLIC_BASE || `http://localhost:${PORT}`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(path.join(__dirname, "feeds.json"), "utf-8"));

// 内存缓存：slug → { xml, items, lastCrawled, error }
const cache = new Map();
const feedSlugs = new Set();

// ── 初始化 ────────────────────────────────────────────────────────────────────

function init() {
  log(`加载 ${config.feeds.length} 个 feed 配置...`);
  for (const f of config.feeds) {
    if (!f.slug || !f.fetch?.url) {
      log(`  跳过无效配置: ${JSON.stringify(f).slice(0, 60)}`);
      continue;
    }
    feedSlugs.add(f.slug);
    const publicUrl = `${PUBLIC_BASE}/feed/${f.slug}.xml`;
    cache.set(f.slug, { xml: "", items: [], lastCrawled: null, error: null, publicUrl });

    // 每间隔定时刷新（用 cron：每分钟检查一次，到期就跑）
    const interval = f.intervalMinutes || 180;
    cron.schedule(`*/${Math.max(1, interval)} * * * *`, () => refreshFeed(f.slug));
  }

  log(`定时任务已注册，共 ${feedSlugs.size} 个 feed`);

  // 启动时立即全量抓一次（异步，不阻塞 HTTP）
  setImmediate(async () => {
    for (const f of config.feeds) {
      if (feedSlugs.has(f.slug)) {
        await refreshFeed(f.slug).catch((e) => console.error(e));
      }
    }
    log("首次抓取完成");
  });
}

// ── 刷新单个 feed ──────────────────────────────────────────────────────────────

async function refreshFeed(slug) {
  const cfg = config.feeds.find((f) => f.slug === slug);
  if (!cfg) return;

  log(`刷新 ${slug}...`);
  const result = await crawlFeed(cfg);

  const cached = cache.get(slug);
  cached.items = result.items;
  cached.lastCrawled = new Date();
  cached.error = result.error || null;

  if (result.items.length > 0) {
    cached.xml = buildRSS({ ...cfg, publicUrl: cached.publicUrl }, result.items, new Date());
  }

  return result;
}

// ── HTTP 服务 ──────────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  const urlPath = req.url?.split("?")[0] || "/";

  // 单个 feed: /feed/<slug>.xml
  const m = urlPath.match(/^\/feed\/([a-z0-9-]+)\.xml$/);
  if (m) {
    const slug = m[1];
    const cached = cache.get(slug);

    if (!cached) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Feed not found: ${slug}.xml\n可用 feed: ${[...feedSlugs].join(", ")}`);
      return;
    }

    if (!cached.xml) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Feed 还没抓到内容（首次抓取进行中或失败）。错误: ${cached.error || "暂无"}`);
      return;
    }

    const age = cached.lastCrawled ? Math.floor((Date.now() - cached.lastCrawled.getTime()) / 1000) : 9999;
    res.writeHead(200, {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": `max-age=${Math.min(300, age + 30)}`,
      "X-Last-Crawled": cached.lastCrawled ? cached.lastCrawled.toISOString() : "never",
      "X-Items": cached.items.length,
    });
    res.end(cached.xml);
    return;
  }

  // 首页：列所有可用 feed
  if (urlPath === "/" || urlPath === "/index.html") {
    const rows = config.feeds.map((f) => {
      const c = cache.get(f.slug);
      const items = c?.items.length ?? 0;
      const last = c?.lastCrawled ? c.lastCrawled.toISOString().replace("T", " ").slice(0, 19) : "还没抓";
      const err = c?.error ? ` ⚠ ${c.error}` : "";
      return `| <code>${f.slug}</code> | ${f.title} | ${items} 条 | ${last}${err} |`;
    }).join("\n");

    res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
    res.end(`# SupplyChain RSS 生成器\n\n访问 /feed/<slug>.xml 拿标准 RSS。\n\n## 可用 feeds\n\n| slug | 名称 | 条目 | 最后抓取 |\n|---|---|---|---|\n${rows}\n`);
    return;
  }

  // 手动刷新：POST /refresh/<slug>
  if (req.method === "POST" && urlPath.match(/^\/refresh\/([a-z0-9-]+)$/)) {
    const slug = urlPath.match(/^\/refresh\/([a-z0-9-]+)$/)[1];
    refreshFeed(slug).then(() => {
      const c = cache.get(slug);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, slug, items: c?.items.length, lastCrawled: c?.lastCrawled }));
    }).catch((e) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found. 试试 / 或 /feed/<slug>.xml");
});

server.listen(PORT, HOST, () => {
  log(`SupplyChain RSS 跑起来了 → http://${HOST}:${PORT}`);
  log(`  首页: http://localhost:${PORT}/`);
  log(`  Feed 示例: http://localhost:${PORT}/feed/oecd-trade.xml`);
});

init();
