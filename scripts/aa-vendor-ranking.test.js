const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildBenchmarkRankings, writeRankingArtifact } = require('./aa-vendor-ranking');

function testBuildBenchmarkRankings() {
  const data = { vendors: ['Anthropic', 'Kimi-Moonshot', 'Open-Source'], rows: [] };
  const leaderboard = {
    fetchedAt: '2026-12-29T00:00:00Z',
    source: 'https://artificialanalysis.ai/leaderboards/models',
    entries: [
      { rank: 1, model: 'Claude Opus 5.6 (max)', vendor: 'Anthropic', score: 65 }
    ],
    benchmarks: {
      'hle-diamond': [
        { rank: 1, model: 'Claude Fable 5.2 (Max)', vendor: 'Anthropic', score: 80.2 },
        { rank: 2, model: 'Claude Opus 5.6 (Max)', vendor: 'Anthropic', score: 75.9 },
        { rank: 8, model: 'Kimi K3.2 Flash (Max)', vendor: 'Kimi', score: 39.3 }
      ],
      'terminalbench-4-1': [
        { rank: 1, model: 'Claude Opus 5.6 (Max)', vendor: 'Anthropic', score: 73.7 },
        { rank: 2, model: 'Kimi K3.1 Pro (Max)', vendor: 'Kimi', score: 69.2 }
      ],
      'terminal-bench-science': [
        { rank: 1, model: 'Claude Opus 5.6 (Max)', vendor: 'Anthropic', score: 80.0 },
        { rank: 4, model: 'Kimi K3.1 Pro (Max)', vendor: 'Kimi', score: 61.4 }
      ]
    }
  };

  const result = buildBenchmarkRankings(leaderboard, data);
  assert.equal(result['hle-diamond'].label, 'HLE-Diamond');
  assert.equal(result['hle-diamond'].unit, '%');
  assert.deepEqual(result['hle-diamond'].ranked, [
    { column: 'Anthropic', model: 'Claude Fable 5.2 (Max)', score: 80.2, estimated: false, aaRank: 1, rank: 1 },
    { column: 'Kimi-Moonshot', model: 'Kimi K3.2 Flash (Max)', score: 39.3, estimated: false, aaRank: 8, rank: 2 }
  ]);
  assert.deepEqual(result['terminalbench-4-1'].ranked, [
    { column: 'Anthropic', model: 'Claude Opus 5.6 (Max)', score: 73.7, estimated: false, aaRank: 1, rank: 1 },
    { column: 'Kimi-Moonshot', model: 'Kimi K3.1 Pro (Max)', score: 69.2, estimated: false, aaRank: 2, rank: 2 }
  ]);
  assert.equal(result['terminal-bench-science'].label, 'Terminal-Bench-Science');
  assert.deepEqual(result['terminal-bench-science'].ranked, [
    { column: 'Anthropic', model: 'Claude Opus 5.6 (Max)', score: 80, estimated: false, aaRank: 1, rank: 1 },
    { column: 'Kimi-Moonshot', model: 'Kimi K3.1 Pro (Max)', score: 61.4, estimated: false, aaRank: 4, rank: 2 }
  ]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-ranking-'));
  assert.equal(writeRankingArtifact(leaderboard, data, dir), true);
  // second call with identical data is a no-op
  assert.equal(writeRankingArtifact(leaderboard, data, dir), false);

  const written = JSON.parse(fs.readFileSync(path.join(dir, 'aa-ranking.json'), 'utf8'));
  assert.equal(written.ranked.length, 1);
  assert.equal(written.benchmarks['hle-diamond'].ranked.length, 2);
  assert.equal(written.benchmarks['terminalbench-4-1'].ranked.length, 2);
  assert.equal(written.benchmarks['terminal-bench-science'].ranked.length, 2);
}

testBuildBenchmarkRankings();
console.log('aa-vendor-ranking tests passed');
