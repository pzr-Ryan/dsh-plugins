#!/usr/bin/env node
// Sync this plugin (dsh-screen-ask) to GitHub repo pzr-Ryan/dsh-plugins under dsh-screen-ask/.
// Usage: node scripts/sync-github.mjs [--dry-run]
// Optional env: GITHUB_TOKEN (otherwise git credential fill from local credential manager);
//               ROOT_README_PATH (upload as repo root README.md in the same commit).
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'pzr-Ryan';
const REPO = 'dsh-plugins';
const BRANCH = 'main';
const PREFIX = 'dsh-screen-ask';
const API = 'https://api.github.com';
const DRY_RUN = process.argv.includes('--dry-run');

const FILES = [
  'README.md', '.gitignore', 'package.json', 'cordis.patch.yml',
  'design/preview/idle-ball-style.png',
  'design/preview/yawn-candidate-C2-sheet.png',
  'design/preview/formula-render-preview.png',
  'design/preview/reference-sources-preview.png',
  'design/openrouter-idle/build-idle-frames.py',
  'design/openrouter-idle/raw/official-hug2.png',
];
const DIRS = ['assets', 'helper', 'lib', 'src', 'test', 'scripts'];
const EXCLUDE_DIR_NAMES = new Set(['node_modules', '.git', 'shots', '.helperdata']);

function getToken() {
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  const r = spawnSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  });
  const m = /^password=(.*)$/m.exec(r.stdout || '');
  return m ? m[1].trim() : '';
}

const TOKEN = getToken();
if (!TOKEN) { console.error('GitHub credential not found. Run `git credential fill` login or set GITHUB_TOKEN.'); process.exit(1); }

async function gh(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'dsh-screen-ask-sync',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 500)}`);
  return json;
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDE_DIR_NAMES.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

function collectFiles() {
  const paths = [];
  for (const f of FILES) {
    const full = join(ROOT, f);
    if (!existsSync(full)) { console.error('Missing required file: ' + f); process.exit(1); }
    paths.push(full);
  }
  for (const d of DIRS) walk(join(ROOT, d), paths);
  const unique = [...new Set(paths)];
  return unique.map((full) => ({
    full,
    rel: relative(ROOT, full).split(sep).join('/'),
    content: readFileSync(full),
  }));
}

function gitBlobSha(buf) {
  return createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');
}

async function main() {
  const files = collectFiles();
  const totalBytes = files.reduce((a, f) => a + f.content.length, 0);
  console.log(`Local files: ${files.length}, total ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
  if (DRY_RUN) {
    for (const f of files) console.log(`  ${f.rel} (${f.content.length} bytes)`);
    console.log('Dry run only; no changes pushed.');
    return;
  }
  // Resolve current branch head and tree
  const ref = await gh('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
  const headSha = ref.object.sha;
  const headCommit = await gh('GET', `/repos/${OWNER}/${REPO}/git/commits/${headSha}`);
  const baseTreeSha = headCommit.tree.sha;
  const baseTree = await gh('GET', `/repos/${OWNER}/${REPO}/git/trees/${baseTreeSha}?recursive=1`);
  const existing = new Map();
  for (const e of baseTree.tree || []) {
    if (e.type === 'blob') existing.set(e.path, e.sha);
  }
  const entries = [];
  const localPaths = new Set();
  let uploaded = 0;
  let unchanged = 0;
  for (const f of files) {
    const repoPath = `${PREFIX}/${f.rel}`;
    localPaths.add(repoPath);
    const sha = gitBlobSha(f.content);
    if (existing.get(repoPath) === sha) { unchanged++; continue; }
    const blob = await gh('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content: f.content.toString('base64'), encoding: 'base64' });
    entries.push({ path: repoPath, mode: '100644', type: 'blob', sha: blob.sha });
    uploaded++;
    console.log(`  + ${f.rel} (${f.content.length} bytes)`);
  }
  // Deletions under PREFIX
  let removed = 0;
  for (const p of existing.keys()) {
    if (p.startsWith(PREFIX + '/') && !localPaths.has(p)) {
      entries.push({ path: p, mode: '100644', type: 'blob', sha: null });
      removed++;
      console.log('  - ' + p.slice(PREFIX.length + 1));
    }
  }
  // Optional root README sync
  if (process.env.ROOT_README_PATH) {
    const rootReadme = readFileSync(process.env.ROOT_README_PATH);
    const sha = gitBlobSha(rootReadme);
    if (existing.get('README.md') !== sha) {
      const blob = await gh('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content: rootReadme.toString('base64'), encoding: 'base64' });
      entries.push({ path: 'README.md', mode: '100644', type: 'blob', sha: blob.sha });
      uploaded++;
      console.log('  + README.md (repo root)');
    }
  }
  if (entries.length === 0) {
    console.log(`Everything up to date (${unchanged} unchanged files). Nothing to commit.`);
    return;
  }
  const newTree = await gh('POST', `/repos/${OWNER}/${REPO}/git/trees`, { base_tree: baseTreeSha, tree: entries });
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const commit = await gh('POST', `/repos/${OWNER}/${REPO}/git/commits`, {
    message: `Update dsh-screen-ask v${version}: ${uploaded} file(s) uploaded, ${removed} removed`,
    tree: newTree.sha,
    parents: [headSha],
  });
  await gh('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: false });
  console.log(`Pushed ${uploaded} file(s), removed ${removed}, unchanged ${unchanged}.`);
  console.log(`Commit: https://github.com/${OWNER}/${REPO}/commit/${commit.sha}`);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });