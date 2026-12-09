/**
 * Measures the voice-character model against labelled recordings, and proposes
 * model constants from them. Run with:
 *
 *   npm run evaluate:voice -- <labels.csv> [--json <out.json>]
 *
 * `labels.csv` has a header row naming at least the columns `file` and `label`:
 *   file    — path to an audio file, relative to the CSV (any format ffmpeg reads)
 *   label   — how the voice is heard: `masculine` or `feminine` (m / f, male /
 *             female also work)
 *   speaker — optional; clips of one speaker are then kept together when the
 *             set is split for cross-validation
 * Cells are split on commas as they are — no quoting, so no commas in file names.
 *
 * Every clip goes through the same analysis as an uploaded file in the app
 * (src/audio: the frame loop, the spectral analysis, the scoring model), except
 * that ffmpeg does the decoding and no rumble filter is applied. The report says
 *   1. how well each cue separates the two groups on its own,
 *   2. how the model as it stands scores the set, and
 *   3. which centres, spreads and weights the set itself suggests — to be copied
 *      into src/audio/genderModel.ts by hand, with judgment: a set labelled only
 *      masculine / feminine says nothing about where "androgynous" should lie.
 *
 * Needs `ffmpeg` on the PATH. The app's TypeScript is loaded through Vite, so no
 * build step is needed first.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Noise-gate margin of the app's default ("Low") noise-reduction level. */
const GATE_MARGIN_DB = 6;
const FOLDS = 5;

const LABELS = new Map([
  ['masculine', 'masculine'],
  ['male', 'masculine'],
  ['m', 'masculine'],
  ['feminine', 'feminine'],
  ['female', 'feminine'],
  ['f', 'feminine'],
]);

// ---- input ---------------------------------------------------------------

function parseArgs(argv) {
  const args = { csv: null, json: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') args.json = argv[++i] ?? null;
    else if (!args.csv) args.csv = argv[i];
  }
  if (!args.csv) {
    console.error('Usage: npm run evaluate:voice -- <labels.csv> [--json <out.json>]');
    process.exit(2);
  }
  return args;
}

function readLabels(csvPath) {
  const lines = readFileSync(csvPath, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '');
  const header = (lines.shift() ?? '').split(',').map((cell) => cell.trim().toLowerCase());
  const column = (name) => header.indexOf(name);
  if (column('file') < 0 || column('label') < 0) {
    throw new Error(`${csvPath}: the header row must name the columns "file" and "label".`);
  }
  return lines.map((line, index) => {
    const cells = line.split(',').map((cell) => cell.trim());
    const label = LABELS.get((cells[column('label')] ?? '').toLowerCase());
    if (!label) throw new Error(`${csvPath}, row ${index + 2}: unknown label "${cells[column('label')]}".`);
    const file = cells[column('file')] ?? '';
    return {
      file,
      path: resolve(dirname(csvPath), file),
      label,
      speaker: column('speaker') >= 0 ? (cells[column('speaker')] ?? file) : file,
    };
  });
}

/** Decode any audio file to mono float PCM at `sampleRate`. */
function decode(path, sampleRate) {
  const result = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', path, '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), '-'],
    { maxBuffer: 1 << 30 },
  );
  if (result.error) throw new Error(`Could not run ffmpeg: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffmpeg failed on ${path}: ${result.stderr}`);
  const bytes = result.stdout;
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4)).slice();
}

// ---- statistics ----------------------------------------------------------

const mean = (xs) => xs.reduce((sum, x) => sum + x, 0) / xs.length;

function sd(xs) {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / Math.max(1, xs.length - 1));
}

/** Probability that a feminine-labelled clip scores above a masculine one. */
function auc(masculine, feminine) {
  let wins = 0;
  for (const f of feminine) for (const m of masculine) wins += f > m ? 1 : f === m ? 0.5 : 0;
  return wins / (masculine.length * feminine.length);
}

/** How far apart the groups are, in units of their pooled standard deviation. */
function separation(masculine, feminine) {
  const pooled = Math.sqrt((sd(masculine) ** 2 + sd(feminine) ** 2) / 2);
  return pooled === 0 ? 0 : (mean(feminine) - mean(masculine)) / pooled;
}

/** Solve A·x = b by Gaussian elimination with partial pivoting. */
function solve(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    [a[col], a[pivot]] = [a[pivot], a[col]];
    if (Math.abs(a[col][col]) < 1e-12) return null;
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / a[col][col];
      for (let k = col; k <= n; k++) a[row][k] -= factor * a[col][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = a[row][n];
    for (let k = row + 1; k < n; k++) sum -= a[row][k] * x[k];
    x[row] = sum / a[row][row];
  }
  return x;
}

/**
 * Weights for a weighted average of cue scores, by linear discriminant
 * analysis: the direction that best separates the two groups given how the
 * cues vary and co-vary within each. A cue that adds nothing the others don't
 * already say gets (close to) nothing. Negative weights are dropped and the
 * rest scaled to sum to 1.
 */
function discriminantWeights(rows, cues) {
  const complete = rows.filter((row) => cues.every((cue) => row.scores[cue] !== undefined));
  const groups = ['masculine', 'feminine'].map((label) =>
    complete.filter((row) => row.label === label).map((row) => cues.map((cue) => row.scores[cue])),
  );
  if (groups.some((group) => group.length < cues.length + 2)) return null;

  const means = groups.map((group) => cues.map((_, j) => mean(group.map((x) => x[j]))));
  const within = cues.map(() => cues.map(() => 0));
  groups.forEach((group, g) => {
    for (const x of group) {
      for (let i = 0; i < cues.length; i++) {
        for (let j = 0; j < cues.length; j++) {
          within[i][j] += (x[i] - means[g][i]) * (x[j] - means[g][j]);
        }
      }
    }
  });
  const dof = complete.length - 2;
  for (const row of within) for (let j = 0; j < row.length; j++) row[j] /= dof;

  const direction = solve(within, cues.map((_, j) => means[1][j] - means[0][j]));
  if (!direction) return null;
  const kept = direction.map((w) => Math.max(0, w));
  const total = kept.reduce((sum, w) => sum + w, 0);
  if (total === 0) return null;
  return Object.fromEntries(cues.map((cue, j) => [cue, kept[j] / total]));
}

/** Weighted average over the cues a clip has; the same rule the app applies. */
function blend(scores, weights) {
  let total = 0;
  let weightSum = 0;
  for (const [cue, weight] of Object.entries(weights)) {
    if (scores[cue] === undefined) continue;
    total += weight * scores[cue];
    weightSum += weight;
  }
  return weightSum === 0 ? 0 : total / weightSum;
}

function summarize(rows, scoreOf) {
  const scored = rows.map((row) => ({ label: row.label, score: scoreOf(row) }));
  const masculine = scored.filter((row) => row.label === 'masculine').map((row) => row.score);
  const feminine = scored.filter((row) => row.label === 'feminine').map((row) => row.score);
  const right = masculine.filter((s) => s < 0).length + feminine.filter((s) => s > 0).length;
  return { accuracy: right / scored.length, auc: auc(masculine, feminine) };
}

/** Split into folds that keep each speaker's clips together and both labels in
 *  every fold. */
function speakerFolds(rows, count) {
  const fold = new Map();
  for (const label of ['masculine', 'feminine']) {
    const speakers = [...new Set(rows.filter((row) => row.label === label).map((row) => row.speaker))];
    speakers.sort();
    speakers.forEach((speaker, i) => fold.set(speaker, i % count));
  }
  return Array.from({ length: count }, (_, k) => ({
    train: rows.filter((row) => fold.get(row.speaker) !== k),
    test: rows.filter((row) => fold.get(row.speaker) === k),
  }));
}

// ---- report --------------------------------------------------------------

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const num = (x, digits = 1) => x.toFixed(digits);
const pad = (text, width) => String(text).padEnd(width);

function table(header, rows) {
  const widths = header.map((cell, i) => Math.max(cell.length, ...rows.map((row) => String(row[i]).length)));
  const line = (cells) => cells.map((cell, i) => pad(cell, widths[i])).join('  ').trimEnd();
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const row of rows) console.log(line(row));
}

const UNITS = { pitch: 'Hz', resonance: 'Hz', weight: 'dB' };

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const csvPath = resolve(args.csv);
  const clips = readLabels(csvPath);

  const vite = await createServer({
    root: ROOT,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  const load = (path) => vite.ssrLoadModule(path);
  const { GenderAnalyzer } = await load('/src/audio/GenderAnalyzer.ts');
  const { trackFrames, SAMPLE_RATE } = await load('/src/audio/OfflineAnalyzer.ts');
  const { analyzeSpectrum, SPECTRUM } = await load('/src/audio/spectralFeatures.ts');
  const { GENDER_MODEL, VOICE_CUES } = await load('/src/audio/genderModel.ts');

  const rows = [];
  let unscored = 0;
  for (const [index, clip] of clips.entries()) {
    const gender = new GenderAnalyzer();
    const pcm = decode(clip.path, SAMPLE_RATE);
    await trackFrames(pcm, GATE_MARGIN_DB, gender);
    const spectral = await analyzeSpectrum(decode(clip.path, SPECTRUM.sampleRate), SPECTRUM.sampleRate);
    const result = gender.analyze(spectral, pcm.length / SAMPLE_RATE);
    if (process.stderr.isTTY) process.stderr.write(`\r${index + 1}/${clips.length} clips analyzed`);
    if (!result) {
      unscored++;
      continue;
    }
    rows.push({
      file: clip.file,
      label: clip.label,
      speaker: clip.speaker,
      score: result.score,
      result: result.label,
      confidence: result.confidence,
      values: {
        pitch: result.medianF0,
        ...(result.resonance ? { resonance: result.resonance.spacing } : {}),
        ...(result.tilt !== undefined ? { weight: result.tilt } : {}),
      },
      scores: result.breakdown.cueScores,
      formants: result.resonance?.formants ?? null,
    });
  }
  if (process.stderr.isTTY) process.stderr.write('\n');
  await vite.close();

  if (args.json) writeFileSync(args.json, JSON.stringify(rows, null, 1));

  const groups = {
    masculine: rows.filter((row) => row.label === 'masculine'),
    feminine: rows.filter((row) => row.label === 'feminine'),
  };
  const speakers = new Set(rows.map((row) => row.speaker)).size;
  console.log(
    `${rows.length} clips from ${speakers} speakers: ${groups.masculine.length} masculine, ` +
      `${groups.feminine.length} feminine` +
      (unscored > 0 ? ` (${unscored} more had too little voice to score)` : ''),
  );
  if (groups.masculine.length < 2 || groups.feminine.length < 2) {
    throw new Error('The set needs at least two scored clips with each label.');
  }

  // 1. Each cue on its own.
  console.log('\n1. Each cue on its own');
  const suggestions = {};
  table(
    ['cue', 'clips', 'masculine', 'feminine', 'separation', 'AUC'],
    VOICE_CUES.map((cue) => {
      const m = groups.masculine.map((row) => row.values[cue]).filter((v) => v !== undefined);
      const f = groups.feminine.map((row) => row.values[cue]).filter((v) => v !== undefined);
      if (m.length < 2 || f.length < 2) return [cue, m.length + f.length, '—', '—', '—', '—'];
      const pooled = Math.sqrt((sd(m) ** 2 + sd(f) ** 2) / 2);
      suggestions[cue] = {
        center: (mean(m) + mean(f)) / 2,
        spread: Math.max(Math.abs(mean(f) - mean(m)) / 2, pooled),
      };
      const unit = UNITS[cue];
      return [
        cue,
        m.length + f.length,
        `${num(mean(m))} ± ${num(sd(m))} ${unit}`,
        `${num(mean(f))} ± ${num(sd(f))} ${unit}`,
        `${num(separation(m, f), 2)} sd`,
        num(auc(m, f), 3),
      ];
    }),
  );
  console.log(
    'separation: distance between the group means in pooled standard deviations.\n' +
      'AUC: chance that a feminine clip measures higher than a masculine one (0.5 = no use).',
  );

  // 2. The model as it stands.
  console.log('\n2. The model as it stands (src/audio/genderModel.ts)');
  const current = summarize(rows, (row) => row.score);
  console.log(`right side of neutral: ${pct(current.accuracy)}   AUC: ${num(current.auc, 4)}`);
  table(
    ['labelled', 'Male', 'Androgynous', 'Female'],
    Object.entries(groups).map(([label, group]) => [
      label,
      ...['Male', 'Androgynous', 'Female'].map((name) => group.filter((row) => row.result === name).length),
    ]),
  );
  const pitchOnly = summarize(rows, (row) => row.scores.pitch);
  console.log(`for comparison, pitch alone: ${pct(pitchOnly.accuracy)}   AUC: ${num(pitchOnly.auc, 4)}`);

  // 3. What the set suggests.
  console.log('\n3. Constants this set suggests');
  table(
    ['cue', 'center', 'spread', '(now)'],
    VOICE_CUES.filter((cue) => suggestions[cue]).map((cue) => [
      cue,
      num(suggestions[cue].center),
      num(suggestions[cue].spread),
      `${GENDER_MODEL.cues[cue].center} / ${GENDER_MODEL.cues[cue].spread}`,
    ]),
  );
  console.log(
    'center: midway between the group means. spread: half the distance between them, so\n' +
      'a voice at a group mean scores ±0.76 on that cue — but never less than the spread\n' +
      'within the groups, or a cue they overlap on would swing to ±1 on ordinary variation.',
  );

  const available = VOICE_CUES.filter((cue) => suggestions[cue]);
  const weights = discriminantWeights(rows, available);
  if (weights) {
    console.log('\nWeights (discriminant analysis of the cue scores, with the centres and spreads as they are now)');
    table(
      ['cue', 'weight', '(now)'],
      available.map((cue) => [cue, num(weights[cue], 2), String(GENDER_MODEL.cues[cue].weight)]),
    );
  }

  // Would those weights hold up on speakers the fit never saw?
  console.log(`\nHeld-out check (${FOLDS} folds by speaker; weights fitted on the rest each time)`);
  const folds = speakerFolds(rows, FOLDS);
  const subsets = [['pitch'], ['pitch', 'resonance'], available].filter(
    (subset, i, all) =>
      subset.every((cue) => available.includes(cue)) &&
      all.findIndex((other) => other.join() === subset.join()) === i,
  );
  table(
    ['cues', 'right side of neutral', 'AUC'],
    subsets.map((subset) => {
      const held = [];
      for (const { train, test } of folds) {
        const fitted = subset.length === 1 ? { [subset[0]]: 1 } : discriminantWeights(train, subset);
        if (!fitted) continue;
        for (const row of test) held.push({ label: row.label, score: blend(row.scores, fitted) });
      }
      const result = summarize(held, (row) => row.score);
      return [subset.join(' + '), pct(result.accuracy), num(result.auc, 4)];
    }),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
