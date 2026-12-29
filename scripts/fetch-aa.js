// Fetch the Artificial Analysis Intelligence Index leaderboard and update scripts/aa-leaderboard.json.
//
// The leaderboard is fully server-side rendered: plain HTTP GET returns a <table>
// whose rows are already sorted by Intelligence Index (default filters), so no
// browser is needed. Since the 2026-11 redesign each data row has 7 cells:
//   <td><div><button><img alt="Anthropic"/>Claude Fable 5.2<!-- --> <span>Max, Default Fallback</span></button></div></td>
//   <td><div>65</div></td>                                   score ("1<!-- -->*" when estimated)
//   ... price / speed / latency / features cells ...
//   <td><div><a href="/models/<slug>">Model</a>...</div></td>
// The standalone creator column is gone (vendor now comes from the logo's
// img alt); the effort/mode subtitle span is folded back into the model name
// as "(max, ...)" — the pre-redesign SSR rendered suffixes that way, and
// update-monthly.js matches against that naming convention.
//
// The script also maintains scripts/aa-first-seen.json: the date each model first
// appeared in a snapshot (used by update-monthly.js to spot new releases). On the
// first run (file missing) every current model is marked "baseline" so historical
// entries are never mistaken for new releases.
//
// Usage: node scripts/fetch-aa.js
//          [--url <leaderboard-url>] [--out <snapshot-path>] [--first-seen <path>]
//          [--html <cached-html-path>]   (offline parsing, for tests)
// Env:  AA_HTTP_PROXY — optional proxy ("http://127.0.0.1:7897") for local runs;
//       CI runners connect directly and leave it unset.
//
// Exit 0 on success (fetchedAt is refreshed on every run so daily runs always
// commit a heartbeat; lastChangedAt only advances when entries actually change),
// exit 1 when fetching fails or the guardrails reject the parsed data.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const DEFAULT_URL = 'https://artificialanalysis.ai/leaderboards/models';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
// Public single-benchmark score keys embedded in the leaderboard's Next.js RSC
// payload (scores are 0..1 ratios on AA; stored here as 0..100 percentages).
const BENCHMARK_KEYS = ['hle-diamond', 'terminalbench-4-1', 'terminal-bench-science'];

// Guardrail bounds for the parsed snapshot. The floor is temporarily low:
// AA's Intelligence Index v5.1 rollout (2026-12-19) left only 41 of 214 listed
// models scored ("--" for the rest), so the v5.0-era floor of 50 rejected
// every daily run. Raise it back once AA backfills v5.1 scores for older models.
const MIN_ENTRIES = 30;
const MAX_ENTRIES = 400;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    args[token.slice(2)] = argv[i + 1];
    i++;
  }
  return args;
}

// Shared caches (Cloudflare) key on the full URL, and have served CI runners a
// page frozen for days, so force a cache miss with a per-request query param.
function bustCache(url) {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_=${Date.now()}`;
}

function fetchPageHTML(url) {
  const target = bustCache(url);
  const proxy = process.env.AA_HTTP_PROXY;
  if (proxy) {
    return new Promise((resolve, reject) => {
      execFile('curl', ['-s', '-m', '90', '--compressed', '--proxy', proxy, '-H', `User-Agent: ${USER_AGENT}`, '-H', 'Cache-Control: no-cache', target],
        { maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
          if (error) reject(new Error(`curl via ${proxy} failed: ${error.message}`));
          else if (!stdout || stdout.length < 10000) reject(new Error(`curl via ${proxy} returned ${stdout ? stdout.length : 0} bytes`));
          else resolve(stdout);
        });
    });
  }
  return fetch(target, { headers: { 'User-Agent': USER_AGENT, 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(120000) })
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
      return res.text();
    });
}

function unescapeEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function firstDivText(tdHtml) {
  const match = tdHtml.match(/<div[^>]*>([^<]*)<\/div>/);
  return match ? unescapeEntities(match[1]).trim() : null;
}

// Parse the SSR leaderboard HTML into scored entries (rank = display position).
function parseLeaderboard(html) {
  const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || [];
  const entries = [];
  let parsedRows = 0;
  let unscoredRows = 0;

  for (const row of rows) {
    const tds = row.match(/<td[^>]*>[\s\S]*?<\/td>/g) || [];
    if (tds.length < 7) continue;

    const modelMatch = tds[0].match(/<img[^>]*\/>\s*([^<]+)/);
    if (!modelMatch) continue;
    const baseName = unescapeEntities(modelMatch[1]).trim();
    if (!baseName || baseName === 'Model') continue;

    const subtitleMatch = tds[0].match(/<span[^>]*>([^<]*)<\/span>/);
    const subtitle = subtitleMatch ? unescapeEntities(subtitleMatch[1]).trim().toLowerCase() : '';
    const model = subtitle ? `${baseName} (${subtitle})` : baseName;

    parsedRows += 1;

    const vendorMatch = tds[0].match(/<img[^>]*\balt="([^"]+)"/);
    const vendor = vendorMatch ? unescapeEntities(vendorMatch[1]).trim() : null;

    // React hydration comments split the score from its asterisk: 1<!-- -->*
    const scoreHtml = tds[1].replace(/<!--[\s\S]*?-->/g, '');
    const scoreText = firstDivText(scoreHtml) || '';
    const scoreMatch = scoreText.match(/^(\d+(?:\.\d+)?)(\*?)$/);
    if (!scoreMatch) {
      unscoredRows += 1;
      continue;
    }

    const slugMatch = row.match(/href="\/models\/([^"/]+)"/);

    entries.push({
      rank: entries.length + 1,
      model,
      vendor: vendor || 'unknown',
      score: Number(scoreMatch[1]),
      ...(scoreMatch[2] ? { estimated: true } : {}),
      slug: slugMatch ? slugMatch[1] : null
    });
  }

  return { entries, parsedRows, unscoredRows };
}

// Extract the models JSON array embedded in Next.js App Router RSC chunks
// (self.__next_f.push([1, "..."])) and build per-benchmark sorted rankings.
function extractNextFModels(html) {
  const parts = [];
  const re = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    try {
      parts.push(JSON.parse(`"${match[1]}"`));
    } catch {
      // ignore malformed chunk
    }
  }
  if (parts.length === 0) return null;

  const payload = parts.join('');
  const marker = payload.indexOf('"modelCreatorName"');
  if (marker === -1) return null;

  const start = payload.lastIndexOf('[{"id":', marker);
  if (start === -1) return null;

  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < payload.length; i++) {
    const ch = payload[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(payload.slice(start, i + 1));
          return Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function parseBenchmarks(html, keys = BENCHMARK_KEYS) {
  const models = extractNextFModels(html);
  if (!models) return {};

  const active = models.filter(m => m && !m.deprecated && m.scores && typeof m.scores === 'object');
  const result = {};

  for (const key of keys) {
    const scored = active
      .filter(m => typeof m.scores[key] === 'number' && Number.isFinite(m.scores[key]) && m.name && m.modelCreatorName)
      .sort((a, b) => b.scores[key] - a.scores[key] || a.name.localeCompare(b.name));

    if (scored.length === 0) continue;

    result[key] = scored.map((m, index) => ({
      rank: index + 1,
      model: m.name,
      vendor: m.modelCreatorName,
      score: Math.round(m.scores[key] * 1000) / 10,
      slug: m.release && m.release.slug ? m.release.slug : null
    }));
  }

  return result;
}

// Guardrails: refuse to write data that looks like a broken parse or a site redesign.
// limits can be narrowed by tests; production keeps the module defaults.
function validateEntries(entries, limits = {}) {
  const minEntries = limits.minEntries ?? MIN_ENTRIES;
  const maxEntries = limits.maxEntries ?? MAX_ENTRIES;
  const errors = [];

  if (entries.length < minEntries || entries.length > maxEntries) {
    errors.push(`entry count ${entries.length} outside [${minEntries}, ${maxEntries}]`);
  }
  if (entries.some(e => !e.model || !e.vendor || e.vendor === 'unknown')) {
    errors.push('some entries have an empty model or vendor');
  }
  if (entries.some(e => e.slug == null)) {
    errors.push('some entries have no /models/<slug> link');
  }
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].rank !== i + 1) {
      errors.push(`rank sequence broken at index ${i}`);
      break;
    }
  }
  for (let i = 0; i < entries.length; i++) {
    const score = entries[i].score;
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      errors.push(`score out of [0,100] at rank ${entries[i].rank}: ${score}`);
      break;
    }
    if (i > 0 && score > entries[i - 1].score) {
      errors.push(`score increases at rank ${entries[i].rank}: ${entries[i - 1].score} -> ${score}`);
      break;
    }
  }

  return errors;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// Keep the first-seen map for models that disappear from the leaderboard;
// seed every currently-listed model as "baseline" when the file does not exist yet.
function updateFirstSeen(entries, firstSeenPath, today) {
  let firstSeen = {};
  if (fs.existsSync(firstSeenPath)) {
    firstSeen = JSON.parse(fs.readFileSync(firstSeenPath, 'utf8'));
  }

  const seedValue = Object.keys(firstSeen).length === 0 ? 'baseline' : today;
  for (const entry of entries) {
    if (!(entry.model in firstSeen)) {
      firstSeen[entry.model] = seedValue;
    }
  }

  const sorted = {};
  for (const model of Object.keys(firstSeen).sort()) {
    sorted[model] = firstSeen[model];
  }
  fs.writeFileSync(firstSeenPath, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
  return sorted;
}

function buildSnapshot(entries, fetchedAt, lastChangedAt, benchmarks) {
  return {
    fetchedAt,
    lastChangedAt,
    source: DEFAULT_URL,
    note: 'AA Intelligence Index leaderboard snapshot - SCORED entries only, COMPLETE for the current-models view (default filters: Status Current, sorted by Intelligence Index; unscored and deprecated models are NOT in this file). estimated=true means AA marked the score with an asterisk (incomplete/approximate). slug is the AA model-page path used by update-monthly.js. benchmarks contains public single-benchmark scores extracted from the same page RSC payload (0..100%). Auto-refreshed by scripts/fetch-aa.js (aa-daily workflow). fetchedAt is stamped on every successful fetch; lastChangedAt only advances when entries actually change (stale-cache detection signal).',
    entries,
    ...(benchmarks && Object.keys(benchmarks).length > 0 ? { benchmarks } : {})
  };
}

// Always rewrite the snapshot so fetchedAt reflects every successful fetch
// (unchanged days still produce a heartbeat commit). lastChangedAt only
// advances when the entries or benchmark scores actually changed, so a
// multi-day frozen lastChangedAt still exposes CI being served a stale cache.
function writeSnapshot(entries, outPath, fetchedAt, benchmarks) {
  let changed = true;
  let lastChangedAt = fetchedAt;
  const nextBenchmarks = benchmarks && Object.keys(benchmarks).length > 0 ? benchmarks : undefined;
  if (fs.existsSync(outPath)) {
    const current = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    const sameEntries = JSON.stringify(current.entries) === JSON.stringify(entries);
    const sameBenchmarks = JSON.stringify(current.benchmarks) === JSON.stringify(nextBenchmarks);
    if (sameEntries && sameBenchmarks) {
      changed = false;
      lastChangedAt = current.lastChangedAt || current.fetchedAt || fetchedAt;
    }
  }
  fs.writeFileSync(outPath, JSON.stringify(buildSnapshot(entries, fetchedAt, lastChangedAt, nextBenchmarks), null, 2) + '\n', 'utf8');
  return changed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = args.url || DEFAULT_URL;
  const outPath = path.resolve(args.out || path.join(__dirname, 'aa-leaderboard.json'));
  const firstSeenPath = path.resolve(args['first-seen'] || path.join(__dirname, 'aa-first-seen.json'));

  let html;
  if (args.html) {
    html = fs.readFileSync(args.html, 'utf8');
  } else {
    html = await fetchPageHTML(url);
  }

  const { entries, parsedRows, unscoredRows } = parseLeaderboard(html);
  const errors = validateEntries(entries);
  if (errors.length > 0) {
    console.error('Guardrail failures (nothing written):');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }

  const benchmarks = parseBenchmarks(html);
  if (Object.keys(benchmarks).length === 0) {
    console.warn('Warning: no public benchmark scores found in RSC payload (continuing with main entries only)');
  }

  const fetchedAt = new Date().toISOString();
  const changed = writeSnapshot(entries, outPath, fetchedAt, benchmarks);
  updateFirstSeen(entries, firstSeenPath, todayISO());

  console.log(`Fetched ${url}`);
  console.log(`  rows parsed: ${parsedRows} (scored ${entries.length}, unscored ${unscoredRows})`);
  for (const [key, list] of Object.entries(benchmarks)) {
    console.log(`  benchmark ${key}: ${list.length} scored models`);
  }
  console.log(`  first-seen map: ${fs.existsSync(firstSeenPath) ? 'updated' : 'created'} at ${firstSeenPath}`);
  console.log(changed ? `  wrote ${outPath} (entries changed)` : `  wrote ${outPath} (entries unchanged, fetchedAt refreshed)`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  BENCHMARK_KEYS,
  fetchPageHTML,
  parseLeaderboard,
  extractNextFModels,
  parseBenchmarks,
  validateEntries,
  updateFirstSeen,
  buildSnapshot,
  writeSnapshot,
  unescapeEntities
};
