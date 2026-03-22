#!/usr/bin/env node
#!/usr/bin/env node

// src/main.js
import { readFileSync as readFileSync2, existsSync, readdirSync, statSync, appendFileSync, writeFileSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { env, exit } from "node:process";

// node_modules/@effectorhq/core/src/toml-parser.js
function extractField(content, key) {
  const match = content.match(new RegExp(`^\\s*${key}\\s*=\\s*"(.+?)"`, "m"));
  return match ? match[1] : null;
}
function extractBoolField(content, key) {
  const match = content.match(new RegExp(`^\\s*${key}\\s*=\\s*(true|false)`, "m"));
  return match ? match[1] === "true" : false;
}
function extractIntField(content, key) {
  const match = content.match(new RegExp(`^\\s*${key}\\s*=\\s*(\\d+)`, "m"));
  return match ? parseInt(match[1], 10) : null;
}
function extractArrayField(content, key) {
  const match = content.match(new RegExp(`^\\s*${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m"));
  if (!match)
    return [];
  return match[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
}
function extractSection(content, header) {
  const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\[${escaped}\\]\\s*$`, "m");
  const match = pattern.exec(content);
  if (!match)
    return "";
  const start = match.index + match[0].length;
  const nextSection = content.indexOf("\n[", start);
  return nextSection === -1 ? content.slice(start) : content.slice(start, nextSection);
}
function parseEffectorToml(content) {
  const root = extractSection(content, "effector");
  const iface = extractSection(content, "effector.interface");
  const perms = extractSection(content, "effector.permissions");
  return {
    name: extractField(root, "name"),
    version: extractField(root, "version"),
    type: extractField(root, "type"),
    description: extractField(root, "description"),
    interface: {
      input: extractField(iface, "input"),
      output: extractField(iface, "output"),
      context: extractArrayField(iface, "context"),
      nondeterminism: extractField(iface, "nondeterminism"),
      idempotent: extractBoolField(iface, "idempotent") || null,
      tokenBudget: extractIntField(iface, "token-budget"),
      latencyP50: extractIntField(iface, "latency-p50")
    },
    permissions: {
      network: extractBoolField(perms, "network"),
      subprocess: extractBoolField(perms, "subprocess"),
      envRead: extractArrayField(perms, "env-read"),
      envWrite: extractArrayField(perms, "env-write"),
      filesystem: extractArrayField(perms, "filesystem")
    }
  };
}

// node_modules/@effectorhq/core/src/schema-validator.js
var VALID_TYPES = ["skill", "extension", "workflow", "workspace", "bridge", "prompt"];
var NAME_PATTERN = /^(@[a-z0-9-]+\/)?[a-z0-9-]{2,64}$/;
var SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\w.]+)?(?:\+[\w.]+)?$/;
function validateManifest(manifest) {
  const errors = [];
  const warnings = [];
  for (const field of ["name", "version", "type", "description"]) {
    if (!manifest[field]) {
      errors.push(`Missing required field: ${field}`);
    }
  }
  if (manifest.name && !NAME_PATTERN.test(manifest.name)) {
    errors.push(`Invalid name "${manifest.name}": must be kebab-case, 2-64 chars, optional @scope prefix`);
  }
  if (manifest.version && !SEMVER_PATTERN.test(manifest.version)) {
    errors.push(`Invalid version "${manifest.version}": must be valid semver`);
  }
  if (manifest.type && !VALID_TYPES.includes(manifest.type)) {
    errors.push(`Invalid type "${manifest.type}": must be one of ${VALID_TYPES.join(", ")}`);
  }
  if (manifest.description) {
    if (manifest.description.length < 10) {
      errors.push(`Description too short (${manifest.description.length} chars): minimum 10`);
    }
    if (manifest.description.length > 200) {
      errors.push(`Description too long (${manifest.description.length} chars): maximum 200`);
    }
  }
  if (!manifest.interface?.input && !manifest.interface?.output && manifest.type !== "workspace") {
    warnings.push("No [effector.interface] declared \u2014 recommended for type-checked composition");
  }
  return { valid: errors.length === 0, errors, warnings };
}

// node_modules/@effectorhq/core/src/type-checker.js
import { readFileSync } from "node:fs";
var _catalog = null;
var _catalogSearched = false;
function loadCatalog() {
  if (_catalogSearched)
    return _catalog;
  _catalogSearched = true;
  try {
    const catalogPath = new URL("./types-catalog.json", import.meta.url);
    _catalog = JSON.parse(readFileSync(catalogPath, "utf-8"));
  } catch {
  }
  return _catalog;
}
function isKnownType(name) {
  const catalog = loadCatalog();
  if (!catalog)
    return false;
  for (const role of ["input", "output", "context"]) {
    if (name in catalog.types[role])
      return true;
    for (const def of Object.values(catalog.types[role])) {
      if (def.aliases?.includes(name))
        return true;
    }
  }
  return false;
}

// src/main.js
var core = {
  getInput: (name) => env[`INPUT_${name.toUpperCase().replace(/-/g, "_")}`] || "",
  setOutput: (name, value) => {
    const outputFile = env.GITHUB_OUTPUT;
    if (outputFile) {
      try {
        appendFileSync(outputFile, `${name}=${value}
`);
      } catch {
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
    if (!env.EFFECTOR_ACTION_TEST)
      exit(1);
  },
  summary: {
    lines: [],
    addRaw(text) {
      this.lines.push(text);
      return this;
    },
    addHeading(text, level = 2) {
      this.lines.push(`${"#".repeat(level)} ${text}
`);
      return this;
    },
    addTable(rows) {
      if (!rows.length)
        return this;
      this.lines.push(rows.map((r) => `| ${r.join(" | ")} |`).join("\n") + "\n");
      return this;
    },
    async write() {
      const summaryFile = env.GITHUB_STEP_SUMMARY;
      if (summaryFile) {
        try {
          writeFileSync(summaryFile, this.lines.join("\n"), { flag: "a" });
        } catch {
        }
      }
    }
  }
};
function buildLocation({ file, line, col } = {}) {
  const parts = [];
  if (file)
    parts.push(`file=${file}`);
  if (line)
    parts.push(`line=${line}`);
  if (col)
    parts.push(`col=${col}`);
  return parts.length ? ` ${parts.join(",")}` : "";
}
function escape(msg) {
  return String(msg).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function extractLineForKey(content, key) {
  const lines = content.split("\n");
  const idx = lines.findIndex((l) => l.trim().startsWith(`${key} `) || l.trim().startsWith(`${key}=`));
  return idx === -1 ? 1 : idx + 1;
}
function validateToml(content, filePath) {
  const results = [];
  function err(code, message, line) {
    results.push({ level: "error", code, message, file: filePath, line: line || 1 });
  }
  function warn(code, message, line) {
    results.push({ level: "warning", code, message, file: filePath, line: line || 1 });
  }
  let def;
  try {
    def = parseEffectorToml(content);
  } catch (e) {
    err("parse-error", `Failed to parse TOML: ${e.message}`);
    return results;
  }
  const schema = validateManifest(def);
  for (const e of schema.errors) {
    err("schema-error", e, extractLineForKey(content, e.split("'")[1] || ""));
  }
  for (const w of schema.warnings) {
    warn("schema-warning", w);
  }
  const iface = def.interface;
  if (iface) {
    const types = [
      ["input", iface.input],
      ["output", iface.output],
      ...(Array.isArray(iface.context) ? iface.context : []).map((t) => ["context", t])
    ];
    for (const [role, typeName] of types) {
      if (!typeName)
        continue;
      if (!isKnownType(typeName)) {
        warn("unknown-type", `${role} type "${typeName}" is not in the standard 40-type catalog`, extractLineForKey(content, role));
      }
    }
  } else {
    warn("missing-interface", "No [effector.interface] section \u2014 types cannot be checked");
  }
  const perms = def.permissions || {};
  if (iface) {
    const ctx = Array.isArray(iface.context) ? iface.context : [];
    if (ctx.some((c) => /key|token|credential/i.test(c)) && (!perms["env-read"] || perms["env-read"].length === 0)) {
      warn("perm-mismatch", "Interface context includes credential types but permissions.env-read is empty");
    }
    if (ctx.some((c) => /API|URL|HTTP|Webhook/i.test(c)) && perms.network === false) {
      warn("perm-mismatch", "Interface context suggests network access but permissions.network is false");
    }
  }
  return results;
}
function findTomlFiles(searchPath) {
  const root = resolve(searchPath);
  const files = [];
  if (!existsSync(root))
    return files;
  const stat = statSync(root);
  if (stat.isFile()) {
    if (root.endsWith("effector.toml"))
      files.push(root);
    return files;
  }
  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === "node_modules" || name.startsWith("."))
        continue;
      const full = join(dir, name);
      try {
        const s = statSync(full);
        if (s.isDirectory())
          walk(full);
        else if (name === "effector.toml")
          files.push(full);
      } catch {
      }
    }
  }
  walk(root);
  return files;
}
async function run() {
  const searchPath = core.getInput("path") || ".";
  const failOnWarnings = core.getInput("fail-on-warnings") === "true";
  const jsonOutput = core.getInput("json") === "true";
  const tomlFiles = findTomlFiles(searchPath);
  if (tomlFiles.length === 0) {
    core.info("No effector.toml files found.");
    core.setOutput("errors", "0");
    core.setOutput("warnings", "0");
    core.setOutput("files-checked", "0");
    return { errors: 0, warnings: 0, filesChecked: 0, results: [] };
  }
  let totalErrors = 0;
  let totalWarnings = 0;
  const allResults = [];
  for (const file of tomlFiles) {
    const relPath = relative(resolve("."), file);
    const content = readFileSync2(file, "utf-8");
    const results = validateToml(content, relPath);
    for (const r of results) {
      if (r.level === "error") {
        totalErrors++;
        core.error(r.message, { file: relPath, line: r.line });
      } else {
        totalWarnings++;
        core.warning(r.message, { file: relPath, line: r.line });
      }
    }
    allResults.push({ file: relPath, results });
  }
  if (jsonOutput) {
    console.log(JSON.stringify({ files: allResults, errors: totalErrors, warnings: totalWarnings }, null, 2));
  }
  core.summary.addHeading("Effector Validate Results");
  core.summary.addTable([
    ["Metric", "Count"],
    ["---", "---"],
    ["Files checked", String(tomlFiles.length)],
    ["Errors", String(totalErrors)],
    ["Warnings", String(totalWarnings)]
  ]);
  if (totalErrors > 0 || totalWarnings > 0) {
    core.summary.addHeading("Details", 3);
    for (const { file, results } of allResults) {
      if (results.length === 0)
        continue;
      core.summary.addRaw(`
**${file}**
`);
      for (const r of results) {
        const icon = r.level === "error" ? ":x:" : ":warning:";
        core.summary.addRaw(`- ${icon} \`${r.code}\`: ${r.message}
`);
      }
    }
  }
  await core.summary.write();
  core.setOutput("errors", String(totalErrors));
  core.setOutput("warnings", String(totalWarnings));
  core.setOutput("files-checked", String(tomlFiles.length));
  if (totalErrors > 0) {
    core.setFailed(`Validation failed: ${totalErrors} error(s), ${totalWarnings} warning(s)`);
  } else if (failOnWarnings && totalWarnings > 0) {
    core.setFailed(`Validation has ${totalWarnings} warning(s) and fail-on-warnings is enabled`);
  }
  return { errors: totalErrors, warnings: totalWarnings, filesChecked: tomlFiles.length, results: allResults };
}
var isMainModule = !env.EFFECTOR_ACTION_TEST;
if (isMainModule) {
  run().catch((err) => {
    core.setFailed(`Unexpected error: ${err.message}`);
  });
}
export {
  run
};
