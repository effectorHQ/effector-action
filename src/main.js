#!/usr/bin/env node
/**
 * effector-action — effector.toml validator for GitHub Actions.
 *
 * Validates effector.toml files in a repository:
 *   1. Schema validation (required fields, format)
 *   2. Type checking (input/output/context against 40-type catalog)
 *   3. Permission consistency (interface vs permissions alignment)
 *
 * Posts inline annotations on PRs and a summary table.
 * Zero @actions/* dependencies — uses GitHub Actions workflow commands directly.
 */

import { readFileSync, existsSync, readdirSync, statSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { env, exit } from 'node:process';
import { parseEffectorToml } from '@effectorhq/core/toml';
import { validateManifest } from '@effectorhq/core/schema';
import { isKnownType } from '@effectorhq/core/types';

// ─── GitHub Actions I/O (no @actions/core needed) ─────────

const core = {
  getInput: (name) => env[`INPUT_${name.toUpperCase().replace(/-/g, '_')}`] || '',
  setOutput: (name, value) => {
    const outputFile = env.GITHUB_OUTPUT;
    if (outputFile) {
      try { appendFileSync(outputFile, `${name}=${value}\n`); } catch {
        console.log(`::set-output name=${name}::${value}`);
      }
    } else {
      console.log(`::set-output name=${name}::${value}`);
    }
  },
  info: (msg) => console.log(msg),
  warning: (msg, props = {}) => {
    console.log(`::warning${buildLocation(props)}::${escape(msg)}`);
  },
  error: (msg, props = {}) => {
    console.log(`::error${buildLocation(props)}::${escape(msg)}`);
  },
  setFailed: (msg) => {
    console.log(`::error::${escape(msg)}`);
    if (!env.EFFECTOR_ACTION_TEST) exit(1);
  },
  summary: {
    lines: [],
    addRaw(text) { this.lines.push(text); return this; },
    addHeading(text, level = 2) { this.lines.push(`${'#'.repeat(level)} ${text}\n`); return this; },
    addTable(rows) {
      if (!rows.length) return this;
      this.lines.push(rows.map(r => `| ${r.join(' | ')} |`).join('\n') + '\n');
      return this;
    },
    async write() {
      const summaryFile = env.GITHUB_STEP_SUMMARY;
      if (summaryFile) {
        try { writeFileSync(summaryFile, this.lines.join('\n'), { flag: 'a' }); } catch {}
      }
    }
  }
};

function buildLocation({ file, line, col } = {}) {
  const parts = [];
  if (file) parts.push(`file=${file}`);
  if (line) parts.push(`line=${line}`);
  if (col) parts.push(`col=${col}`);
  return parts.length ? ` ${parts.join(',')}` : '';
}

function escape(msg) {
  return String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

// ─── Validation Logic ─────────────────────────────────────

function extractLineForKey(content, key) {
  const lines = content.split('\n');
  const idx = lines.findIndex(l => l.trim().startsWith(`${key} `) || l.trim().startsWith(`${key}=`));
  return idx === -1 ? 1 : idx + 1;
}

function validateToml(content, filePath) {
  const results = [];

  function err(code, message, line) {
    results.push({ level: 'error', code, message, file: filePath, line: line || 1 });
  }
  function warn(code, message, line) {
    results.push({ level: 'warning', code, message, file: filePath, line: line || 1 });
  }

  // Phase 1: Parse
  let def;
  try {
    def = parseEffectorToml(content);
  } catch (e) {
    err('parse-error', `Failed to parse TOML: ${e.message}`);
    return results;
  }

  // Phase 2: Schema validation
  const schema = validateManifest(def);
  for (const e of schema.errors) {
    err('schema-error', e, extractLineForKey(content, e.split("'")[1] || ''));
  }
  for (const w of schema.warnings) {
    warn('schema-warning', w);
  }

  // Phase 3: Type checking
  const iface = def.interface;
  if (iface) {
    const types = [
      ['input', iface.input],
      ['output', iface.output],
      ...(Array.isArray(iface.context) ? iface.context : []).map(t => ['context', t]),
    ];
    for (const [role, typeName] of types) {
      if (!typeName) continue;
      if (!isKnownType(typeName)) {
        warn('unknown-type', `${role} type "${typeName}" is not in the standard 40-type catalog`, extractLineForKey(content, role));
      }
    }
  } else {
    warn('missing-interface', 'No [effector.interface] section — types cannot be checked');
  }

  // Phase 4: Permission consistency
  const perms = def.permissions || {};
  if (iface) {
    const ctx = Array.isArray(iface.context) ? iface.context : [];
    // If context requires API keys but no env-read declared
    if (ctx.some(c => /key|token|credential/i.test(c)) && (!perms['env-read'] || perms['env-read'].length === 0)) {
      warn('perm-mismatch', 'Interface context includes credential types but permissions.env-read is empty');
    }
    // If context requires network-related types but network is false
    if (ctx.some(c => /API|URL|HTTP|Webhook/i.test(c)) && perms.network === false) {
      warn('perm-mismatch', 'Interface context suggests network access but permissions.network is false');
    }
  }

  return results;
}

// ─── File Discovery ───────────────────────────────────────

function findTomlFiles(searchPath) {
  const root = resolve(searchPath);
  const files = [];

  if (!existsSync(root)) return files;
  const stat = statSync(root);
  if (stat.isFile()) {
    if (root.endsWith('effector.toml')) files.push(root);
    return files;
  }

  function walk(dir) {
    let entries;
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      try {
        const s = statSync(full);
        if (s.isDirectory()) walk(full);
        else if (name === 'effector.toml') files.push(full);
      } catch {}
    }
  }

  walk(root);
  return files;
}

// ─── Main ─────────────────────────────────────────────────

export async function run() {
  const searchPath = core.getInput('path') || '.';
  const failOnWarnings = core.getInput('fail-on-warnings') === 'true';
  const jsonOutput = core.getInput('json') === 'true';

  const tomlFiles = findTomlFiles(searchPath);

  if (tomlFiles.length === 0) {
    core.info('No effector.toml files found.');
    core.setOutput('errors', '0');
    core.setOutput('warnings', '0');
    core.setOutput('files-checked', '0');
    return { errors: 0, warnings: 0, filesChecked: 0, results: [] };
  }

  let totalErrors = 0;
  let totalWarnings = 0;
  const allResults = [];

  for (const file of tomlFiles) {
    const relPath = relative(resolve('.'), file);
    const content = readFileSync(file, 'utf-8');
    const results = validateToml(content, relPath);

    for (const r of results) {
      if (r.level === 'error') {
        totalErrors++;
        core.error(r.message, { file: relPath, line: r.line });
      } else {
        totalWarnings++;
        core.warning(r.message, { file: relPath, line: r.line });
      }
    }

    allResults.push({ file: relPath, results });
  }

  // JSON output mode
  if (jsonOutput) {
    console.log(JSON.stringify({ files: allResults, errors: totalErrors, warnings: totalWarnings }, null, 2));
  }

  // Summary
  core.summary.addHeading('Effector Validate Results');
  core.summary.addTable([
    ['Metric', 'Count'],
    ['---', '---'],
    ['Files checked', String(tomlFiles.length)],
    ['Errors', String(totalErrors)],
    ['Warnings', String(totalWarnings)],
  ]);

  if (totalErrors > 0 || totalWarnings > 0) {
    core.summary.addHeading('Details', 3);
    for (const { file, results } of allResults) {
      if (results.length === 0) continue;
      core.summary.addRaw(`\n**${file}**\n`);
      for (const r of results) {
        const icon = r.level === 'error' ? ':x:' : ':warning:';
        core.summary.addRaw(`- ${icon} \`${r.code}\`: ${r.message}\n`);
      }
    }
  }

  await core.summary.write();

  // Set outputs
  core.setOutput('errors', String(totalErrors));
  core.setOutput('warnings', String(totalWarnings));
  core.setOutput('files-checked', String(tomlFiles.length));

  // Fail if needed
  if (totalErrors > 0) {
    core.setFailed(`Validation failed: ${totalErrors} error(s), ${totalWarnings} warning(s)`);
  } else if (failOnWarnings && totalWarnings > 0) {
    core.setFailed(`Validation has ${totalWarnings} warning(s) and fail-on-warnings is enabled`);
  }

  return { errors: totalErrors, warnings: totalWarnings, filesChecked: tomlFiles.length, results: allResults };
}

// Auto-run when executed directly
const isMainModule = !env.EFFECTOR_ACTION_TEST;
if (isMainModule) {
  run().catch(err => {
    core.setFailed(`Unexpected error: ${err.message}`);
  });
}
