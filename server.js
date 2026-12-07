import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('.', import.meta.url));
if (existsSync(join(root, '.env'))) {
  for (const line of readFileSync(join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}
const port = Number(process.env.PORT || 3000);
const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const storageBucket = process.env.SUPABASE_STORAGE_BUCKET || 'community-images';

function supabaseConfigured() { return Boolean(supabaseUrl && supabaseKey); }

async function supabaseFetch(path, options = {}) {
  if (!supabaseConfigured()) throw new Error('Supabase is not configured');
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...options,
    headers: { apikey: supabaseKey, authorization: `Bearer ${supabaseKey}`, 'content-type': 'application/json', ...(options.headers || {}) }
  });
  if (!response.ok) throw new Error(`Supabase returned ${response.status}: ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

async function uploadImage(dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return '';
  if (!supabaseConfigured()) return '';
  const match = dataUrl.match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
  if (!match) return '';
  const mime = match[1];
  const extension = mime.split('/')[1].replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');
  const path = `posts/${randomUUID()}.${extension}`;
  const response = await fetch(`${supabaseUrl}/storage/v1/object/${storageBucket}/${path}`, {
    method: 'POST',
    headers: { apikey: supabaseKey, authorization: `Bearer ${supabaseKey}`, 'content-type': mime, 'x-upsert': 'true' },
    body: Buffer.from(match[2], 'base64')
  });
  if (!response.ok) throw new Error(`Supabase image upload returned ${response.status}`);
  return `${supabaseUrl}/storage/v1/object/public/${storageBucket}/${path}`;
}

function expiryFor(category, rawDate) {
  if (category === 'open-source') return null;
  const value = cleanText(rawDate || '');
  if (!value) return null;
  const pieces = value.split(/\s+–\s+|\s+to\s+/i).filter(Boolean);
  const chosen = pieces.at(-1) || value;
  let parsed = new Date(chosen);
  if (Number.isNaN(parsed.getTime())) return null;
  if (!/[T:]\d{2}/.test(chosen) && !/\d{1,2}:\d{2}/.test(chosen)) parsed = new Date(`${chosen.replace(/\.$/, '')} 23:59:59+05:30`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

async function savePost(category, data, caption, imageDataUrl) {
  if (!supabaseConfigured()) return { saved: false, reason: 'Supabase is not configured' };
  const uploadedImageUrl = await uploadImage(imageDataUrl);
  const record = {
    category,
    title: data.title,
    topic: data.topic || '',
    description: data.description || '',
    organizer: data.organizer || '',
    technology: data.tech || '',
    event_date_text: data.date || '',
    mode: data.mode || '',
    location: data.location || '',
    eligibility: data.eligibility || '',
    source_url: data.sourceUrl,
    registration_url: data.register,
    image_url: uploadedImageUrl || data.imageUrl || '',
    caption,
    provider: data.provider || '',
    expires_at: expiryFor(category, data.rawDate || data.date),
    updated_at: new Date().toISOString()
  };
  await supabaseFetch('posts?on_conflict=category,source_url', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(record) });
  return { saved: true };
}

async function listPosts(category) {
  if (!supabaseConfigured()) return [];
  const now = new Date().toISOString();
  const params = new URLSearchParams({ select: '*', order: 'created_at.desc', or: `(expires_at.is.null,expires_at.gt.${now})` });
  if (category && category !== 'all') params.set('category', `eq.${category}`);
  return supabaseFetch(`posts?${params.toString()}`);
}

async function updatePost(id, changes) {
  const allowed = {};
  if (typeof changes.title === 'string') allowed.title = changes.title.trim();
  if (typeof changes.caption === 'string') allowed.caption = changes.caption;
  if (!Object.keys(allowed).length) throw new Error('Nothing to update');
  allowed.updated_at = new Date().toISOString();
  return supabaseFetch(`posts?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(allowed) });
}

async function deletePost(id) {
  return supabaseFetch(`posts?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 1_000_000) reject(new Error('Request too large')); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function githubRepo(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    return { owner: parts[0], repo: parts[1].replace(/\.git$/, '') };
  } catch { return null; }
}

async function githubExtract(url) {
  const repo = githubRepo(url);
  if (!repo) return null;
  const headers = { accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const base = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
  const [meta, readme] = await Promise.all([
    fetch(base, { headers }),
    fetch(`${base}/readme`, { headers })
  ]);
  if (!meta.ok) throw new Error(`GitHub returned ${meta.status}`);
  const info = await meta.json();
  let readmeText = '';
  if (readme.ok) {
    const readmeJson = await readme.json();
    if (readmeJson.content) readmeText = Buffer.from(readmeJson.content, 'base64').toString('utf8');
  }
  return { provider: 'github', title: info.full_name, url, markdown: [info.description, readmeText].filter(Boolean).join('\n\n'), meta: info };
}

async function firecrawl(url) {
  if (!process.env.FIRECRAWL_API_KEY) throw new Error('Firecrawl key is not configured');
  const response = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ url, formats: ['markdown', 'html', { type: 'json', schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The exact event, hackathon, resource, or project title.' },
        topic: { type: 'string', description: 'The specific topic, theme, tracks, or problem statement. Do not return generic marketplace boilerplate.' },
        description: { type: 'string', description: 'A concise description of what the event or project is about.' },
        date: { type: 'string', description: 'The event date and time, deadline, or validity period exactly as shown.' },
        mode: { type: 'string', description: 'Online, offline, hybrid, or the exact mode shown on the page.' },
        location: { type: 'string', description: 'The exact city, venue, or online location shown on the page.' },
        eligibility: { type: 'string', description: 'Who can participate or use this resource.' },
        technology: { type: 'string', description: 'Relevant technologies, languages, or tracks.' }
      }
    } } ] })
  });
  if (!response.ok) throw new Error(`Firecrawl returned ${response.status}`);
  const body = await response.json();
  return { provider: 'firecrawl', url, markdown: body.data?.markdown || body.markdown || '', html: body.data?.html || body.html || '', structured: body.data?.json || body.json || {}, meta: body.data?.metadata || body.metadata || {} };
}

async function apify(url) {
  if (!process.env.APIFY_API_TOKEN) throw new Error('Apify token is not configured');
  const actor = process.env.APIFY_ACTOR_ID || 'apify/website-content-crawler';
  let input = { startUrls: [{ url }], maxCrawlDepth: 0, maxCrawlPages: 1 };
  if (process.env.APIFY_ACTOR_INPUT_JSON) {
    input = JSON.parse(process.env.APIFY_ACTOR_INPUT_JSON.replaceAll('{{url}}', url));
  }
  const endpoint = `https://api.apify.com/v2/acts/${actor.replace('/', '~')}/run-sync-get-dataset-items?token=${encodeURIComponent(process.env.APIFY_API_TOKEN)}`;
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  if (!response.ok) throw new Error(`Apify returned ${response.status}`);
  const items = await response.json();
  const first = Array.isArray(items) ? items[0] || {} : items;
  return { provider: 'apify', url, markdown: first.markdown || first.text || first.content || JSON.stringify(first), html: first.html || '', meta: first.metadata || first };
}

function cleanText(value = '') {
  return String(value).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ').replace(/[#*_`]/g, '').replace(/\s+/g, ' ').trim();
}

function cleanUrl(value = '') {
  try {
    const parsed = new URL(value);
    for (const key of [...parsed.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) parsed.searchParams.delete(key);
    return parsed.toString();
  } catch { return value; }
}

function usable(value = '') {
  const text = cleanText(value);
  return /^(check the source page|check source page|not mentioned|not specified|unknown|n\/a|-|—)$/i.test(text) ? '' : text;
}

function formatDate(value = '') {
  const input = cleanText(value);
  if (!input) return '';
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) return input.replace('T', ' ').replace(/(?:Z|[+-]\d{2}:?\d{2})$/, '').trim();
  return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(parsed);
}

function jsonLd(html = '') {
  const values = [];
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const parsed = JSON.parse(match[1].trim()); values.push(...(Array.isArray(parsed) ? parsed : [parsed])); } catch { /* malformed JSON-LD is common */ }
  }
  return values.find(item => /event|hackathon|meetup/i.test(item?.['@type'] || '')) || values[0] || {};
}

function extract(scraped, requestedTitle, url) {
  const meta = scraped.meta || {};
  let structured = scraped.structured || {};
  if (typeof structured === 'string') { try { structured = JSON.parse(structured); } catch { structured = {}; } }
  const ld = jsonLd(scraped.html);
  const text = cleanText(scraped.markdown || '');
  const description = usable(structured.description || meta.description || ld.description || text.split(/\n\s*\n/)[0] || '');
  const title = usable(requestedTitle || structured.title || meta.title || ld.name || scraped.title || '') || 'Untitled community post';
  const start = ld.startDate || ld.datePublished || meta.publishedTime || '';
  const end = ld.endDate || '';
  const dateValue = structured.date || (start ? `${start}${end ? ` – ${end}` : ''}` : (text.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/i)?.[0] || ''));
  const date = dateValue.includes(' – ') ? dateValue.split(' – ').map(formatDate).join(' – ') : formatDate(dateValue);
  const location = typeof ld.location === 'string' ? ld.location : [ld.location?.name, ld.location?.address?.streetAddress, ld.location?.address?.addressLocality].filter(Boolean).join(', ');
  const mode = usable(structured.mode || (/OnlineEventAttendanceMode|online|virtual|remote/i.test(`${ld.eventAttendanceMode || ''} ${text}`) ? 'Online' : (location ? 'In person' : '')));
  const register = cleanUrl(url);
  return {
    title,
    topic: usable(structured.topic || ''),
    description: description.slice(0, 500),
    organizer: cleanText(ld.organizer?.name || ld.organizer || meta.author || ''),
    tech: usable(structured.technology || meta.programmingLanguage || meta.language || ''),
    date,
    rawDate: dateValue,
    mode,
    location: usable(structured.location || location),
    eligibility: usable(structured.eligibility || ld.audience || ld.eligibility || ''),
    register,
    sourceUrl: register,
    imageUrl: meta.ogImage || meta.image || (typeof ld.image === 'string' ? ld.image : ld.image?.url) || '',
    rawPreview: text.slice(0, 1200)
  };
}

function formatPost(category, data) {
  if (category === 'open-source') return `📦 Project: ${data.title}\nWhat it does: ${data.description}\n💡 Why it's useful: Explore the project and its documentation.\n🛠 Tech: ${data.tech || 'See the repository'}\n🔗 GitHub: ${data.sourceUrl}\n🚀 Try it: ${data.sourceUrl}`;
  if (category === 'resource') return `🧰 Resource: ${data.title}\n🎯 Benefit: ${data.description}\n👤 Eligibility: ${data.eligibility || 'Check the source page'}\n⏳ Validity: ${data.date || 'Check the source page'}\n🔗 Link: ${data.sourceUrl}`;
  if (category === 'hackathon') return `🏆 Event: ${data.title}\n💡 Topic: ${data.topic || data.description}\n📅 Date & Time: ${data.date || 'Check the source page'}\n🌐 Mode: ${data.mode || 'Check the source page'}\n📍 Location: ${data.location || 'Check the source page'}\n🔗 Register: ${data.register}`;
  return `🎟 Event: ${data.title}\n💻 Topic: ${data.topic || data.description}\n📅 Date & Time: ${data.date || 'Check the source page'}\n🌐 Mode: ${data.mode || 'Check the source page'}\n📍 Location: ${data.location || 'Check the source page'}\n🔗 Register: ${data.register}`;
}

async function generate(body) {
  if (!body.url || !/^https?:\/\//i.test(body.url)) throw new Error('Enter a valid http(s) URL');
  const category = body.category || 'devmeet';
  const attempts = [];
  let scraped;
  if (category === 'open-source') {
    try { scraped = await githubExtract(body.url); if (scraped) attempts.push('github'); } catch (error) { attempts.push(`github: ${error.message}`); }
  }
  if (!scraped) {
    try { scraped = await firecrawl(body.url); attempts.push('firecrawl'); } catch (error) { attempts.push(`firecrawl: ${error.message}`); }
  }
  if (!scraped) {
    try { scraped = await apify(body.url); attempts.push('apify'); } catch (error) { attempts.push(`apify: ${error.message}`); }
  }
  if (!scraped) throw new Error(`No provider succeeded. Tried: ${attempts.join(', ') || 'none configured'}`);
  const data = extract(scraped, body.title, body.url);
  data.provider = scraped.provider;
  const caption = formatPost(category, data);
  let persistence = { saved: false, reason: 'Supabase is not configured' };
  try { persistence = await savePost(category, data, caption, body.imageDataUrl); }
  catch (error) { persistence = { saved: false, reason: error.message }; }
  return { category, provider: scraped.provider, data, caption, attempts, persistence };
}

async function serve(req, res) {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const postMatch = requestUrl.pathname.match(/^\/api\/posts\/([^/]+)$/);
  if (postMatch && req.method === 'PATCH') {
    try { return json(res, 200, { post: (await updatePost(decodeURIComponent(postMatch[1]), await parseBody(req)))[0] }); }
    catch (error) { return json(res, 400, { error: error.message }); }
  }
  if (postMatch && req.method === 'DELETE') {
    try { await deletePost(decodeURIComponent(postMatch[1])); return json(res, 200, { deleted: true }); }
    catch (error) { return json(res, 400, { error: error.message }); }
  }
  if (req.method === 'GET' && req.url.startsWith('/api/posts')) {
    try {
      const query = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      return json(res, 200, { posts: await listPosts(query.searchParams.get('category') || 'all'), configured: supabaseConfigured() });
    } catch (error) { return json(res, 500, { error: error.message }); }
  }
  if (req.method === 'POST' && req.url === '/api/generate') {
    try { return json(res, 200, await generate(await parseBody(req))); }
    catch (error) { return json(res, 400, { error: error.message }); }
  }
  const requested = req.url === '/' ? '/index.html' : normalize(req.url || '/');
  const file = join(root, 'public', requested);
  if (!file.startsWith(join(root, 'public'))) return json(res, 404, { error: 'Not found' });
  if (!existsSync(file)) return json(res, 404, { error: 'Not found' });
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  res.writeHead(200, { 'content-type': `${types[extname(file)] || 'application/octet-stream'}; charset=utf-8` });
  res.end(await readFile(file));
}

http.createServer((req, res) => serve(req, res).catch(error => json(res, 500, { error: error.message }))).listen(port, () => console.log(`Community Curator running at http://localhost:${port}`));
