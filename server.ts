import 'dotenv/config';
import express from 'express';
import type {Request, Response, NextFunction} from 'express';
import fs from 'fs';
import path from 'path';
import {Readable} from 'stream';
import {pipeline} from 'stream/promises';
import {fileURLToPath} from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DIST_DIR = path.resolve(__dirname, 'dist');
const HAS_DIST = fs.existsSync(path.join(DIST_DIR, 'index.html'));
const IS_PROD =
  process.env.NODE_ENV === 'production' ||
  (process.env.NODE_ENV !== 'development' && HAS_DIST);
const INSTAGRAM_SESSIONID = (process.env.INSTAGRAM_SESSIONID || '').trim();

const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'www.instagr.am',
]);

const MEDIA_HOST_SUFFIXES = [
  '.cdninstagram.com',
  '.fbcdn.net',
  '.instagram.com',
];

const MEDIA_EXACT_HOSTS = new Set([
  'cdninstagram.com',
  'fbcdn.net',
  'instagram.com',
  'www.instagram.com',
]);

const MAX_VIDEO_BYTES = 250 * 1024 * 1024; // 250 MB safety cap
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB safety cap
const MAX_HTML_BYTES = 6 * 1024 * 1024; // 6 MB safety cap
const MAX_REDIRECTS = 5;

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const CRAWLER_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const IG_WEB_APP_ID = '936619743392459';
const SHORTCODE_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function shortcodeToMediaId(shortcode: string): string | null {
  let id = 0n;
  for (const ch of shortcode) {
    const idx = SHORTCODE_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

function buildCookieHeader(extraCookies: string[]): string {
  const parts = [...extraCookies];
  if (INSTAGRAM_SESSIONID) {
    const hasSession = parts.some((p) => p.startsWith('sessionid='));
    if (!hasSession) {
      parts.push(`sessionid=${INSTAGRAM_SESSIONID}`);
    }
  }
  return parts.filter(Boolean).join('; ');
}

export interface MediaVariant {
  id: string;
  label: string;
  url: string;
  width: number;
  height: number;
  mimeType: string;
  isVideo: boolean;
}

export interface ResolvedMediaItem {
  id: string;
  shortcode: string;
  type: 'video' | 'image';
  title: string;
  author: string;
  caption: string;
  thumbnailUrl: string;
  durationSec: number | null;
  width: number;
  height: number;
  variants: MediaVariant[];
  sourceUrl: string;
  fetchedAt: number;
}

// Lightweight in-memory sliding window rate limiter
const rateBuckets = new Map<string, {count: number; resetAt: number}>();
function checkRateLimit(ip: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(ip, {count: 1, resetAt: now + windowMs});
    // Prune stale buckets periodically
    if (rateBuckets.size > 500) {
      for (const [key, val] of rateBuckets) {
        if (now > val.resetAt) rateBuckets.delete(key);
      }
    }
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

function isBlockedIpOrHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  // IPv4 literal check
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
  }
  // IPv6 private/link-local check
  if (
    host.includes(':') &&
    (host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:'))
  ) {
    return true;
  }
  return false;
}

function validateInstagramUrl(raw: string): URL | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 2048) return null;
    const withProto = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (isBlockedIpOrHost(host)) return null;
    if (!INSTAGRAM_HOSTS.has(host)) return null;
    parsed.protocol = 'https:';
    parsed.username = '';
    parsed.password = '';
    return parsed;
  } catch {
    return null;
  }
}

function validateMediaCdnUrl(raw: string): URL | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 4096) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (isBlockedIpOrHost(host)) return null;
    const isExact = MEDIA_EXACT_HOSTS.has(host);
    const hasSuffix = MEDIA_HOST_SUFFIXES.some((suffix) =>
      host.endsWith(suffix),
    );
    if (!isExact && !hasSuffix) return null;
    parsed.username = '';
    parsed.password = '';
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeFilename(raw: string, ext: string): string {
  const safeExt =
    ext === 'mp4' || ext === 'webm' || ext === 'jpg' || ext === 'webp' || ext === 'png'
      ? ext
      : 'mp4';
  const base = raw
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return `${base || 'instasaver_media'}.${safeExt}`;
}

function extractShortcode(url: URL): {shortcode: string; kind: string} | null {
  const p = url.pathname;
  const patterns: Array<[RegExp, string]> = [
    [/^\/reel\/([A-Za-z0-9_-]{5,40})/i, 'reel'],
    [/^\/reels\/([A-Za-z0-9_-]{5,40})/i, 'reel'],
    [/^\/p\/([A-Za-z0-9_-]{5,40})/i, 'p'],
    [/^\/tv\/([A-Za-z0-9_-]{5,40})/i, 'tv'],
    [/^\/[^/]+\/reel\/([A-Za-z0-9_-]{5,40})/i, 'reel'],
    [/^\/[^/]+\/p\/([A-Za-z0-9_-]{5,40})/i, 'p'],
  ];
  for (const [re, kind] of patterns) {
    const m = p.match(re);
    if (m && m[1]) {
      return {shortcode: m[1], kind};
    }
  }
  return null;
}

function decodeEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10)),
    );
}

function decodeJsonEscapes(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  } catch {
    return raw
      .replace(/\\u0026/g, '&')
      .replace(/\\u002F/g, '/')
      .replace(/\\u0025/g, '%')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&');
  }
}

function cleanUrlString(raw: string): string {
  let s = raw.trim();
  s = s.replace(/\\u0026/gi, '&');
  s = s.replace(/\\u003d/gi, '=');
  s = s.replace(/\\u002f/gi, '/');
  s = s.replace(/\\u0025/gi, '%');
  s = s.replace(/\\\//g, '/');
  s = s.replace(/\\+/g, (m) => (m.length % 2 === 1 ? '' : '\\'));
  s = decodeEntities(s);
  return s;
}

async function fetchWithSafeRedirects(
  startUrl: URL,
  headers: Record<string, string>,
  validator: (raw: string) => URL | null,
  timeoutMs: number,
): Promise<{response: globalThis.Response; finalUrl: URL}> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: globalThis.Response;
    try {
      response = await fetch(current.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = response.headers.get('location');
      if (!location) {
        return {response, finalUrl: current};
      }
      const nextRaw = new URL(location, current).toString();
      const validated = validator(nextRaw);
      if (!validated) {
        throw new Error('Blocked redirect target.');
      }
      current = validated;
      continue;
    }

    return {response, finalUrl: current};
  }
  throw new Error('Too many redirects.');
}

async function readTextLimited(
  response: globalThis.Response,
  maxBytes: number,
): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

function qualityLabel(width: number, height: number, index: number): string {
  const maxDim = Math.max(width, height);
  const minDim = Math.min(width, height);
  if (minDim >= 1080 || maxDim >= 1920) return '1080p Full HD';
  if (minDim >= 720 || maxDim >= 1280) return '720p HD';
  if (minDim >= 540 || maxDim >= 960) return '540p High';
  if (minDim >= 360 || maxDim >= 640) return '480p Standard';
  if (index === 0) return 'Original HD';
  return `Quality ${index + 1}`;
}

function parseMetaTag(html: string, prop: string): string {
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`,
    'i',
  );
  const m1 = html.match(re1);
  if (m1?.[1]) return decodeEntities(m1[1]);
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`,
    'i',
  );
  const m2 = html.match(re2);
  if (m2?.[1]) return decodeEntities(m2[1]);
  return '';
}

function extractCandidatesFromObject(
  node: unknown,
  found: {
    videos: Array<{url: string; width: number; height: number}>;
    images: Array<{url: string; width: number; height: number}>;
    author: string;
    caption: string;
    durationSec: number | null;
  },
  depth = 0,
): void {
  if (!node || typeof node !== 'object' || depth > 18) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      extractCandidatesFromObject(item, found, depth + 1);
    }
    return;
  }

  const obj = node as Record<string, unknown>;

  if (Array.isArray(obj.video_versions)) {
    for (const v of obj.video_versions) {
      if (v && typeof v === 'object') {
        const vo = v as Record<string, unknown>;
        if (typeof vo.url === 'string') {
          const cleaned = cleanUrlString(vo.url);
          if (validateMediaCdnUrl(cleaned)) {
            found.videos.push({
              url: cleaned,
              width: Number(vo.width) || 0,
              height: Number(vo.height) || 0,
            });
          }
        }
      }
    }
  }

  if (typeof obj.video_url === 'string') {
    const cleaned = cleanUrlString(obj.video_url);
    if (validateMediaCdnUrl(cleaned)) {
      const dims =
        obj.dimensions && typeof obj.dimensions === 'object'
          ? (obj.dimensions as Record<string, unknown>)
          : null;
      found.videos.push({
        url: cleaned,
        width: Number(dims?.width || obj.original_width || 0),
        height: Number(dims?.height || obj.original_height || 0),
      });
    }
  }

  if (typeof obj.video_duration === 'number' && !found.durationSec) {
    found.durationSec = Math.round(obj.video_duration);
  }

  if (typeof obj.display_url === 'string') {
    const cleaned = cleanUrlString(obj.display_url);
    if (validateMediaCdnUrl(cleaned)) {
      const dims =
        obj.dimensions && typeof obj.dimensions === 'object'
          ? (obj.dimensions as Record<string, unknown>)
          : null;
      found.images.push({
        url: cleaned,
        width: Number(dims?.width || 0),
        height: Number(dims?.height || 0),
      });
    }
  }

  if (typeof obj.thumbnail_src === 'string') {
    const cleaned = cleanUrlString(obj.thumbnail_src);
    if (validateMediaCdnUrl(cleaned)) {
      found.images.push({url: cleaned, width: 0, height: 0});
    }
  }

  if (obj.image_versions2 && typeof obj.image_versions2 === 'object') {
    const iv = obj.image_versions2 as Record<string, unknown>;
    if (Array.isArray(iv.candidates)) {
      for (const c of iv.candidates) {
        if (c && typeof c === 'object') {
          const co = c as Record<string, unknown>;
          if (typeof co.url === 'string') {
            const cleaned = cleanUrlString(co.url);
            if (validateMediaCdnUrl(cleaned)) {
              found.images.push({
                url: cleaned,
                width: Number(co.width) || 0,
                height: Number(co.height) || 0,
              });
            }
          }
        }
      }
    }
  }

  if (!found.author) {
    if (obj.owner && typeof obj.owner === 'object') {
      const o = obj.owner as Record<string, unknown>;
      if (typeof o.username === 'string' && o.username.trim()) {
        found.author = o.username.trim();
      }
    } else if (obj.user && typeof obj.user === 'object') {
      const u = obj.user as Record<string, unknown>;
      if (typeof u.username === 'string' && u.username.trim()) {
        found.author = u.username.trim();
      }
    }
  }

  if (!found.caption) {
    if (
      obj.edge_media_to_caption &&
      typeof obj.edge_media_to_caption === 'object'
    ) {
      const edges = (obj.edge_media_to_caption as Record<string, unknown>).edges;
      if (Array.isArray(edges) && edges[0] && typeof edges[0] === 'object') {
        const edgeNode = (edges[0] as Record<string, unknown>).node;
        if (
          edgeNode &&
          typeof edgeNode === 'object' &&
          typeof (edgeNode as Record<string, unknown>).text === 'string'
        ) {
          found.caption = String((edgeNode as Record<string, unknown>).text);
        }
      }
    } else if (obj.caption && typeof obj.caption === 'object') {
      const c = obj.caption as Record<string, unknown>;
      if (typeof c.text === 'string' && c.text.trim()) {
        found.caption = c.text.trim();
      }
    }
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      extractCandidatesFromObject(val, found, depth + 1);
    }
  }
}

function parseInstagramHtml(
  html: string,
  shortcode: string,
  sourceUrl: string,
): ResolvedMediaItem | null {
  const found = {
    videos: [] as Array<{url: string; width: number; height: number}>,
    images: [] as Array<{url: string; width: number; height: number}>,
    author: '',
    caption: '',
    durationSec: null as number | null,
  };

  // 1. Parse embedded JSON script tags
  const scriptRegex =
    /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = scriptRegex.exec(html)) !== null) {
    const body = scriptMatch[1]?.trim();
    if (!body || body.length < 20) continue;
    if (
      !body.includes('video_url') &&
      !body.includes('video_versions') &&
      !body.includes('shortcode_media') &&
      !body.includes('display_url')
    ) {
      continue;
    }
    try {
      const parsed = JSON.parse(body);
      extractCandidatesFromObject(parsed, found);
    } catch {
      // Ignore malformed script blocks
    }
  }

  // 2. Parse embed contextJSON payload (used by /embed/captioned/)
  const contextMatch = html.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
  if (contextMatch?.[1]) {
    try {
      const unescaped = JSON.parse(`"${contextMatch[1]}"`);
      const parsed = JSON.parse(unescaped);
      extractCandidatesFromObject(parsed, found);
    } catch {
      // Ignore
    }
  }

  // 3. Regex fallback for video_url in inline scripts
  const videoUrlPatterns = [
    /"video_url"\s*:\s*"((?:[^"\\]|\\.)+)"/g,
    /"contentUrl"\s*:\s*"((?:[^"\\]|\\.)+\.mp4[^"]*)"/g,
    /"video_versions"\s*:\s*\[([\s\S]{0,4000}?)\]/g,
  ];
  for (const re of videoUrlPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const raw = m[1];
      if (!raw) continue;
      if (re.source.includes('video_versions')) {
        const urlMatches = raw.matchAll(
          /"url"\s*:\s*"((?:[^"\\]|\\.)+)"[\s\S]{0,120}?"width"\s*:\s*(\d+)[\s\S]{0,120}?"height"\s*:\s*(\d+)/g,
        );
        for (const um of urlMatches) {
          const cleaned = cleanUrlString(um[1]);
          if (validateMediaCdnUrl(cleaned)) {
            found.videos.push({
              url: cleaned,
              width: Number(um[2]) || 0,
              height: Number(um[3]) || 0,
            });
          }
        }
      } else {
        const cleaned = cleanUrlString(raw);
        if (validateMediaCdnUrl(cleaned)) {
          found.videos.push({url: cleaned, width: 0, height: 0});
        }
      }
    }
  }

  // 4. OpenGraph metadata fallback
  const ogVideo =
    parseMetaTag(html, 'og:video:secure_url') ||
    parseMetaTag(html, 'og:video') ||
    parseMetaTag(html, 'twitter:player:stream');
  if (ogVideo) {
    const cleaned = cleanUrlString(ogVideo);
    if (validateMediaCdnUrl(cleaned)) {
      const w = Number(parseMetaTag(html, 'og:video:width')) || 0;
      const h = Number(parseMetaTag(html, 'og:video:height')) || 0;
      found.videos.push({url: cleaned, width: w, height: h});
    }
  }

  const ogImage = parseMetaTag(html, 'og:image');
  if (ogImage) {
    const cleaned = cleanUrlString(ogImage);
    if (validateMediaCdnUrl(cleaned)) {
      found.images.push({url: cleaned, width: 0, height: 0});
    }
  }

  // Author fallback from embed HTML or og:title
  if (!found.author) {
    const embedAuthor = html.match(/class="UsernameText"[^>]*>([^<]+)</i);
    if (embedAuthor?.[1]) {
      found.author = decodeEntities(embedAuthor[1].trim());
    } else {
      const ogTitle = parseMetaTag(html, 'og:title');
      const m = ogTitle.match(/^([^:(\n]+?)(?:\s+on Instagram|\s*\(@([^)]+)\))/i);
      if (m?.[2]) found.author = m[2].trim();
      else if (m?.[1]) found.author = m[1].trim();
    }
  }

  if (!found.caption) {
    const ogDesc = parseMetaTag(html, 'og:description');
    if (ogDesc) found.caption = ogDesc.trim();
  }

  // Deduplicate videos and sort highest resolution first
  const seenVideo = new Set<string>();
  const uniqueVideos = found.videos
    .filter((v) => {
      if (!validateMediaCdnUrl(v.url)) return false;
      const key = v.url.split('?')[0];
      if (seenVideo.has(key)) return false;
      seenVideo.add(key);
      return true;
    })
    .sort((a, b) => b.width * b.height - a.width * a.height);

  // Deduplicate images and sort highest resolution first
  const seenImage = new Set<string>();
  const uniqueImages = found.images
    .filter((im) => {
      if (!validateMediaCdnUrl(im.url)) return false;
      const key = im.url.split('?')[0];
      if (seenImage.has(key)) return false;
      seenImage.add(key);
      return true;
    })
    .sort((a, b) => b.width * b.height - a.width * a.height);

  if (uniqueVideos.length === 0 && uniqueImages.length === 0) {
    return null;
  }

  const isVideo = uniqueVideos.length > 0;
  const thumbnailUrl = uniqueImages[0]?.url || '';
  const variants: MediaVariant[] = isVideo
    ? uniqueVideos.slice(0, 4).map((v, idx) => ({
        id: `v-${idx}`,
        label: qualityLabel(v.width, v.height, idx),
        url: v.url,
        width: v.width,
        height: v.height,
        mimeType: 'video/mp4',
        isVideo: true,
      }))
    : uniqueImages.slice(0, 3).map((im, idx) => ({
        id: `i-${idx}`,
        label: idx === 0 ? 'Original Quality' : `Resolution ${idx + 1}`,
        url: im.url,
        width: im.width,
        height: im.height,
        mimeType: 'image/jpeg',
        isVideo: false,
      }));

  const primary = variants[0];
  const rawTitle = found.caption
    ? decodeJsonEscapes(found.caption).slice(0, 72)
    : `Instagram ${isVideo ? 'Video' : 'Photo'} (${shortcode})`;

  return {
    id: `${shortcode}-${Date.now()}`,
    shortcode,
    type: isVideo ? 'video' : 'image',
    title: rawTitle.replace(/\s+/g, ' ').trim(),
    author: found.author ? found.author.replace(/^@/, '') : 'instagram',
    caption: found.caption ? found.caption.slice(0, 500) : '',
    thumbnailUrl,
    durationSec: found.durationSec,
    width: primary.width || uniqueImages[0]?.width || 0,
    height: primary.height || uniqueImages[0]?.height || 0,
    variants,
    sourceUrl,
    fetchedAt: Date.now(),
  };
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({limit: '32kb'}));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ok: true});
});

app.post('/api/resolve', async (req: Request, res: Response) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(clientIp, 30, 60_000)) {
    res.status(429).json({
      error: 'Too many requests. Please wait a moment and try again.',
    });
    return;
  }

  const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
  const parsedInput = validateInstagramUrl(rawUrl);
  if (!parsedInput) {
    res.status(400).json({
      error:
        'Please paste a valid public Instagram link (reel, post, or TV URL).',
    });
    return;
  }

  try {
    let targetUrl = parsedInput;
    let info = extractShortcode(targetUrl);

    // Follow redirects for share links or instagr.am short links
    if (!info) {
      const {finalUrl} = await fetchWithSafeRedirects(
        targetUrl,
        {
          'User-Agent': DESKTOP_UA,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        validateInstagramUrl,
        10_000,
      );
      targetUrl = finalUrl;
      info = extractShortcode(targetUrl);
    }

    if (!info) {
      res.status(400).json({
        error:
          'Could not locate a post or reel ID in that URL. Try copying the direct share link.',
      });
      return;
    }

    const {shortcode, kind} = info;
    const canonicalUrl = `https://www.instagram.com/${kind}/${shortcode}/`;

    const candidates: Array<{url: string; ua: string}> = [
      {
        url: `https://www.instagram.com/reel/${shortcode}/embed/captioned/`,
        ua: DESKTOP_UA,
      },
      {
        url: `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
        ua: DESKTOP_UA,
      },
      {
        url: `https://www.instagram.com/p/${shortcode}/embed/`,
        ua: DESKTOP_UA,
      },
      {
        url: `https://www.instagram.com/${kind}/${shortcode}/`,
        ua: CRAWLER_UA,
      },
      {
        url: `https://www.instagram.com/${kind}/${shortcode}/`,
        ua: DESKTOP_UA,
      },
      {
        url: `https://www.instagram.com/${kind}/${shortcode}/`,
        ua: MOBILE_UA,
      },
    ];

    let bestImageOnly: ResolvedMediaItem | null = null;
    const handshakeCookies: string[] = [];
    let csrfToken = '';
    let lsdToken = '';

    // Strategy 0: Optional authenticated media info lookup when INSTAGRAM_SESSIONID is configured
    if (INSTAGRAM_SESSIONID) {
      const mediaId = shortcodeToMediaId(shortcode);
      if (mediaId) {
        const apiUrl = validateInstagramUrl(
          `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
        );
        if (apiUrl) {
          try {
            const {response} = await fetchWithSafeRedirects(
              apiUrl,
              {
                'User-Agent': DESKTOP_UA,
                Accept: 'application/json',
                'X-IG-App-ID': IG_WEB_APP_ID,
                Cookie: buildCookieHeader([]),
                Referer: canonicalUrl,
              },
              validateInstagramUrl,
              10_000,
            );
            if (response.ok) {
              const json = (await response.json()) as Record<string, unknown>;
              const result = parseInstagramHtml(
                `<script type="application/json">${JSON.stringify(json)}</script>`,
                shortcode,
                canonicalUrl,
              );
              if (result && result.type === 'video') {
                res.json({media: result});
                return;
              }
              if (result && !bestImageOnly) {
                bestImageOnly = result;
              }
            }
          } catch {
            // Fall through to HTML/GraphQL strategies
          }
        }
      }
    }

    // Strategy 1: Public embed, OpenGraph crawler, and page HTML strategies
    for (const candidate of candidates) {
      const candidateUrl = validateInstagramUrl(candidate.url);
      if (!candidateUrl) continue;
      try {
        const reqHeaders: Record<string, string> = {
          'User-Agent': candidate.ua,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
        };
        const cookieStr = buildCookieHeader(handshakeCookies);
        if (cookieStr) {
          reqHeaders.Cookie = cookieStr;
        }

        const {response} = await fetchWithSafeRedirects(
          candidateUrl,
          reqHeaders,
          validateInstagramUrl,
          10_000,
        );

        const setCookies =
          typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie()
            : [];
        for (const rawCookie of setCookies) {
          const kv = rawCookie.split(';')[0]?.trim();
          if (kv && !handshakeCookies.includes(kv)) {
            handshakeCookies.push(kv);
            if (kv.startsWith('csrftoken=') && !csrfToken) {
              csrfToken = kv.slice('csrftoken='.length);
            }
          }
        }

        if (!response.ok) continue;
        const html = await readTextLimited(response, MAX_HTML_BYTES);
        if (!lsdToken) {
          const lsdMatch = html.match(/"LSD",\[\],\{"token":"([^"]+)"/);
          if (lsdMatch?.[1]) lsdToken = lsdMatch[1];
        }

        const result = parseInstagramHtml(html, shortcode, canonicalUrl);
        if (result && result.type === 'video') {
          res.json({media: result});
          return;
        }
        if (result && !bestImageOnly) {
          bestImageOnly = result;
        }
      } catch {
        // Try next extraction strategy cleanly
      }
    }

    // Strategy 2: GraphQL query using handshake CSRF & LSD tokens
    if (csrfToken || INSTAGRAM_SESSIONID) {
      const docIds = ['8845758582119845', '10015901848480474', '7950326061742207'];
      for (const docId of docIds) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8_000);
        try {
          const vars = encodeURIComponent(
            JSON.stringify({
              shortcode,
              fetch_tagged_user_count: null,
              hoisted_comment_id: null,
              hoisted_reply_id: null,
            }),
          );
          const lsd = lsdToken || 'AVqbxe3J_YA';
          const gqlRes = await fetch('https://www.instagram.com/graphql/query', {
            method: 'POST',
            headers: {
              'User-Agent': DESKTOP_UA,
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-IG-App-ID': IG_WEB_APP_ID,
              'X-CSRFToken': csrfToken,
              'X-FB-LSD': lsd,
              'X-ASBD-ID': '129477',
              Origin: 'https://www.instagram.com',
              Referer: canonicalUrl,
              Cookie: buildCookieHeader(handshakeCookies),
              'Sec-Fetch-Site': 'same-origin',
              'Sec-Fetch-Mode': 'cors',
              'Sec-Fetch-Dest': 'empty',
            },
            body: `variables=${vars}&doc_id=${docId}&lsd=${encodeURIComponent(lsd)}`,
            signal: controller.signal,
          });
          if (!gqlRes.ok) continue;
          const jsonText = await readTextLimited(gqlRes, MAX_HTML_BYTES);
          const result = parseInstagramHtml(
            `<script type="application/json">${jsonText}</script>`,
            shortcode,
            canonicalUrl,
          );
          if (result && result.type === 'video') {
            res.json({media: result});
            return;
          }
          if (result && !bestImageOnly) {
            bestImageOnly = result;
          }
        } catch {
          // Continue trying next docId
        } finally {
          clearTimeout(timer);
        }
      }
    }

    if (bestImageOnly) {
      res.json({media: bestImageOnly});
      return;
    }

    res.status(404).json({
      error:
        'Instagram restricted direct access to this link (private account, removed post, or temporary limit). You can still import any downloaded video file below for offline playback.',
    });
  } catch (err) {
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? 'The request timed out while contacting Instagram. Please try again.'
        : 'Unable to fetch this Instagram link right now. You can retry or import a local video file.';
    res.status(502).json({error: message});
  }
});

async function streamProxyMedia(
  req: Request,
  res: Response,
  kind: 'video' | 'image',
): Promise<void> {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(clientIp, kind === 'video' ? 40 : 120, 60_000)) {
    res.status(429).json({error: 'Too many media requests. Please wait.'});
    return;
  }

  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const target = validateMediaCdnUrl(rawUrl);
  if (!target) {
    res.status(400).json({error: 'Invalid or disallowed media URL.'});
    return;
  }

  const wantsDownload = req.query.download === '1';
  const rawFilename =
    typeof req.query.filename === 'string' ? req.query.filename : '';

  const abortController = new AbortController();
  const cleanup = () => {
    if (!res.writableEnded && !abortController.signal.aborted) {
      abortController.abort();
    }
  };
  res.on('close', cleanup);

  const connectTimer = setTimeout(() => abortController.abort(), 25_000);

  try {
    const headers: Record<string, string> = {
      'User-Agent': DESKTOP_UA,
      Accept: kind === 'video' ? 'video/mp4,video/*;q=0.9,*/*;q=0.5' : 'image/*',
      Referer: 'https://www.instagram.com/',
    };

    const range = req.headers.range;
    if (kind === 'video' && typeof range === 'string' && /^bytes=\d*-\d*$/.test(range)) {
      headers.Range = range;
    }

    let current = target;
    let upstream: globalThis.Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      upstream = await fetch(current.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: abortController.signal,
      });
      if (
        upstream.status === 301 ||
        upstream.status === 302 ||
        upstream.status === 303 ||
        upstream.status === 307 ||
        upstream.status === 308
      ) {
        const location = upstream.headers.get('location');
        if (!location) break;
        const nextUrl = validateMediaCdnUrl(new URL(location, current).toString());
        if (!nextUrl) {
          res.status(403).json({error: 'Disallowed media redirect host.'});
          return;
        }
        current = nextUrl;
        continue;
      }
      break;
    }

    clearTimeout(connectTimer);

    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      res.status(upstream?.status === 404 ? 404 : 502).json({
        error: 'The media link expired or could not be streamed. Resolve the post again.',
      });
      return;
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const expectedPrefix = kind === 'video' ? 'video/' : 'image/';
    const allowedFallback =
      kind === 'video' && contentType.startsWith('application/octet-stream');
    if (!contentType.startsWith(expectedPrefix) && !allowedFallback) {
      res.status(415).json({error: 'Unexpected media content type.'});
      return;
    }

    const maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    const contentLengthHeader = upstream.headers.get('content-length');
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
    if (contentLength > maxBytes) {
      res.status(413).json({error: 'Media file exceeds maximum safe size.'});
      return;
    }

    const ext = contentType.includes('webm')
      ? 'webm'
      : contentType.includes('png')
        ? 'png'
        : contentType.includes('webp')
          ? 'webp'
          : contentType.includes('jpeg') || contentType.includes('jpg')
            ? 'jpg'
            : kind === 'video'
              ? 'mp4'
              : 'jpg';

    res.status(upstream.status);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', allowedFallback ? 'video/mp4' : contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    if (contentLengthHeader && Number.isFinite(contentLength) && contentLength > 0) {
      res.setHeader('Content-Length', String(contentLength));
    }
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) {
      res.setHeader('Content-Range', contentRange);
    }
    if (kind === 'image') {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    if (wantsDownload) {
      const safeName = sanitizeFilename(rawFilename, ext);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    if (!upstream.body) {
      res.end();
      return;
    }

    // Stream directly without buffering in RAM
    const nodeStream = Readable.fromWeb(
      upstream.body as unknown as import('stream/web').ReadableStream,
    );
    let transferred = 0;
    nodeStream.on('data', (chunk: Buffer) => {
      transferred += chunk.length;
      if (transferred > maxBytes) {
        nodeStream.destroy(new Error('Stream exceeded size cap'));
      }
    });

    await pipeline(nodeStream, res);
  } catch (err) {
    clearTimeout(connectTimer);
    if (!res.headersSent) {
      const status =
        err instanceof Error && err.name === 'AbortError' ? 504 : 502;
      res.status(status).json({error: 'Media stream interrupted. Please retry.'});
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    res.off('close', cleanup);
  }
}

app.get('/api/download', (req: Request, res: Response) => {
  void streamProxyMedia(req, res, 'video');
});

app.get('/api/thumbnail', (req: Request, res: Response) => {
  void streamProxyMedia(req, res, 'image');
});

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({error: 'API endpoint not found.'});
});

// Safe error handler for malformed JSON or unexpected route errors
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;
  const status = (err as {status?: number}).status === 400 ? 400 : 500;
  res.status(status).json({
    error: status === 400 ? 'Invalid request payload.' : 'Internal server error.',
  });
});

async function startServer(): Promise<void> {
  if (!IS_PROD) {
    process.env.DISABLE_HMR = 'true';
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (HAS_DIST) {
    app.use(
      express.static(DIST_DIR, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'sw.js' ||
            base === 'manifest.webmanifest' ||
            base === 'index.html'
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({error: 'Not found'});
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `InstaSaver server (${IS_PROD ? 'production' : 'development'}) listening on http://localhost:${PORT}`,
    );
  });
}

void startServer();
