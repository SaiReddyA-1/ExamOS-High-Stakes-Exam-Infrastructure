#!/usr/bin/env node
// Merges services/*/openapi.yaml into docs/openapi.yaml.
//
// Every path is prefixed with /api/<service>, the prefix nginx strips before it proxies to the
// service (infra/nginx/default.conf.template). Component names are prefixed with the service
// name (Run becomes AdmitcardRun) so two services can both define Error without a clash, and
// every $ref inside that service is rewritten to the new name. Security schemes are shared and
// kept once. A service whose document sets a top-level security default gets that default
// written onto each operation that does not set its own, because the merged document has no
// single default that is right for every service. Each operation is tagged with its service.
//
// The repo has no YAML library, so this is a line-based merge. It relies on the layout every
// service document uses today (two-space indent, top-level keys at column 0, path keys at
// indent 2, methods at indent 4) and throws if a document does not match, rather than guess.
//
// Usage: node tools/scripts/merge-openapi.mjs          writes docs/openapi.yaml
//        node tools/scripts/merge-openapi.mjs --check  exits 1 if docs/openapi.yaml is stale

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const outFile = join(root, 'docs', 'openapi.yaml');
const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace']);
const PREFIXED_SECTIONS = new Set(['schemas', 'responses', 'parameters', 'requestBodies', 'headers', 'examples']);

function fail(file, lineNo, msg) {
  throw new Error(`${file}:${lineNo}: ${msg}`);
}

const indentOf = (line) => line.length - line.trimStart().length;
const isBlankOrComment = (line) => line.trim() === '' || line.trimStart().startsWith('#');

// Splits a document into its top-level blocks: { key: { line, body: [lines after the key line] } }.
function topLevelBlocks(file, lines) {
  const blocks = {};
  let current = null;
  lines.forEach((line, i) => {
    if (line.includes('\t')) fail(file, i + 1, 'tab character; only spaces are supported');
    if (isBlankOrComment(line)) {
      if (current) current.body.push(line);
      return;
    }
    if (indentOf(line) === 0) {
      const m = /^([A-Za-z][\w-]*):(.*)$/.exec(line);
      if (!m) fail(file, i + 1, `unexpected top-level line: ${line}`);
      current = { line: i + 1, inline: m[2].trim(), body: [] };
      blocks[m[1]] = current;
    } else {
      if (!current) fail(file, i + 1, 'indented line before any top-level key');
      current.body.push(line);
    }
  });
  return blocks;
}

// Splits a block body into children at the given indent: [{ key, line (the key line), body }].
function children(file, body, indent, firstLine) {
  const out = [];
  body.forEach((line, i) => {
    if (isBlankOrComment(line)) {
      if (out.length) out[out.length - 1].body.push(line);
      return;
    }
    const ind = indentOf(line);
    if (ind === indent) {
      const m = /^\s*('[^']*'|"[^"]*"|[^:\s][^:]*?):(?:\s|$)/.exec(line);
      if (!m) fail(file, firstLine + i + 1, `expected a key at indent ${indent}: ${line.trim()}`);
      out.push({ key: m[1].replace(/^['"]|['"]$/g, ''), line, body: [] });
    } else if (ind > indent) {
      if (!out.length) fail(file, firstLine + i + 1, `line deeper than indent ${indent} before any key`);
      out[out.length - 1].body.push(line);
    } else {
      fail(file, firstLine + i + 1, `line shallower than indent ${indent} inside a block`);
    }
  });
  return out;
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function mergeService(service, file, state) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const blocks = topLevelBlocks(file, lines);
  if (!blocks.paths) fail(file, 1, 'no paths block');
  const prefix = capital(service);

  // Components: prefix names in the prefixed sections, keep security schemes once.
  const renames = new Map(); // "#/components/schemas/Run" -> "#/components/schemas/AdmitcardRun"
  const componentChunks = []; // [{ section, name, lines }]
  if (blocks.components) {
    if (blocks.components.inline) fail(file, blocks.components.line, 'inline components are not supported');
    for (const section of children(file, blocks.components.body, 2, blocks.components.line)) {
      if (/\S/.test(section.line.split(':').slice(1).join(':'))) {
        fail(file, blocks.components.line, `components.${section.key} must be a block, not inline`);
      }
      for (const item of children(file, section.body, 4, blocks.components.line)) {
        if (section.key === 'securitySchemes') {
          const chunk = [item.line, ...item.body].map((l) => l.trim()).join(' ');
          const type = /type:\s*(\w+)/.exec(chunk)?.[1];
          const scheme = /scheme:\s*(\w+)/.exec(chunk)?.[1] ?? '';
          const known = state.securitySchemes.get(item.key);
          if (!known) {
            state.securitySchemes.set(item.key, { from: service, lines: [item.line, ...item.body], type, scheme });
          } else if (known.type !== type || known.scheme !== scheme) {
            fail(file, blocks.components.line, `security scheme ${item.key} differs from the one in ${known.from}`);
          }
          continue;
        }
        if (!PREFIXED_SECTIONS.has(section.key)) fail(file, blocks.components.line, `unsupported components section ${section.key}`);
        const newName = prefix + item.key;
        renames.set(`#/components/${section.key}/${item.key}`, `#/components/${section.key}/${newName}`);
        const renamedKeyLine = item.line.replace(item.key, newName);
        componentChunks.push({ section: section.key, lines: [renamedKeyLine, ...item.body] });
      }
    }
  }

  const rewriteRefs = (line) =>
    line.replace(/(\$ref:\s*)(['"]?)(#\/components\/[A-Za-z]+\/[^'"\s},]+)\2/g, (whole, head, q, ref) => {
      const to = renames.get(ref);
      if (to) return `${head}${q}${to}${q}`;
      if (ref.startsWith('#/components/securitySchemes/')) return whole;
      throw new Error(`${file}: $ref ${ref} does not point at a component of ${service}`);
    });

  for (const chunk of componentChunks) {
    const list = state.components.get(chunk.section) ?? [];
    list.push(...chunk.lines.map(rewriteRefs));
    state.components.set(chunk.section, list);
  }

  // Default security of the service document, to copy onto operations that have none.
  let defaultSecurity = null;
  if (blocks.security) {
    const inline = blocks.security.inline;
    const body = blocks.security.body.filter((l) => !isBlankOrComment(l));
    if (inline) defaultSecurity = [`      security: ${inline}`];
    else defaultSecurity = ['      security:', ...body.map((l) => `      ${l}`)];
  }

  // Paths.
  if (blocks.paths.inline) fail(file, blocks.paths.line, 'inline paths are not supported');
  let operations = 0;
  for (const p of children(file, blocks.paths.body, 2, blocks.paths.line)) {
    if (!p.key.startsWith('/')) fail(file, blocks.paths.line, `path key does not start with /: ${p.key}`);
    const fullPath = `/api/${service}${p.key === '/' ? '' : p.key}`;
    if (state.paths.has(fullPath)) fail(file, blocks.paths.line, `duplicate path ${fullPath}`);
    state.paths.add(fullPath);
    state.out.push(`  ${fullPath}:`);
    for (const op of children(file, p.body, 4, blocks.paths.line)) {
      const flow = METHODS.has(op.key) && op.line.match(/^(\s*\w+:\s*\{)(.*)\}\s*$/);
      if (flow) {
        // Flow style one-liner (get: { summary: x, responses: ... }): add the tag inside the braces.
        operations += 1;
        const sec = defaultSecurity && !/security:/.test(flow[2]) ? `, security: ${defaultSecurityInline(defaultSecurity)}` : '';
        state.out.push(rewriteRefs(`${flow[1]}${flow[2].trimEnd()}, tags: [${service}]${sec} }`));
        state.out.push(...op.body.map(rewriteRefs));
        continue;
      }
      state.out.push(rewriteRefs(op.line));
      if (!METHODS.has(op.key)) {
        state.out.push(...op.body.map(rewriteRefs));
        continue;
      }
      operations += 1;
      const own = op.body.filter((l) => indentOf(l) === 6 && !isBlankOrComment(l));
      if (own.some((l) => /^\s*tags:/.test(l))) fail(file, blocks.paths.line, `${p.key} ${op.key} already has tags`);
      state.out.push(`      tags: [${service}]`);
      if (defaultSecurity && !own.some((l) => /^\s*security:/.test(l))) state.out.push(...defaultSecurity);
      state.out.push(...op.body.map(rewriteRefs));
    }
  }
  return operations;
}

// Default security as one flow value, for flow style operations.
function defaultSecurityInline(lines) {
  const first = lines[0].trim().replace(/^security:\s*/, '');
  if (first) return first;
  return `[${lines.slice(1).map((l) => l.trim().replace(/^- /, '')).join(', ')}]`;
}

function build() {
  const servicesDir = join(root, 'services');
  const services = readdirSync(servicesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(servicesDir, d.name, 'openapi.yaml')))
    .map((d) => d.name)
    .sort();
  const state = { out: [], paths: new Set(), components: new Map(), securitySchemes: new Map() };
  const counts = [];
  for (const service of services) {
    const n = mergeService(service, join(servicesDir, service, 'openapi.yaml'), state);
    counts.push(`${service} ${n}`);
  }

  const doc = [
    '# Generated by tools/scripts/merge-openapi.mjs from services/*/openapi.yaml. Do not edit by hand.',
    'openapi: 3.1.0',
    'info:',
    '  title: ExamOS API',
    '  version: 1.0.0',
    '  description: >',
    '    All service APIs behind the nginx gateway. Each path carries the /api/<service> prefix that nginx',
    '    strips before proxying, and each operation is tagged with its service. Component names carry the',
    '    service name as a prefix. Platform routes (/health, /ops/*, /control/*) come from the shared',
    '    platform package and are listed only where a service document lists them.',
    '    Merged from: ' + counts.join(', ') + ' operations.',
    'servers:',
    '  - url: http://localhost:8080',
    'tags:',
    ...services.map((s) => `  - name: ${s}`),
    'paths:',
    ...state.out,
    'components:',
    '  securitySchemes:',
    ...[...state.securitySchemes.values()].flatMap((s) => s.lines),
  ];
  for (const [section, lines] of state.components) {
    doc.push(`  ${section}:`, ...lines);
  }
  return doc.map((l) => l.replace(/\s+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

const output = build();
if (process.argv.includes('--check')) {
  const current = existsSync(outFile) ? readFileSync(outFile, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current !== output) {
    console.error('docs/openapi.yaml is stale: run node tools/scripts/merge-openapi.mjs');
    process.exit(1);
  }
  console.log('docs/openapi.yaml is up to date');
} else {
  writeFileSync(outFile, output);
  console.log(`wrote docs/openapi.yaml (${output.split('\n').length - 1} lines)`);
}
