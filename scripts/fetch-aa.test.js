const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseLeaderboard,
  parseBenchmarks,
  validateEntries,
  updateFirstSeen,
  writeSnapshot
} = require('./fetch-aa');

// Mirrors the real SSR structure (2026-11 redesign): vendor logo <img alt> and
// model text (plus optional subtitle span) in the first cell, score in the
// second cell, estimated scores as "1<!-- -->*", unscored as "--".
function row(model, subtitle, vendor, score, slug) {
  const sub = subtitle ? `<!-- --> <span class="font-normal">${subtitle}</span>` : '';
  return ''
    + '<tr>'
    + `<td><div class="font-semibold"><button type="button"><img alt="${vendor}" src="/img/logos/x.svg"/>${model}${sub}<svg></svg></button></div></td>`
    + `<td><div class="text-center">${score}</div></td>`
    + '<td><div>$1.00</div></td><td><div>50</div></td><td><div>1.00</div></td><td><div>1M</div></td>'
    + `<td><div><a target="_blank" href="/models/${slug}">Model</a><a target="_blank" href="/models/${slug}/providers">Providers</a></div></td>`
    + '</tr>';
}

const HTML_FIXTURE = '<table><thead><tr><th>Model</th></tr><tr><th>Intelligence</th></tr></thead><tbody>'
  + row('Claude Opus 5', 'Max', 'Anthropic', '63', 'claude-opus-5')
  + row('Claude Opus 5', 'Xhigh', 'Anthropic', '63', 'claude-opus-5-xhigh')
  + row('GLM-5.3-Flash', null, 'Z AI', '57', 'glm-5-3-flash')
  + row('Granite 4.0 H 350M', null, 'IBM', '1<!-- -->*', 'granite-4-0-h-350m')
  + row('GPT-5.5 Pro', 'Xhigh', 'OpenAI', '--', 'gpt-5-5-pro-xhigh')
  + '</tbody></table>';

function testParseLeaderboard() {
  const { entries, parsedRows, unscoredRows } = parseLeaderboard(HTML_FIXTURE);

  assert.equal(parsedRows, 5);
  assert.equal(unscoredRows, 1);
  assert.equal(entries.length, 4);

  assert.deepEqual(entries[0], {
    rank: 1,
    model: 'Claude Opus 5 (max)',
    vendor: 'Anthropic',
    score: 63,
    slug: 'claude-opus-5'
  });
  assert.equal(entries[0].estimated, undefined);

  // hydration comment splits the asterisk from the score
  assert.deepEqual(entries[3], {
    rank: 4,
    model: 'Granite 4.0 H 350M',
    vendor: 'IBM',
    score: 1,
    estimated: true,
    slug: 'granite-4-0-h-350m'
  });
}

function testValidateEntries() {
  const good = [
    { rank: 1, model: 'A', vendor: 'X', score: 63, slug: 'a' },
    { rank: 2, model: 'B', vendor: 'X', score: 63, slug: 'b' },
    { rank: 3, model: 'C', vendor: 'Y', score: 57, slug: 'c' }
  ];
  const limits = { minEntries: 2, maxEntries: 10 };

  assert.deepEqual(validateEntries(good, limits), []);
  assert.deepEqual(validateEntries(good.slice(0, 1), limits), ['entry count 1 outside [2, 10]']);

  assert.ok(validateEntries([
    { rank: 1, model: 'A', vendor: 'X', score: 63, slug: 'a' },
    { rank: 3, model: 'C', vendor: 'Y', score: 57, slug: 'c' }
  ], limits).some(e => e.includes('rank sequence')));

  assert.ok(validateEntries([
    { rank: 1, model: 'A', vendor: 'X', score: 57, slug: 'a' },
    { rank: 2, model: 'B', vendor: 'X', score: 63, slug: 'b' }
  ], limits).some(e => e.includes('score increases')));

  assert.ok(validateEntries([
    { rank: 1, model: 'A', vendor: 'X', score: 101, slug: 'a' }
  ], limits).some(e => e.includes('[0,100]')));

  assert.ok(validateEntries([
    { rank: 1, model: 'A', vendor: 'unknown', score: 50, slug: null }
  ], limits).some(e => e.includes('vendor')));
}

function testUpdateFirstSeen() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-first-seen-'));
  const mapPath = path.join(dir, 'aa-first-seen.json');
  const entries = [
    { model: 'Model A' },
    { model: 'Model B' }
  ];

  // cold start: everything is baseline, so nothing counts as newly seen
  const cold = updateFirstSeen(entries, mapPath, '2026-08-31');
  assert.deepEqual(cold, { 'Model A': 'baseline', 'Model B': 'baseline' });

  // later runs stamp only genuinely new models, keep baseline markers and
  // retain models that already disappeared from the leaderboard
  fs.writeFileSync(mapPath, JSON.stringify({
    'Model A': 'baseline',
    'Retired Model': '2026-08-01'
  }));
  const warm = updateFirstSeen(
    [...entries, { model: 'Model C' }],
    mapPath,
    '2026-09-05'
  );
  assert.equal(warm['Model A'], 'baseline');
  assert.equal(warm['Retired Model'], '2026-08-01');
  assert.equal(warm['Model B'], '2026-09-05');
  assert.equal(warm['Model C'], '2026-09-05');
}

function testWriteSnapshot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-snapshot-'));
  const outPath = path.join(dir, 'aa-leaderboard.json');
  const entries = [{ rank: 1, model: 'A', vendor: 'X', score: 63, slug: 'a' }];

  assert.equal(writeSnapshot(entries, outPath, '2026-08-31T00:00:00Z'), true);
  assert.match(fs.readFileSync(outPath, 'utf8'), /"fetchedAt": "2026-08-31T00:00:00Z"/);
  assert.match(fs.readFileSync(outPath, 'utf8'), /"lastChangedAt": "2026-08-31T00:00:00Z"/);

  // identical entries: fetchedAt still advances (heartbeat), lastChangedAt freezes
  assert.equal(writeSnapshot(entries, outPath, '2026-09-01T00:00:00Z'), false);
  const refreshed = fs.readFileSync(outPath, 'utf8');
  assert.match(refreshed, /"fetchedAt": "2026-09-01T00:00:00Z"/);
  assert.match(refreshed, /"lastChangedAt": "2026-08-31T00:00:00Z"/);

  // pre-lastChangedAt snapshot: the old fetchedAt becomes lastChangedAt
  fs.writeFileSync(outPath, JSON.stringify({ fetchedAt: '2026-08-20T00:00:00Z', entries }));
  assert.equal(writeSnapshot(entries, outPath, '2026-09-01T00:00:00Z'), false);
  assert.match(fs.readFileSync(outPath, 'utf8'), /"lastChangedAt": "2026-08-20T00:00:00Z"/);

  assert.equal(writeSnapshot([...entries, { rank: 2, model: 'B', vendor: 'X', score: 60, slug: 'b' }], outPath, '2026-09-02T00:00:00Z'), true);
  const grown = fs.readFileSync(outPath, 'utf8');
  assert.match(grown, /"model": "B"/);
  assert.match(grown, /"lastChangedAt": "2026-09-02T00:00:00Z"/);

  // benchmark-only changes also advance lastChangedAt and persist benchmarks
  const benches = { 'hle-diamond': [{ rank: 1, model: 'A', vendor: 'X', score: 80.2, slug: 'a' }] };
  assert.equal(writeSnapshot([...entries, { rank: 2, model: 'B', vendor: 'X', score: 60, slug: 'b' }], outPath, '2026-09-03T00:00:00Z', benches), true);
  assert.equal(writeSnapshot([...entries, { rank: 2, model: 'B', vendor: 'X', score: 60, slug: 'b' }], outPath, '2026-09-04T00:00:00Z', benches), false);
  const parsedOut = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  assert.equal(parsedOut.lastChangedAt, '2026-09-03T00:00:00Z');
  assert.deepEqual(parsedOut.benchmarks, benches);
}

function testParseBenchmarks() {
  const rscModels = [
    {
      id: '1',
      name: 'Claude Fable 5.2 (Max)',
      modelCreatorName: 'Anthropic',
      deprecated: false,
      release: { slug: 'claude-fable-5-2' },
      scores: { 'hle-diamond': 0.802, 'terminalbench-4-1': 0.6512 }
    },
    {
      id: '2',
      name: 'Claude Opus 5.6 (Max)',
      modelCreatorName: 'Anthropic',
      deprecated: false,
      release: { slug: 'claude-opus-5-6' },
      scores: { 'hle-diamond': 0.759, 'terminalbench-4-1': 0.73737, 'terminal-bench-science': 0.8 }
    },
    {
      id: '3',
      name: 'Old Deprecated Model',
      modelCreatorName: 'OpenAI',
      deprecated: true,
      release: { slug: 'old' },
      scores: { 'hle-diamond': 0.99 }
    },
    {
      id: '4',
      name: 'Kimi K3.1 Pro (Max)',
      modelCreatorName: 'Kimi',
      deprecated: false,
      release: { slug: 'kimi-k3-1-pro' },
      scores: { 'terminalbench-4-1': 0.692, 'terminal-bench-science': 0.6143 }
    }
  ];
  const chunk = `prefix:${JSON.stringify(rscModels)}:suffix`;
  const rscHtml = `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`;

  const benches = parseBenchmarks(rscHtml);
  assert.deepEqual(benches['hle-diamond'], [
    { rank: 1, model: 'Claude Fable 5.2 (Max)', vendor: 'Anthropic', score: 80.2, slug: 'claude-fable-5-2' },
    { rank: 2, model: 'Claude Opus 5.6 (Max)', vendor: 'Anthropic', score: 75.9, slug: 'claude-opus-5-6' }
  ]);
  assert.deepEqual(benches['terminalbench-4-1'], [
    { rank: 1, model: 'Claude Opus 5.6 (Max)', vendor: 'Anthropic', score: 73.7, slug: 'claude-opus-5-6' },
    { rank: 2, model: 'Kimi K3.1 Pro (Max)', vendor: 'Kimi', score: 69.2, slug: 'kimi-k3-1-pro' },
    { rank: 3, model: 'Claude Fable 5.2 (Max)', vendor: 'Anthropic', score: 65.1, slug: 'claude-fable-5-2' }
  ]);
  assert.deepEqual(benches['terminal-bench-science'], [
    { rank: 1, model: 'Claude Opus 5.6 (Max)', vendor: 'Anthropic', score: 80, slug: 'claude-opus-5-6' },
    { rank: 2, model: 'Kimi K3.1 Pro (Max)', vendor: 'Kimi', score: 61.4, slug: 'kimi-k3-1-pro' }
  ]);

  // HTML without RSC payload degrades cleanly to empty object
  assert.deepEqual(parseBenchmarks(HTML_FIXTURE), {});
}

testParseLeaderboard();
testParseBenchmarks();
testValidateEntries();
testUpdateFirstSeen();
testWriteSnapshot();
console.log('fetch-aa tests passed');
