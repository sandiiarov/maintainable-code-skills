#!/usr/bin/env node
// maintain.ts — zero-install Tailwind maintainability loop.
// Usage:
//   npx -y @oxc-node/cli@1.0.4 maintain.ts                      # whole project class validation
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --changed            # working tree vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --staged             # index vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --commit [ref]       # one commit vs its parent (default HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --base origin/main   # branch vs merge-base(ref, HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --pr <number>        # GitHub pull request via gh
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --files a.tsx b.jsx  # explicit files
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --json               # machine-readable
import { spawnSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { existsSync, readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";

const SKILL = "tailwind-maintainable-code";
const OXLINT = "oxlint@1.98.0";
type Args = {
  base: string | null;
  json: boolean;
  root: string;
  skipRoot: boolean;
  changed: boolean;
  staged: boolean;
  commit: string | null;
  pr: string | null;
  files: string[] | null;
};
type ScopeKind = "files" | "changed" | "staged" | "commit" | "pr" | "base" | "none" | "error" | "repo";
type Scope = {
  kind: ScopeKind;
  label: string;
  files: string[];
  patch?: string;
  untracked?: string[];
  note?: string | null;
  error?: boolean;
  base?: string;
};
type DiffData = { added: Map<string, Set<number>>; newFiles: Set<string> };
type Info = { root: string; hasPackageJson: boolean; hasNodeModules: boolean; isGit: boolean; tailwindVersion: string | null };
type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string; error: Error | undefined; ms: number };
type RunOpts = { cwd?: string; timeout?: number };
type TailwindFinding = {
  source: string;
  file: string;
  line: number;
  rule: string;
  guideline: string | null;
  message: string;
  help: string | null;
  introduced: boolean;
};
type TailwindResult = {
  tool: string;
  skipped?: string;
  toolFailure?: boolean;
  note?: string;
  ran?: boolean;
  ms?: number;
  itemCount?: number;
  items?: TailwindFinding[];
  byRule?: Record<string, number>;
  entryPoint?: string;
  introduced?: number;
  preExisting?: number;
  warnedNoNodeModules?: boolean;
};
type TailwindConfig = {
  jsPlugins?: string[];
  settings?: { tailwindcss?: Record<string, unknown> } & Record<string, unknown>;
  rules?: Record<string, string>;
  categories?: Record<string, string>;
  [key: string]: unknown;
};
type Check = {
  name: string;
  outcome: string;
  reason?: string;
  ms?: number;
  findings?: number;
  fix?: number;
  existing?: number;
  entryPoint?: string | null;
  rules?: Record<string, number>;
};
type PubFinding = { origin: string; guideline?: string; rule: string; file: string; line?: number; message?: string; help?: string };
type State = {
  args: Args;
  root: string;
  scope: Scope | null;
  diff: DiffData;
  templateConfig: string;
};

const state = {} as State;

function parseArgs(argv: string[]): Args {
  const out: Args = { base: null, json: false, root: process.cwd(), skipRoot: false, changed: false, staged: false, commit: null, pr: null, files: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") out.base = argv[++i];
    else if (a === "--changed") out.changed = true;
    else if (a === "--staged") out.staged = true;
    else if (a === "--commit") out.commit = argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : "HEAD";
    else if (a === "--pr") out.pr = argv[++i];
    else if (a === "--files") { out.files = []; while (argv[i + 1] && !argv[i + 1].startsWith("-")) out.files.push(argv[++i]); }
    else if (a === "--json") out.json = true;
    else if (a === "--root") out.root = argv[++i];
    else if (a === "--help" || a === "-h") { console.log(readFileSync(new URL(import.meta.url), "utf8").split("import ")[0].replace(/^#!/, "")); process.exit(0); }
    else if (!a.startsWith("-")) out.root = a;
  }
  out.root = resolve(out.root);
  return out;
}

function run(bin: string, args: string[], opts: RunOpts = {}): RunResult {
  const t0 = Date.now();
  const res = spawnSync(bin, args, { cwd: opts.cwd || state.root, encoding: "utf8", timeout: opts.timeout || 180000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CI: "1" } });
  return { ok: res.status === 0, status: res.status, stdout: res.stdout || "", stderr: res.stderr || "", error: res.error, ms: Date.now() - t0 };
}
// npx from tmpdir so a repo .npmrc (min-release-age, registry) cannot break resolution
function npx(spec: string, args: string[], opts: RunOpts = {}): RunResult {
  const extra = process.env.MAINTAIN_OFFLINE === "1" ? ["--offline"] : ["--yes"];
  return run("npx", [...extra, spec, ...args], { cwd: tmpdir(), ...opts });
}

const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|coverage|vendor)(\/|$)|(^|\/)\.[^/]+(\/|$)/;
const STYLE_RE = /\.(ts|tsx|js|jsx|mts|cts)$/i;
const isStylePath = (f: string): boolean => STYLE_RE.test(f) && !f.endsWith(".d.ts") && !SKIP_DIR.test(f);
const stylePaths = (list: string[]): string[] => list.map((f) => f.replace(/^\.\//, "").trim()).filter((f) => f && isStylePath(f));
const relPath = (file: string | null | undefined): string => {
  const f = (file || "").replace(/^\.\//, "");
  const root = state.root.replace(/\/$/, "") + "/";
  return f.startsWith(root) ? f.slice(root.length) : f;
};
const inScope = (file: string): boolean => {
  const scope = state.scope;
  if (!scope || !scope.files.length) return true;
  const f = relPath(file);
  return scope.files.some((p) => f === p || f.endsWith("/" + p));
};

function projectInfo(root: string): Info {
  const pkg = join(root, "package.json");
  const info: Info = { root, hasPackageJson: existsSync(pkg), hasNodeModules: existsSync(join(root, "node_modules")), isGit: false, tailwindVersion: null };
  if (info.hasPackageJson) {
    try { const j = JSON.parse(readFileSync(pkg, "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }; const all = { ...(j.dependencies || {}), ...(j.devDependencies || {}) }; info.tailwindVersion = all.tailwindcss || null; } catch {}
  }
  info.isGit = run("git", ["rev-parse", "--show-toplevel"]).ok;
  return info;
}

function gitScopeFiles(args: string[]): string[] | null {
  const r = run("git", args);
  if (!r.ok) return null;
  return [...new Set(stylePaths(r.stdout.split("\n")))];
}

function resolveScope(info: Info): Scope | null {
  const a = state.args;
  const mk = (kind: ScopeKind, label: string, files: string[], extra: Partial<Scope> = {}): Scope => ({ kind, label, files, ...extra });
  const count = (n: number): string => `${n} file${n === 1 ? "" : "s"}`;
  if (a.files) {
    const f = stylePaths(a.files);
    const present = f.filter((x) => existsSync(join(state.root, x)));
    const missing = f.filter((x) => !present.includes(x));
    return mk("files", `explicit files (${count(present.length)})`, present, { note: missing.length ? `ignored ${missing.length} path(s) not found: ${missing.slice(0, 3).join(", ")}` : null });
  }
  if (!info.isGit) {
    if (a.changed || a.staged || a.commit || a.base || a.pr) return { kind: "none", label: "not a git repository", files: [] };
    return null;
  }
  if (a.changed) {
    const tracked = gitScopeFiles(["diff", "--name-only", "HEAD"]) || [];
    const untracked = gitScopeFiles(["ls-files", "--others", "--exclude-standard"]) || [];
    const files = [...new Set([...tracked, ...untracked])];
    const patch = run("git", ["diff", "HEAD"]).stdout;
    return mk("changed", `working tree vs HEAD (${count(files.length)})`, files, { patch, untracked, note: untracked.length ? `${untracked.length} untracked file(s)` : null });
  }
  if (a.staged) {
    const files = gitScopeFiles(["diff", "--cached", "--name-only"]) || [];
    return mk("staged", `staged vs HEAD (${count(files.length)})`, files, { patch: run("git", ["diff", "--cached"]).stdout });
  }
  if (a.commit) {
    const check = run("git", ["rev-parse", "--verify", "--quiet", a.commit + "^{commit}"]);
    if (!check.ok) return { kind: "error", label: `commit '${a.commit}' not found`, files: [], error: true };
    const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const hasParent = run("git", ["rev-parse", "--verify", "--quiet", a.commit + "^"]).ok;
    const from = hasParent ? a.commit + "^" : EMPTY;
    const files = gitScopeFiles(["diff", "--name-only", from, a.commit]) || [];
    return mk("commit", `commit ${run("git", ["log", "-1", "--pretty=%h %s", a.commit]).stdout.trim()}`, files, { patch: run("git", ["diff", from, a.commit]).stdout });
  }
  if (a.pr) {
    const gh = run("gh", ["pr", "diff", String(a.pr), "--name-only"]);
    if (!gh.ok) return { kind: "error", label: `gh pr diff ${a.pr} failed: ${(gh.stderr || "").trim().split("\n")[0].slice(0, 140)}`, files: [], error: true };
    return mk("pr", `pull request #${a.pr} (${count(stylePaths(gh.stdout.split("\n")).length)})`, stylePaths(gh.stdout.split("\n")), { patch: run("gh", ["pr", "diff", String(a.pr)]).stdout });
  }
  if (a.base) {
    const check = run("git", ["rev-parse", "--verify", "--quiet", a.base + "^{commit}"]);
    if (!check.ok) return { kind: "error", label: `base ref '${a.base}' not found`, files: [], error: true };
    const mb = run("git", ["merge-base", a.base, "HEAD"]);
    const base = mb.ok ? mb.stdout.trim() : a.base;
    return mk("base", `branch vs ${a.base} (${count((gitScopeFiles(["diff", "--name-only", `${base}...HEAD`]) || []).length)})`, gitScopeFiles(["diff", "--name-only", `${base}...HEAD`]) || [], { base, patch: run("git", ["diff", `${base}...HEAD`]).stdout });
  }
  return null;
}

function parseDiff(patch: string | null | undefined): DiffData {
  const added = new Map<string, Set<number>>();
  const newFiles = new Set<string>();
  let file: string | null = null, newLine = 0, inHunk = false;
  for (const line of (patch || "").split("\n")) {
    if (line.startsWith("diff --git ")) { const m = line.match(/ b\/(.+)$/); file = m ? m[1]! : null; inHunk = false; continue; }
    if (line.startsWith("new file mode") && file) { newFiles.add(file); continue; }
    if (line.startsWith("+++ ")) { const p = line.slice(4).trim(); file = p === "/dev/null" ? null : p.replace(/^b\//, ""); inHunk = false; continue; }
    if (line.startsWith("@@")) { const m = line.match(/\+(\d+)(?:,(\d+))?/); if (m) { newLine = Number(m[1]!); inHunk = true; } continue; }
    if (!inHunk || !file) continue;
    if (line.startsWith("+")) { if (!added.has(file)) added.set(file, new Set<number>()); added.get(file)!.add(newLine); newLine++; }
    else if (line.startsWith("-")) {}
    else if (line.startsWith(" ")) newLine++;
    else if (line.startsWith("\\")) {}
    else inHunk = false;
  }
  return { added, newFiles };
}

function introducedByDiff(file: string, line: number): boolean {
  const scope = state.scope;
  if (!scope) return true;
  if (scope.kind === "files") return true;
  const f = relPath(file);
  if (scope.untracked && scope.untracked.includes(f)) return true;
  if (state.diff.newFiles.has(f)) return true;
  const set = state.diff.added.get(f);
  return Boolean(set && set.has(Number(line)));
}

// ---- tailwind tags -------------------------------------------------------
const TW_TAGS: Record<string, string> = {
  "no-unknown-classes": "t5", "no-conflicting-classes": "t5", "no-contradicting-variants": "t5", "no-duplicate-classes": "t5",
  "no-deprecated-classes": "t5", "no-dynamic-classes": "t2", "no-arbitrary-value": "t1", "no-unnecessary-arbitrary-value": "t1",
  "prefer-scale-token": "t1", "prefer-theme-tokens": "t1", "enforce-sort-order": "t10", "enforce-consistent-important-position": "t7",
  "enforce-logical": "t11", "no-hardcoded-colors": "t6", "no-default-palette": "t6", "no-dark-without-light": "t6",
  "max-class-count": "t10", "enforce-canonical": "t1", "enforce-shorthand": "t11", "enforce-consistent-line-wrapping": "t10"
};

function collectFiles(root: string, re: RegExp, cap = 20000): string[] {
  const files: string[] = [];
  const walk = (dir: string, rel: string): void => {
    if (files.length >= cap) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const rp = rel ? rel + "/" + ent.name : ent.name;
      if (SKIP_DIR.test(rp)) continue;
      if (ent.isDirectory()) walk(join(dir, ent.name), rp);
      else if (re.test(ent.name) && !ent.name.endsWith(".d.ts") && files.length < cap) files.push(rp);
    }
  };
  walk(root, "");
  return files;
}

function findTailwindEntry(root: string): string | null {
  const css = collectFiles(root, /\.css$/i, 3000);
  for (const f of css) {
    try { const t = readFileSync(join(root, f), "utf8"); if (/@import\s+["']tailwindcss["']/.test(t)) return f; } catch {}
  }
  return null;
}

function installedTailwindVersion(entry: string): string | null {
  let dir = join(state.root, entry);
  for (let i = 0; i < 8; i++) {
    dir = dirname(dir);
    const pkg = join(dir, "node_modules", "tailwindcss", "package.json");
    if (existsSync(pkg)) {
      try { return String((JSON.parse(readFileSync(pkg, "utf8")) as { version?: string }).version || ""); } catch { return null; }
    }
    if (dir === state.root || dir === dirname(dir)) break;
  }
  return null;
}
function stepTailwind(info: Info): TailwindResult {
  const entry = findTailwindEntry(state.root);
  if (!entry) return { tool: "tailwind", skipped: "no CSS file with @import tailwindcss found" };
  const installed = installedTailwindVersion(entry);
  const version = installed || info.tailwindVersion || "";
  if (!version) return { tool: "tailwind", skipped: "tailwindcss not detected (no dependency, no installed package)" };
  if (!/^v?4\./.test(String(version).trim().replace(/^[\^~>= ]+/, ""))) return { tool: "tailwind", skipped: `tailwindcss v4 required (found ${version})` };
  if (!installed) return { tool: "tailwind", skipped: "tailwindcss is not installed (needs node_modules)" };
  const pluginCandidates = [
    join(state.root, "node_modules", "oxlint-tailwindcss", "dist", "index.cjs"),
    join(homedir(), ".cache", "maintainable-code", "plugins", "node_modules", "oxlint-tailwindcss", "dist", "index.cjs"),
  ];
  const pluginPath = pluginCandidates.find((p) => existsSync(p));
  if (!pluginPath) return { tool: "tailwind", skipped: "oxlint-tailwindcss not installed (repo node_modules or ~/.cache/maintainable-code/plugins)" };
  const targets = (state.scope && state.scope.files.length ? state.scope.files : collectFiles(state.root, STYLE_RE)).filter((f) => STYLE_RE.test(f));
  if (!targets.length) return { tool: "tailwind", skipped: "no JS/TS files in scope to lint classes" };
  const cfg = JSON.parse(readFileSync(join(state.templateConfig), "utf8")) as TailwindConfig;
  cfg.jsPlugins = [pluginPath];
  cfg.settings = { ...(cfg.settings || {}), tailwindcss: { ...(cfg.settings && cfg.settings.tailwindcss), entryPoint: join(state.root, entry) } };
  const tmpDir = mkdtempSync(join(tmpdir(), "tailwind-skill-"));
  const tmp = join(tmpDir, "tailwind-lint.json");
  writeFileSync(tmp, JSON.stringify(cfg));
  let stdout = "", ms = 0, bad = 0, err: Error | undefined = undefined;
  try {
    for (let i = 0; i < targets.length; i += 300) {
      const part = targets.slice(i, i + 300).map((f) => join(state.root, f));
      const r = npx(OXLINT, ["-c", tmp, ...part]);
      stdout += r.stdout; ms += r.ms; if ((r.status ?? 0) > 1) bad = r.status ?? 1; if (r.error) err = r.error;
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  const items: TailwindFinding[] = [];
  const byRule: Record<string, number> = {};
  for (const l of stdout.split("\n")) {
    const m = l.match(/^(.+?):(\d+):(\d+):\s+(?:warning|error|info)\s+([a-z0-9-]+)\(([a-z0-9-]+)\):\s*(.*)$/i);
    if (!m) continue;
    let text = m[6] || ""; let help: string | null = null;
    const hi = text.indexOf(" help: "); if (hi >= 0) { help = text.slice(hi + 7).trim(); text = text.slice(0, hi).trim(); }
    const file = relPath(m[1]!); const line = Number(m[2]!);
    const rule = m[5]!;
    byRule[rule] = (byRule[rule] || 0) + 1;
    items.push({ source: "tailwind", file, line, rule, guideline: TW_TAGS[rule] || null, message: text, help, introduced: introducedByDiff(file, line) });
  }
  return { tool: "tailwind", ran: true, toolFailure: bad > 1 || Boolean(err), ms, itemCount: items.length, items, byRule, entryPoint: entry, introduced: items.filter((i) => i.introduced).length, preExisting: items.filter((i) => !i.introduced).length, warnedNoNodeModules: false };
}

function main() {
  state.args = parseArgs(process.argv.slice(2));
  state.root = state.args.root;
  const selfDir = new URL(".", import.meta.url).pathname;
  state.templateConfig = resolve(selfDir, "../references/tailwind.json");
  const info = projectInfo(state.root);
  const scope = resolveScope(info);
  state.scope = scope;
  state.diff = parseDiff(scope && scope.patch);
  if (scope && scope.error) { console.error(`scope error: ${scope.label}`); process.exit(2); }
  if (scope && scope.kind !== "none" && scope.files.length === 0) {
    const report = { skill: SKILL, repo: state.root, scope: { kind: scope.kind, label: scope.label, files: [] }, hasNodeModules: info.hasNodeModules, status: "clean", exitCode: 0, counts: { fix: 0, existing: 0 }, fix: [], existing: [], checks: [], notes: ["no JS/TS files in scope"] };
    if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
    console.log(SKILL); console.log(""); console.log(`repo    ${state.root}`); console.log(`scope   ${scope.label}`); console.log(""); console.log("no JS/TS files in scope"); console.log(""); console.log("RESULT  clean");
    process.exit(0);
  }
  const steps = [stepTailwind(info)];
  const tailwind = steps[0];

  const pub = (it: TailwindFinding): PubFinding => {
    const out: PubFinding = { origin: it.source, rule: it.rule, file: relPath(it.file || "") };
    if (it.guideline) out.guideline = it.guideline;
    if (it.line) out.line = it.line;
    if (it.message) out.message = it.message;
    if (it.help) out.help = it.help;
    return out;
  };
  const all = tailwind.items || [];
  const fix = all.filter((i) => i.introduced).map(pub);
  const existing = all.filter((i) => !i.introduced).map(pub);
  const toolFailure = steps.some((s) => s.toolFailure);
  const coverageGap = Boolean(tailwind.skipped);
  const status = toolFailure || fix.length ? "fix" : existing.length || coverageGap ? "attention" : "clean";

  const check = (name: string, s: TailwindResult, extra: Record<string, unknown> = {}): Check => {
    if (s.skipped) return { name, outcome: "skipped", reason: s.skipped };
    if (s.toolFailure) return { name, outcome: "failed", reason: s.note || "tool failed" };
    return { name, outcome: "ok", ms: s.ms, ...extra };
  };
  const checks = [
    check("tailwind", tailwind, { findings: tailwind.itemCount || 0, fix: tailwind.introduced || 0, existing: tailwind.preExisting || 0, entryPoint: tailwind.entryPoint || null, rules: tailwind.byRule || {} }),
  ];
  const scopeOut = scope ? { kind: scope.kind, label: scope.label, files: scope.files } : { kind: "repo", label: "whole repo", files: collectFiles(state.root, STYLE_RE) };
  const notes = [scope && scope.note].filter((n): n is string => Boolean(n));
  const report = {
    skill: SKILL, repo: state.root, scope: scopeOut, hasNodeModules: info.hasNodeModules,
    status, exitCode: status === "fix" ? 1 : 0, counts: { fix: fix.length, existing: existing.length },
    fix, existing,
    checks, notes,
    config: { tailwind: state.templateConfig },
  };
  if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(status === "fix" ? 1 : 0); }

  const itemLine = (it: PubFinding): string => {
    const tag = it.guideline ? it.guideline : it.origin;
    const rel = it.rule || "issue";
    const loc = it.file ? `${it.file}${it.line ? ":" + it.line : ""}` : "";
    const lines = [`  ${tag.padEnd(7)} ${rel.padEnd(24)} ${loc}`.trimEnd()];
    const detail = [it.message, it.help].filter(Boolean).join(" — ");
    if (detail) lines.push(`          ${detail}`);
    return lines.join("\n");
  };
  const checkLine = (c: Check): string => {
    const name = c.name.padEnd(10);
    if (c.outcome === "skipped") return `  ${name} skipped       ${c.reason}`;
    if (c.outcome === "failed") return `  ${name} failed        ${c.reason}`;
    const ms = ((c.ms || 0) / 1000).toFixed(1) + "s";
    let info = "";
    if (c.name === "tailwind") info = `${c.findings} findings (${c.fix} fix, ${c.existing} existing) · ${c.entryPoint || "-"}`;
    return `  ${name} ${c.outcome.padEnd(8)} ${ms.padStart(5)}  ${info}`;
  };
  const section = (title: string, list: PubFinding[]): void => {
    if (!list.length) return;
    console.log(`${title} (${list.length})`);
    for (const it of list.slice(0, 12)) console.log(itemLine(it));
    if (list.length > 12) console.log(`  … and ${list.length - 12} more (use --json for the full list)`);
    console.log("");
  };

  console.log(SKILL);
  console.log("");
  console.log(`repo    ${state.root}`);
  console.log(`scope   ${scope ? scope.label : "whole repo"}`);
  console.log(`deps    node_modules ${info.hasNodeModules ? "present" : "absent"}`);
  for (const n of notes) console.log(`note    ${n}`);
  console.log("");
  section("FIX", fix);
  section("EXISTING", existing);
  console.log("CHECKS");
  for (const c of checks) console.log(checkLine(c));
  console.log("");
  const parts = [];
  if (fix.length) parts.push(`${fix.length} to fix`);
  if (existing.length) parts.push(`${existing.length} existing`);
  if (coverageGap) parts.push("coverage partial");
  console.log(`RESULT  ${status}${parts.length ? "  (" + parts.join(", ") + ")" : ""}`);
  process.exit(status === "fix" ? 1 : 0);
}

main();
