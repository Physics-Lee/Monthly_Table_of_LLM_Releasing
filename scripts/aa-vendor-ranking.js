// Rank the table's vendor columns by their best Artificial Analysis Intelligence Index model.
// Data source: scripts/aa-leaderboard.json (manual snapshot — re-fetch from
// https://artificialanalysis.ai/leaderboards/models and update that file to refresh).

const fs = require('node:fs');
const path = require('node:path');

const { parseDataJSON } = require('./build-json');

// AA vendor name -> data.json column name
const VENDOR_TO_COLUMN = {
  'Anthropic': 'Anthropic',
  'OpenAI': 'OpenAI',
  'SpaceXAI': 'xAI',
  'Kimi': 'Kimi-Moonshot',
  'Alibaba': 'Qwen-Alibaba',
  'Meta': 'Meta',
  'Google': 'Google',
  'DeepSeek': 'DeepSeek',
  'Z AI': 'GLM-Z.ai',
  'Z.ai': 'GLM-Z.ai',
  'Motif Technologies': 'Motif',
  'MiniMax': 'MiniMax',
  'Xiaomi': 'Xiaomi',
  'Tencent': 'Tencent',
  'Thinking Machines': 'Thinking Machines Lab',
  'NVIDIA': 'NVIDIA',
  'InclusionAI': 'Ant-Group',
  'StepFun': 'StepFun',
  'Mistral': 'Mistral',
  'ByteDance Seed': 'Doubao-ByteDance',
  'Cohere': 'Cohere',
  'Baidu': 'Baidu',
  'Amazon': 'Amazon',
  'OpenBMB': 'ModelBest-OpenBMB',
  'Nanbeige': 'Boss-Nanbeige',
  'Liquid AI': 'Liquid AI',
  'Allen Institute for AI': 'Allen',
  'Microsoft': 'Microsoft',
  'AI21 Labs': 'AI21',
  'Celeris': 'Celeris',
  'Apodex': 'Apodex-MiroMind',
  'IBM': 'IBM',
  'LongCat': 'LongCat',
  'LG AI Research': 'EXAONE-LG',
  'Sapiens AI': 'Agnes-Sapiens',
  'Institute of Foundation Models': 'MBZUAI',
  'Shanghai Innovation Institute': 'Nex-AGI',
  'Multiverse Computing': 'Multiverse',
  'Upstage': 'Upstage',
  'China Mobile': 'China-Mobile',
  'KwaiKAT': 'Kuaishou-Kling',
  'SK Telecom': 'SK-Telecom',
  'AI9Stars': 'AI9Stars',
  'Prime Intellect': 'Prime-Intellect',
  'Nous Research': 'Nous',
  'Inception': 'Inception',
  'Swiss AI Initiative': 'Swiss-AI-Initiative',
  'Reflection': 'Reflection',
  'Joy Future Academy': 'JoyAI-JD',
  'Korea Telecom': 'Korea-Telecom'
};

// Columns that never appear on the text-model Intelligence Index leaderboard
const NON_TEXT_COLUMNS = [
  'Open-Source',
  'LLM-Applications',
  'AI-Chips',
  'AI-Cloud',
  'Vidu' // video models
];

const BENCHMARK_META = {
  'hle-diamond': {
    label: 'HLE-Diamond',
    unit: '%',
    source: 'https://artificialanalysis.ai/evaluations/hle-diamond'
  },
  'terminalbench-4-1': {
    label: 'Terminal-Bench 4.1',
    unit: '%',
    source: 'https://artificialanalysis.ai/evaluations/terminalbench-4-1'
  },
  'terminal-bench-science': {
    label: 'Terminal-Bench-Science',
    unit: '%',
    source: 'https://artificialanalysis.ai/evaluations/terminal-bench-science'
  }
};

function buildRanking(leaderboard, data) {
  const best = new Map();

  for (const entry of leaderboard.entries) {
    const column = VENDOR_TO_COLUMN[entry.vendor];
    if (!column || !data.vendors.includes(column)) continue;

    const current = best.get(column);
    const better = !current
      || entry.score > current.score
      // tie-break: confirmed score beats estimated (asterisked) one
      || (entry.score === current.score && current.estimated && !entry.estimated);
    if (better) {
      best.set(column, entry);
    }
  }

  const ranked = [...best.entries()]
    .map(([column, entry]) => ({
      column,
      model: entry.model,
      score: entry.score,
      estimated: Boolean(entry.estimated),
      aaRank: entry.rank
    }))
    .sort((a, b) => b.score - a.score || a.aaRank - b.aaRank);

  // competition ranking: equal scores share the position of their first occurrence
  let position = 0;
  ranked.forEach((item, index) => {
    if (index === 0 || item.score < ranked[index - 1].score) {
      position = index + 1;
    }
    item.rank = position;
  });

  return ranked;
}

function buildBenchmarkRankings(leaderboard, data) {
  const raw = leaderboard.benchmarks;
  if (!raw || typeof raw !== 'object') return {};

  const result = {};
  for (const [key, entries] of Object.entries(raw)) {
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const meta = BENCHMARK_META[key] || { label: key, unit: '%', source: leaderboard.source };
    result[key] = {
      ...meta,
      ranked: buildRanking({ entries }, data)
    };
  }
  return result;
}

function buildMissingVendors(leaderboard, data) {
  const best = new Map();

  for (const entry of leaderboard.entries) {
    const column = VENDOR_TO_COLUMN[entry.vendor];
    if (column && data.vendors.includes(column)) continue;

    const current = best.get(entry.vendor);
    const better = !current || entry.score > current.score;
    if (better) {
      best.set(entry.vendor, entry);
    }
  }

  return [...best.entries()]
    .map(([vendor, entry]) => ({ vendor, model: entry.model, score: entry.score, estimated: Boolean(entry.estimated) }))
    .sort((a, b) => b.score - a.score);
}

function buildColumnsWithoutEntry(data) {
  const hasEntry = new Set(Object.values(VENDOR_TO_COLUMN).filter(c => data.vendors.includes(c)));
  return data.vendors.filter(v => !hasEntry.has(v) && !NON_TEXT_COLUMNS.includes(v));
}

function pad(value, width) {
  return String(value).padEnd(width);
}

function writeRankingArtifact(leaderboard, data, root) {
  const benchmarks = buildBenchmarkRankings(leaderboard, data);
  const artifact = {
    fetchedAt: leaderboard.fetchedAt,
    source: leaderboard.source,
    ranked: buildRanking(leaderboard, data),
    ...(Object.keys(benchmarks).length > 0 ? { benchmarks } : {}),
    missingVendors: buildMissingVendors(leaderboard, data),
    columnsWithoutEntry: buildColumnsWithoutEntry(data),
    excludedColumns: NON_TEXT_COLUMNS
  };

  // Skip the write when nothing but generatedAt would change, so unchanged
  // daily runs stay commit-free (the page timestamp keeps its last-change value).
  const outPath = path.join(root, 'aa-ranking.json');
  try {
    const existing = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    const { generatedAt: _existingStamp, ...existingPayload } = existing;
    if (JSON.stringify(existingPayload) === JSON.stringify(artifact)) {
      return false;
    }
  } catch {
    // missing or invalid file -> write it
  }

  artifact.generatedAt = new Date().toISOString();
  fs.writeFileSync(outPath, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
  return true;
}

function main() {
  const root = path.resolve(__dirname, '..');
  const leaderboard = JSON.parse(fs.readFileSync(path.join(__dirname, 'aa-leaderboard.json'), 'utf8'));
  const data = parseDataJSON(path.join(root, 'data.json'));

  console.log(`AA Intelligence Index snapshot: ${leaderboard.fetchedAt} (${leaderboard.entries.length} entries)`);
  console.log('');

  console.log('== Vendor columns ranked by best AA model ==');
  console.log(`${pad('#', 4)}${pad('score', 7)}${pad('column', 24)}${pad('top model', 32)}AA rank`);
  for (const item of buildRanking(leaderboard, data)) {
    const score = `${item.score}${item.estimated ? '*' : ''}`;
    console.log(`${pad(item.rank, 4)}${pad(score, 7)}${pad(item.column, 24)}${pad(item.model, 32)}#${item.aaRank}`);
  }
  console.log('');

  console.log('== AA vendors with no table column (potential new columns) ==');
  for (const item of buildMissingVendors(leaderboard, data)) {
    const score = `${item.score}${item.estimated ? '*' : ''}`;
    console.log(`${pad(score, 7)}${pad(item.vendor, 36)}${item.model}`);
  }
  console.log('');

  console.log('== Table columns with no AA leaderboard entry ==');
  console.log(buildColumnsWithoutEntry(data).join(', '));
  console.log('');
  console.log(`(excluded from ranking: ${NON_TEXT_COLUMNS.join(', ')})`);

  const written = writeRankingArtifact(leaderboard, data, root);
  console.log('');
  console.log(written ? 'Wrote aa-ranking.json' : 'aa-ranking.json unchanged');
}

if (require.main === module) {
  main();
}

module.exports = {
  VENDOR_TO_COLUMN,
  NON_TEXT_COLUMNS,
  BENCHMARK_META,
  buildRanking,
  buildBenchmarkRankings,
  buildMissingVendors,
  buildColumnsWithoutEntry,
  writeRankingArtifact
};
