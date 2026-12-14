// RSS 2.0 XML 生成器
import { encodeXML } from "./utils.js";

export function buildRSS(feedConfig, items, now = new Date()) {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${encodeXML(feedConfig.title)}</title>`,
    `    <link>${encodeXML(feedConfig.siteUrl || feedConfig.fetch.url)}</link>`,
    `    <description>${encodeXML(feedConfig.description || feedConfig.title)}</description>`,
    `    <lastBuildDate>${now.toUTCString()}</lastBuildDate>`,
    `    <atom:link href="${encodeXML(feedConfig.publicUrl || "")}" rel="self" type="application/rss+xml"/>`,
  ];

  for (const item of items) {
    if (!item.title && !item.url) continue;
    parts.push("    <item>");
    parts.push(`      <title>${encodeXML(item.title || "")}</title>`);
    parts.push(`      <link>${encodeXML(item.url || "")}</link>`);
    parts.push(`      <guid isPermaLink="false">${encodeXML(item.url || item.title || "")}</guid>`);
    if (item.date) parts.push(`      <pubDate>${item.date}</pubDate>`);
    if (item.summary) {
      parts.push(`      <description>${encodeXML(item.summary)}</description>`);
    }
    parts.push("    </item>");
  }

  parts.push("  </channel>");
  parts.push("</rss>");
  return parts.join("\n");
}
