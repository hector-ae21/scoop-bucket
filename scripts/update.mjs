import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://api.github.com';
const TIMEOUT_MS = 300_000;
const MARKER_START = '<!-- recipes:start -->';
const MARKER_END = '<!-- recipes:end -->';
const EMPTY_TABLE = 'None is published yet.';
const DIRECTORY = 'bucket';
const EXTENSION = '.json';
const COLUMN = 'App';
const ARCHITECTURES = { '64bit': 'x64', arm64: 'arm64' };

function archiveName(name, version, arch) {
  return `${name}-${version}-windows-${arch}.zip`;
}

function selectArchives(name, version, published) {
  const files = {};
  for (const [architecture, arch] of Object.entries(ARCHITECTURES)) {
    const file = archiveName(name, version, arch);
    if (published.has(file)) files[architecture] = file;
  }
  return files['64bit'] ? files : null;
}

function recipeVersion(recipe) {
  const { version } = JSON.parse(recipe);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('the existing manifest has no readable version');
  return version;
}

function render(tool, version, assets) {
  const download = `https://github.com/${tool.repository}/releases/download/v$version`;
  const manifest = {
    version,
    description: tool.description,
    homepage: tool.homepage,
    license: tool.license,
    architecture: Object.fromEntries(
      Object.entries(assets).map(([architecture, { url, hash }]) => [architecture, { url, hash }]),
    ),
    bin: `${tool.name}.exe`,
    checkver: { github: `https://github.com/${tool.repository}` },
    autoupdate: {
      architecture: Object.fromEntries(
        Object.keys(assets).map((architecture) => [
          architecture,
          { url: `${download}/${archiveName(tool.name, '$version', ARCHITECTURES[architecture])}` },
        ]),
      ),
      hash: { url: `${download}/SHA256SUMS` },
    },
  };
  return `${JSON.stringify(manifest, null, 4)}\n`;
}

/** Orders two `x.y.z` versions numerically. */
export function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function validateTool(tool) {
  const rules = {
    name: /^[a-z0-9][a-z0-9_-]*$/,
    repository: /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/,
    description: /^[^"\\#\r\n|]+$/,
    homepage: /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9_./-]*$/,
    license: /^[A-Za-z0-9.+-]+$/,
  };
  for (const [field, pattern] of Object.entries(rules)) {
    if (typeof tool[field] !== 'string' || !pattern.test(tool[field])) {
      throw new Error(`tools.json: invalid ${field} for ${tool.name}`);
    }
  }
}

async function request(fetch, url, headers = {}) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'recipe-updater', ...headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404 && url.startsWith(`${API}/`)) return null;
  if (!response.ok) throw new Error(`GET ${url} failed with status ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function latestRelease(fetch, token, repository) {
  const headers = { accept: 'application/vnd.github+json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return request(fetch, `${API}/repos/${repository}/releases/latest`, headers);
}

function assetUrl(tool, release, file) {
  const expected = `https://github.com/${tool.repository}/releases/download/${release.tag_name}/${file}`;
  const asset = release.assets.find((candidate) => candidate.name === file);
  if (asset.browser_download_url !== expected) {
    throw new Error(`unexpected URL for ${file}: ${asset.browser_download_url}`);
  }
  return expected;
}

function parseChecksums(text) {
  const checksums = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (match) checksums.set(match[2], match[1].toLowerCase());
  }
  return checksums;
}

async function verifiedAssets(fetch, tool, release, files) {
  const sums = await request(fetch, assetUrl(tool, release, 'SHA256SUMS'));
  const checksums = parseChecksums(sums.toString('utf8'));
  const assets = {};
  for (const [key, file] of Object.entries(files)) {
    const url = assetUrl(tool, release, file);
    const expected = checksums.get(file);
    if (!expected) throw new Error(`SHA256SUMS has no entry for ${file}`);
    const actual = createHash('sha256').update(await request(fetch, url)).digest('hex');
    if (actual !== expected) {
      throw new Error(`hash mismatch for ${file}: expected ${expected}, got ${actual}`);
    }
    assets[key] = { url, hash: actual };
  }
  return assets;
}

async function readRecipe(path) {
  return existsSync(path) ? readFile(path, 'utf8') : null;
}

async function updateTool({ root, fetch, token, log }, tool) {
  validateTool(tool);
  const body = await latestRelease(fetch, token, tool.repository);
  if (body === null) {
    log(`${tool.name}: skipped, no release`);
    return;
  }
  const release = JSON.parse(body.toString('utf8'));
  const tag = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name);
  if (!tag) throw new Error(`unexpected tag: ${release.tag_name}`);
  const version = tag[1];

  const path = join(root, DIRECTORY, `${tool.name}${EXTENSION}`);
  const current = await readRecipe(path);
  if (current !== null && compareVersions(version, recipeVersion(current)) < 0) {
    log(`${tool.name}: skipped, ${version} is older than ${recipeVersion(current)}`);
    return;
  }

  const published = new Set(release.assets.map((asset) => asset.name));
  const files = selectArchives(tool.name, version, published);
  if (files === null || !published.has('SHA256SUMS')) {
    log(`${tool.name}: skipped, release ${release.tag_name} lacks the complete set of archives`);
    return;
  }

  const assets = await verifiedAssets(fetch, tool, release, files);
  const recipe = render(tool, version, assets);
  if (recipe === current) {
    log(`${tool.name}: ${version} is up to date`);
    return;
  }
  await mkdir(join(root, DIRECTORY), { recursive: true });
  await writeFile(path, recipe);
  log(`${tool.name}: wrote ${version}`);
}

async function updateReadme(root, tools) {
  const rows = [];
  for (const tool of tools) {
    const recipe = await readRecipe(join(root, DIRECTORY, `${tool.name}${EXTENSION}`));
    if (recipe !== null) {
      rows.push(`| [\`${tool.name}\`](${tool.homepage}) | ${recipeVersion(recipe)} | ${tool.description} |`);
    }
  }
  const table = rows.length === 0 ? EMPTY_TABLE : [`| ${COLUMN} | Version | Description |`, '| --- | --- | --- |', ...rows].join('\n');

  const path = join(root, 'README.md');
  const readme = await readFile(path, 'utf8');
  const start = readme.indexOf(MARKER_START);
  const end = readme.indexOf(MARKER_END);
  if (start === -1 || end < start) throw new Error('README.md lacks the recipe markers');
  const eol = readme.includes('\r\n') ? '\r\n' : '\n';
  const block = `${MARKER_START}\n\n${table}\n\n`.replaceAll('\n', eol);
  const next = readme.slice(0, start) + block + readme.slice(end);
  if (next !== readme) await writeFile(path, next);
}

/**
 * Updates every recipe from the latest release of its tool and regenerates the README table.
 * A failing tool does not stop the others.
 *
 * @returns `false` when any tool failed.
 */
export async function update({ root, fetch = globalThis.fetch, token, log = console.log }) {
  const tools = JSON.parse(await readFile(join(root, 'tools.json'), 'utf8'));
  let succeeded = true;
  for (const tool of tools) {
    try {
      await updateTool({ root, fetch, token, log }, tool);
    } catch (error) {
      succeeded = false;
      log(`${tool.name}: failed, ${error.message}`);
    }
  }
  await updateReadme(root, tools);
  return succeeded;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  if (!(await update({ root, token: process.env.GITHUB_TOKEN }))) process.exitCode = 1;
}
