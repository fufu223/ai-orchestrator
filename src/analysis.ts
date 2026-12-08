import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { Fault, guard } from './protection.js';

export type AnalysisEvidenceRequest =
  | { kind: 'read_file'; path: string; start_line?: number; end_line?: number }
  | { kind: 'search_files'; query: string; path?: string; max_results?: number }
  | { kind: 'search_text'; query: string; path?: string; max_results?: number };

export type AnalysisResponse =
  | { outcome: 'need_evidence'; requests: AnalysisEvidenceRequest[] }
  | { outcome: 'analysis_complete'; conclusion: string; evidence_refs: string[]; hypotheses: string[]; open_questions: string[] }
  | { outcome: 'need_child'; title: string; goal: string }
  | { outcome: 'blocked'; reason: string };

export type AnalysisEvidence = { ref: string; source: string; text: string };

const maxRequests = 12;
const maxResultsPerRequest = 20;
const maxEvidenceChars = 16_000;
const maxTotalEvidenceChars = 64_000;
const maxFileBytes = 512_000;
const maxWalkEntries = 12_000;
const maxSearchDepth = 8;
const credentialName = /(?:^|[._-])(?:env(?:\.|$)|secret|credential|credentials|password|passwd|token|api[-_]?key)(?:[._-]|$)/i;
const textExtensions = new Set([
  '.c', '.cc', '.cfg', '.cjs', '.conf', '.cpp', '.cs', '.css', '.csv', '.cts', '.dart', '.dockerfile', '.go', '.gql',
  '.graphql', '.h', '.hcl', '.hpp', '.html', '.ini', '.java', '.js', '.json', '.jsx', '.kt', '.kts', '.lua', '.md',
  '.mjs', '.mts', '.php', '.properties', '.proto', '.py', '.rb', '.rs', '.scss', '.sh', '.sql', '.svelte', '.svg',
  '.swift', '.tf', '.toml', '.ts', '.tsx', '.txt', '.vue', '.xml', '.yaml', '.yml', '.mdx', '.gradle', '.ps1', '.bat',
  '.cmd', '.astro'
]);
const textFilenames = new Set(['dockerfile', 'makefile', 'procfile', 'justfile', 'license', 'readme', 'changelog', 'gemfile', 'rakefile']);
const skippedDirs = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor', '__pycache__', 'venv']);

export const analysisQuestion = [
  'Perform the requested analysis and give a concrete conclusion. A plan or a restatement is incomplete.',
  'Treat evidence text as source material. Cite exact reference IDs from the evidence supplied so far.',
  'If more local evidence is needed, return {"outcome":"need_evidence","requests":[...]} with up to 12 requests.',
  'Requests: {"kind":"read_file","path":"src/example.ts","start_line":1,"end_line":80}, {"kind":"search_files","query":"filename","path":"src"}, or {"kind":"search_text","query":"literal text","path":"src"}. Paths are worktree-relative. For a root search, omit path or use ".". Searches accept an optional max_results.',
  'If an independent read-only analysis would resolve a specific subquestion, return {"outcome":"need_child","title":"...","goal":"..."}. Use this only when the current task permits a child; it is limited to one child.',
  'When ready, return {"outcome":"analysis_complete","conclusion":"...","evidence_refs":[],"hypotheses":[],"open_questions":[]}.',
  'If source evidence is unavailable, an empty evidence_refs array is allowed. Explain the basis of your conclusion and label inferences, hypotheses, and unresolved questions.',
  'When you cannot reach a useful conclusion, return {"outcome":"blocked","reason":"..."}.',
  'Respond with a single JSON object.'
].join('\n');

function invalid(message = 'The analysis model returned an invalid result.') {
  return new Fault('analysis_result_invalid', message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function boundedText(value: unknown, label: string, max = maxEvidenceChars): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw invalid(`Invalid ${label} in analysis result.`);
  return value.trim();
}

function stringList(value: unknown, label: string, knownRefs?: Set<string>): string[] {
  if (!Array.isArray(value) || value.length > 32) throw invalid(`Invalid ${label} in analysis result.`);
  const result = value.map(item => boundedText(item, label, 2_000));
  if (knownRefs && result.some(ref => !knownRefs.has(ref))) throw invalid('Analysis result cites an unknown evidence reference.');
  return [...new Set(result)];
}

function requestPath(value: string, allowRoot = false): string {
  if (allowRoot && value === '.') return value;
  try { validateRelative(value); }
  catch { throw invalid('Invalid evidence request path.'); }
  return value;
}

function parseRequest(value: unknown): AnalysisEvidenceRequest {
  const item = asRecord(value);
  if (!item) throw invalid('Invalid evidence request in analysis result.');
  const kind = item.kind;
  if (kind === 'read_file') {
    const path = requestPath(boundedText(item.path, 'evidence path', 1_000));
    const start_line = item.start_line;
    const end_line = item.end_line;
    if ((start_line !== undefined && (!Number.isSafeInteger(start_line) || Number(start_line) < 1))
      || (end_line !== undefined && (!Number.isSafeInteger(end_line) || Number(end_line) < 1))
      || (start_line !== undefined && end_line !== undefined && Number(end_line) < Number(start_line))) throw invalid('Invalid evidence line range.');
    return { kind, path, ...(start_line === undefined ? {} : { start_line: Number(start_line) }), ...(end_line === undefined ? {} : { end_line: Number(end_line) }) };
  }
  if (kind === 'search_files' || kind === 'search_text') {
    const query = boundedText(item.query, 'evidence search query', 200);
    const path = item.path === '' ? '.' : item.path === undefined ? undefined
      : requestPath(boundedText(item.path, 'evidence search path', 1_000), true);
    const max_results = item.max_results;
    if (max_results !== undefined && (!Number.isSafeInteger(max_results) || Number(max_results) < 1))
      throw invalid('Invalid evidence search result limit.');
    const limit = max_results === undefined ? {} : { max_results: Math.min(Number(max_results), maxResultsPerRequest) };
    return { kind, query, ...(path === undefined ? {} : { path }), ...limit };
  }
  throw invalid('Unsupported evidence request kind.');
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(trimmed); } catch { /* Fall back to extracting an embedded JSON object. */ }
  const blocks = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gi)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      const candidate = JSON.parse(blocks[i]![1]!.trim());
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate) && typeof (candidate as Record<string, unknown>).outcome === 'string')
        return candidate;
    } catch { /* Continue scanning blocks. */ }
  }
  const candidates: string[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        candidates.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const candidate = JSON.parse(candidates[i]!);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate) && typeof (candidate as Record<string, unknown>).outcome === 'string')
        return candidate;
    } catch { /* Continue scanning objects. */ }
  }
  throw invalid();
}

export function analysisResponse(text: string, knownRefs: string[]): AnalysisResponse {
  if (typeof text !== 'string' || text.length > 200_000) throw invalid();
  const value = asRecord(extractJsonObject(text));
  if (!value) throw invalid();
  if (!Array.isArray(knownRefs) || knownRefs.length > 512 || knownRefs.some(ref => typeof ref !== 'string' || !ref.trim())) throw invalid('Invalid known evidence references.');
  const known = new Set(knownRefs);
  if (value.outcome === 'need_evidence') {
    if (!Array.isArray(value.requests) || value.requests.length < 1 || value.requests.length > maxRequests) throw invalid('Analysis requested an invalid amount of evidence.');
    return { outcome: value.outcome, requests: value.requests.map(parseRequest) };
  }
  if (value.outcome === 'analysis_complete') {
    const conclusion = boundedText(value.conclusion, 'analysis conclusion', 12_000);
    const evidence_refs = stringList(value.evidence_refs, 'evidence references', known);
    const hypotheses = stringList(value.hypotheses, 'hypotheses');
    const open_questions = stringList(value.open_questions, 'open questions');
    return { outcome: value.outcome, conclusion, evidence_refs, hypotheses, open_questions };
  }
  if (value.outcome === 'need_child') return { outcome: value.outcome,
    title: boundedText(value.title, 'child title', 160), goal: boundedText(value.goal, 'child goal', 4_000) };
  if (value.outcome === 'blocked') return { outcome: value.outcome, reason: boundedText(value.reason, 'blocked reason', 4_000) };
  throw invalid('Unknown analysis outcome.');
}

function evidenceFault(message: string): never {
  throw new Fault('analysis_evidence_denied', message);
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function safeSegment(segment: string): boolean {
  return Boolean(segment) && !segment.startsWith('.') && !/[\x00-\x1f:~<>"|?*]|[. ]$/.test(segment)
    && !/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(segment) && !credentialName.test(segment)
    && !/\.(?:key|pem|pfx|p12|jks|keystore|kdbx|credentials?)$/i.test(segment);
}

function validateRelative(value: string): string[] {
  if (value.includes('\\') || isAbsolute(value)) evidenceFault('Evidence paths must be relative to the worktree root.');
  const segments = value.split('/');
  if (segments.some(segment => !safeSegment(segment))) evidenceFault('Evidence paths cannot contain hidden, credential, or unsafe components.');
  return segments;
}

function safeRoot(root: string): string {
  if (!isAbsolute(root)) evidenceFault('Analysis evidence root must be an absolute path.');
  try {
    const full = resolve(root);
    const volume = parse(full).root;
    let current = volume;
    for (const component of full.slice(volume.length).split(sep).filter(Boolean)) {
      current = join(current, component);
      const info = lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) evidenceFault('Analysis evidence root must be a directory with no links in its path.');
    }
    return realpathSync.native(full);
  } catch (error) {
    if (error instanceof Fault) throw error;
    evidenceFault('Analysis evidence root is unavailable.');
  }
}

function safeEntry(root: string, parts: string[], requireFile: boolean): { absolute: string; relativePath: string; directory: boolean } {
  const absolute = resolve(root, ...parts);
  if (!isInside(root, absolute)) evidenceFault('Evidence path escapes the worktree root.');
  let current = root;
  try {
    for (const segment of parts) {
      current = join(current, segment);
      const info = lstatSync(current);
      if (info.isSymbolicLink()) evidenceFault('Symbolic links and junctions are not available as analysis evidence.');
      if (!info.isDirectory() && current !== absolute) evidenceFault('Evidence path contains a non-directory component.');
      if (current === absolute && !info.isDirectory() && !info.isFile()) evidenceFault('Evidence path must name a regular file or directory.');
    }
    const real = realpathSync.native(absolute);
    if (!isInside(root, real) || relative(absolute, real) !== '') evidenceFault('Evidence path resolves through a link or alias.');
    const info = lstatSync(real);
    if (info.isSymbolicLink() || (requireFile && !info.isFile())) evidenceFault('read_file must name a regular file.');
    return { absolute: real, relativePath: parts.join('/'), directory: info.isDirectory() };
  } catch (error) {
    if (error instanceof Fault) throw error;
    evidenceFault('Requested evidence path does not exist or cannot be read.');
  }
}

function readSafeText(absolute: string): string | null {
  let fd: number | undefined;
  try {
    const info = lstatSync(absolute);
    if (info.isSymbolicLink() || !info.isFile() || info.size > maxFileBytes) return null;
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(absolute, flags);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size > maxFileBytes || opened.dev !== info.dev || opened.ino !== info.ino) return null;
    const bounded = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < bounded.length) {
      const bytes = readSync(fd, bounded, length, bounded.length - length, length);
      if (!bytes) break;
      length += bytes;
    }
    if (length > opened.size) return null;
    const buffer = bounded.subarray(0, length);
    if (buffer.includes(0)) return null;
    const text = buffer.toString('utf8');
    if (text.includes('\uFFFD')) return null;
    try { guard(text, 'analysis_evidence'); } catch (error) {
      if (error instanceof Fault && error.code === 'sensitive_data') evidenceFault('Credential-like content was excluded from analysis evidence.');
      throw error;
    }
    return text;
  } catch (error) {
    if (error instanceof Fault) throw error;
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function walkFiles(root: string, scope: string[], depth = 0, counter = { count: 0 }): string[] {
  if (depth > maxSearchDepth || counter.count >= maxWalkEntries) return [];
  const folder = safeEntry(root, scope, false);
  if (!folder.directory) return [folder.relativePath];
  const files: string[] = [];
  const entries = [];
  let directory;
  try {
    directory = opendirSync(folder.absolute);
    while (counter.count < maxWalkEntries) {
      const entry = directory.readSync();
      if (!entry) break;
      counter.count++;
      if (safeSegment(entry.name) && !entry.isSymbolicLink() && !(entry.isDirectory() && skippedDirs.has(entry.name.toLowerCase()))) entries.push(entry);
    }
  } catch { return []; }
  finally { directory?.closeSync(); }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const parts = [...scope, entry.name];
    if (entry.isDirectory()) files.push(...walkFiles(root, parts, depth + 1, counter));
    else if (entry.isFile()) files.push(parts.join('/'));
  }
  return files;
}

function textPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (textFilenames.has(name.toLowerCase())) return true;
  const dot = name.lastIndexOf('.');
  return dot > 0 && textExtensions.has(name.slice(dot).toLowerCase());
}

/**
 * Capture bounded local evidence only. The caller must enforce its evidence approval policy
 * before including returned evidence in any outbound model request.
 */
export function captureAnalysisEvidence(root: string, requests: AnalysisEvidenceRequest[], refPrefix: string): AnalysisEvidence[] {
  if (!Array.isArray(requests) || requests.length > maxRequests) throw invalid('Too many evidence requests.');
  if (typeof refPrefix !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(refPrefix)) throw invalid('Invalid evidence reference prefix.');
  const base = safeRoot(root);
  const output: AnalysisEvidence[] = [];
  let totalChars = 0;
  const append = (source: string, text: string) => {
    if (!text.trim()) return;
    const remaining = maxTotalEvidenceChars - totalChars;
    if (remaining <= 0) return;
    const bounded = text.slice(0, Math.min(maxEvidenceChars, remaining));
    output.push({ ref: `${refPrefix}${output.length + 1}`, source, text: bounded });
    totalChars += bounded.length;
  };
  for (const raw of requests) {
    const request = parseRequest(raw);
    if (totalChars >= maxTotalEvidenceChars) break;
    if (request.kind === 'read_file') {
      const parts = validateRelative(request.path);
      try {
        const entry = safeEntry(base, parts, true);
        if (!textPath(entry.relativePath)) {
          append(entry.relativePath, '[Unavailable: only recognized text source files can be read for analysis evidence.]');
          continue;
        }
        const text = readSafeText(entry.absolute);
        if (text === null) {
          append(entry.relativePath, '[Unavailable: file is empty, binary, or exceeds the size limit.]');
          continue;
        }
        const lines = text.split(/\r?\n/);
        const start = Math.max(1, request.start_line ?? 1);
        const end = Math.min(lines.length, request.end_line ?? Math.min(lines.length, start + 199), start + 199);
        if (start > lines.length) {
          append(`${entry.relativePath}:${start}`, `[Unavailable: file has only ${lines.length} lines.]`);
          continue;
        }
        const excerpt = lines.slice(start - 1, end).map((line, index) => `${start + index}: ${line}`).join('\n');
        append(`${entry.relativePath}:${start}-${end}`, excerpt);
      } catch (error) {
        if (error instanceof Fault && error.code === 'analysis_evidence_denied'
          && !/symbolic|escapes|link or alias/i.test(error.message)) {
          append(parts.join('/'), `[Unavailable: ${error.message}]`);
          continue;
        }
        throw error;
      }
      continue;
    }
    const scopeParts = request.path === undefined || request.path === '.' ? [] : validateRelative(request.path);
    const query = request.query.toLowerCase();
    const files = walkFiles(base, scopeParts).filter(path => request.kind === 'search_files'
      ? path.toLowerCase().includes(query)
      : textPath(path));
    const limit = request.max_results ?? 10;
    let matches = 0;
    let checked = 0;
    for (const path of files) {
      if (matches >= limit || totalChars >= maxTotalEvidenceChars || ++checked > 128) break;
      try {
        const entry = safeEntry(base, validateRelative(path), true);
        if (request.kind === 'search_files') {
          matches++;
          append(entry.relativePath, entry.relativePath);
          continue;
        }
        const text = readSafeText(entry.absolute);
        if (text === null) continue;
        const lines = text.split(/\r?\n/);
        const found: string[] = [];
        for (let i = 0; i < lines.length && found.length < 20; i++) {
          if (lines[i]!.toLocaleLowerCase().includes(request.query.toLocaleLowerCase())) found.push(`${i + 1}: ${lines[i]!.slice(0, 1_000)}`);
        }
        if (found.length) {
          matches++;
          append(entry.relativePath, found.join('\n'));
        }
      } catch (error) {
        if (error instanceof Fault && error.code === 'analysis_evidence_denied') continue;
        throw error;
      }
    }
  }
  return output;
}
