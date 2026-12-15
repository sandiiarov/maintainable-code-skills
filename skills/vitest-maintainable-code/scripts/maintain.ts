#!/usr/bin/env node
// maintain.ts — zero-install test-file loop for Vitest repositories.
// Tools come from the npx cache; the project needs no devDependencies and no node_modules.
// Usage:
//   npx -y @oxc-node/cli@1.0.4 maintain.ts                      # whole project
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --changed            # working tree vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --staged             # index vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --commit [ref]       # one commit vs its parent (default HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --base origin/main   # branch vs merge-base(ref, HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --pr <number>        # GitHub pull request, via gh
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --files a.test.ts    # explicit files
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --json               # machine-readable
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";

const OXLINT = "oxlint@1.98.0";
const RULE_TO_GUIDELINE: Record<string, string> = {
  "expect-expect": "v5",
  "no-conditional-expect": "v4",
  "no-conditional-in-test": "v4",
  "no-conditional-tests": "v4",
  "no-focused-tests": "v6",
  "no-disabled-tests": "v6",
  "no-commented-out-tests": "v6",
  "no-identical-title": "v9",
  "max-nested-describe": "v9",
  "no-duplicate-hooks": "v9",
  "no-large-snapshots": "v8",
  "no-interpolation-in-snapshots": "v8",
  "hoisted-apis-on-top": "v10",
  "consistent-vitest-vi": "v10",
  "no-import-node-test": "v10",
  "no-alias-methods": "v10",
  "no-mocks-import": "v7",
};
const guidelineFor = (rule: string): string | undefined =>
  RULE_TO_GUIDELINE[rule] ?? RULE_TO_GUIDELINE[Object.keys(RULE_TO_GUIDELINE).find((k) => k.endsWith("/" + rule))!];
const TSC = "typescript@7.0.2";

function parseArgs(argv: string[]): Args {
  const out: Args = { base: null, json: false, root: process.cwd(), skipTsc: false, maxCognitive: 8, maxCyclomatic: 8, changed: false, staged: false, commit: null, pr: null, files: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") out.base = argv[++i];
    else if (a === "--changed") out.changed = true;
    else if (a === "--staged") out.staged = true;
    else if (a === "--commit") out.commit = argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : "HEAD";
    else if (a === "--pr") out.pr = argv[++i];
    else if (a === "--files") {
      out.files = [];
      while (argv[i + 1] && !argv[i + 1].startsWith("-")) out.files.push(argv[++i]);
    }
    else if (a === "--json") out.json = true;
    else if (a === "--root") out.root = argv[++i];
    else if (a === "--skip-tsc") out.skipTsc = true;
    else if (a === "--gate-tsc") out.gateTsc = true;
    else if (a === "--type-aware") out.typeAware = true;
    else if (a === "--max-cognitive") out.maxCognitive = Number(argv[++i]);
    else if (a === "--max-cyclomatic") out.maxCyclomatic = Number(argv[++i]);
    else if (a === "--help" || a === "-h") { console.log(readFileSync(new URL(import.meta.url), "utf8").split("import ")[0].replace(/^#!/, "")); process.exit(0); }
    else if (!a.startsWith("-")) out.root = a;
  }
  out.root = resolve(out.root);
  return out;
}

type BaseInfo = { ref: string; mergeBase?: string; missing?: boolean };
type Args = {
  base: string | null;
  json: boolean;
  root: string;
  skipTsc: boolean;
  maxCognitive: number;
  maxCyclomatic: number;
  changed: boolean;
  staged: boolean;
  commit: string | null;
  pr: string | null;
  files: string[] | null;
  gateTsc?: boolean;
  typeAware?: boolean;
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
  base?: string | null;
};
type DiffData = { added: Map<string, Set<number>>; newFiles: Set<string> };
type Info = { root: string; hasPackageJson: boolean; hasNodeModules: boolean; isGit: boolean; base: BaseInfo | null };
type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string; error: Error | undefined; ms: number };
type RunOpts = { cwd?: string; timeout?: number };
type Step = { tool: string; skipped?: string; ran?: boolean; toolFailure?: boolean; note?: string | null; ms?: number };
type OxlintItem = { source: string; file: string; line: number; rule: string; guideline: string | null; message: string; help: string | null; introduced?: boolean };
type OxlintResult = Step & { scanned?: number; typeAware?: string; findings?: number; introduced?: number; preExisting?: number; byRule?: Record<string, number>; byGuideline?: Record<string, number>; items?: OxlintItem[]; log?: string };
type TscResult = Step & { ok?: boolean | null; degraded?: boolean; errors?: number; errorsTotal?: number; scoped?: boolean; unresolvedImports?: number; strictGaps?: number | null; sample?: string[] };
type PubFinding = { origin: string; guideline?: string; rule?: string; kind?: string; name?: string | null; file: string; line?: number | null; message?: string | null; help?: string | null; cognitive?: number; cyclomatic?: number };
type Check = { name: string; outcome: string; reason?: string; ms?: number | null; files?: number; findings?: number; fix?: number; existing?: number; typeAware?: string; rules?: Record<string, number>; issues?: number; issuesTotal?: number | null; unresolvedImports?: number; strictGaps?: number | null };
type State = {
  args: Args;
  root: string;
  scope: Scope | null;
  diff: DiffData;
  oxlintConfig: string | null;
  sources: string[];
};

const state = {} as State;

function run(bin: string, args: string[], opts: RunOpts = {}): RunResult {
  const started = Date.now();
  const res = spawnSync(bin, args, { cwd: opts.cwd || state.root, encoding: "utf8", timeout: opts.timeout || 180000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CI: "1" } });
  const ms = Date.now() - started;
  return { ok: res.status === 0, status: res.status, stdout: res.stdout || "", stderr: res.stderr || "", error: res.error, ms };
}

// npx runs from a neutral directory: a repo's .npmrc (min-release-age, registry, before=) must not
// decide whether our pinned tools can be fetched. Every path handed to npx is absolute.
function npx(spec: string, args: string[], opts: RunOpts = {}): RunResult {
  const extra = process.env.MAINTAIN_OFFLINE === "1" ? ["--offline"] : ["--yes"];
  return run("npx", [...extra, spec, ...args], { cwd: tmpdir(), ...opts });
}

function npxMany(specs: string[], args: string[], opts: RunOpts = {}): RunResult {
  const extra = process.env.MAINTAIN_OFFLINE === "1" ? ["--offline"] : ["--yes"];
  const pkgs = specs.flatMap((s) => ["-p", s]);
  return run("npx", [...extra, ...pkgs, ...args], { cwd: tmpdir(), ...opts });
}

function projectInfo(root: string): Info {
  const pkg = join(root, "package.json");
  const info: Info = { root, hasPackageJson: existsSync(pkg), hasNodeModules: existsSync(join(root, "node_modules")), isGit: false, base: null };
  const g = run("git", ["rev-parse", "--show-toplevel"]);
  info.isGit = g.ok;
  if (g.ok) {
    if (state.args.base) {
      const mb = run("git", ["merge-base", state.args.base, "HEAD"]);
      info.base = mb.ok ? { ref: state.args.base, mergeBase: mb.stdout.trim() } : { ref: state.args.base, missing: true };
    } else {
      const upstream = run("git", ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
      if (upstream.ok) {
        const mb = run("git", ["merge-base", upstream.stdout.trim(), "HEAD"]);
        info.base = mb.ok ? { ref: upstream.stdout.trim(), mergeBase: mb.stdout.trim() } : null;
      }
    }
  }
  return info;
}

function collectSources(root: string, cap = 20000): string[] {
  const exts = TEST_RE;
  const skip = /(^|\/)(node_modules|dist|build|out|coverage|vendor)(\/|$)|(^|\/)\.[^/]+(\/|$)/;
  const git = run("git", ["rev-parse", "--is-inside-work-tree"]);
  let files: string[] = [];
  if (git.ok) {
    const ls = run("git", ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.mts", "*.cts"]);
    if (ls.ok) files = ls.stdout.split("\0").filter(Boolean);
  }
  if (!files.length) {
    
    const walk = (dir: string, rel: string): void => {
      if (files.length >= cap) return;
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const relPath = rel ? rel + "/" + ent.name : ent.name;
        if (skip.test(relPath)) continue;
        if (ent.isDirectory()) walk(join(dir, ent.name), relPath);
        else if (exts.test(ent.name) && !ent.name.endsWith(".d.ts") && files.length < cap) files.push(relPath);
      }
    };
    walk(root, "");
  }
  return files.filter((f) => isTest(f) && !f.endsWith(".d.ts") && !skip.test(f)).slice(0, cap);
}

const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|coverage|vendor)(\/|$)|(^|\/)\.[^/]+(\/|$)/;
const TEST_RE = /\.(test|spec)\.(ts|tsx|js|jsx|mts|cts)$/i;
const isTest = (f: string): boolean => TEST_RE.test(f) || /(^|\/)__tests__\//.test(f);
const SCOPE_TS = TEST_RE;

const tsPaths = (list: string[]): string[] => list.map((f) => f.replace(/^\.\//, "").trim()).filter((f) => f && isTest(f) && !f.endsWith(".d.ts") && !SKIP_DIR.test(f));

function gitScopeFiles(args: string[]): string[] | null {
  const r = run("git", args);
  if (!r.ok) return null;
  return [...new Set(tsPaths(r.stdout.split("\n")))];
}

// A scope is { kind, label, files, patch?, base?, note? } or null for the whole repository.
function resolveScope(info: Info): Scope | null {
  const a = state.args;
  const mk = (kind: ScopeKind, label: string, files: string[], extra: Partial<Scope> = {}): Scope => ({ kind, label, files, ...extra });
  const count = (n: number): string => `${n} file${n === 1 ? "" : "s"}`;

  if (a.files) {
    const ts = tsPaths(a.files);
    const present = ts.filter((f) => existsSync(join(state.root, f)));
    const missing = ts.filter((f) => !present.includes(f));
    return mk("files", `explicit files (${count(present.length)})`, present, {
      note: missing.length ? `ignored ${missing.length} path(s) not found: ${missing.slice(0, 3).join(", ")}` : null,
    });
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
    return mk("changed", `working tree vs HEAD (${count(files.length)})`, files, {
      patch, untracked,
      note: untracked.length ? `${untracked.length} untracked file(s) are linted but absent from fallow's diff` : null,
    });
  }
  if (a.staged) {
    const files = gitScopeFiles(["diff", "--cached", "--name-only"]) || [];
    return mk("staged", `staged vs HEAD (${count(files.length)})`, files, { patch: run("git", ["diff", "--cached"]).stdout });
  }
  if (a.commit) {
    const check = run("git", ["rev-parse", "--verify", "--quiet", a.commit + "^{commit}"]);
    if (!check.ok) return { kind: "error", label: `commit '${a.commit}' not found`, files: [], error: true };
    const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const hasParent = run("git", ["rev-parse", "--verify", "--quiet", a.commit + "^"]).ok;
    const from = hasParent ? a.commit + "^" : EMPTY_TREE;
    const files = gitScopeFiles(["diff", "--name-only", from, a.commit]) || [];
    const patch = run("git", ["diff", from, a.commit]).stdout;
    const subject = run("git", ["log", "-1", "--pretty=%h %s", a.commit]).stdout.trim();
    return mk("commit", `commit ${subject}`, files, { patch, base: hasParent ? a.commit + "^" : null });
  }
  if (a.pr) {
    const gh = run("gh", ["pr", "diff", String(a.pr), "--name-only"]);
    if (!gh.ok) return { kind: "error", label: `gh pr diff ${a.pr} failed: ${(gh.stderr || "").trim().split("\n")[0].slice(0, 140)}`, files: [], error: true };
    const files = [...new Set(tsPaths(gh.stdout.split("\n")))];
    const patch = run("gh", ["pr", "diff", String(a.pr)]).stdout;
    return mk("pr", `pull request #${a.pr} (${count(files.length)})`, files, { patch });
  }
  if (a.base) {
    const check = run("git", ["rev-parse", "--verify", "--quiet", a.base + "^{commit}"]);
    if (!check.ok) return { kind: "error", label: `base ref '${a.base}' not found`, files: [], error: true };
    const mb = run("git", ["merge-base", a.base, "HEAD"]);
    const base = mb.ok ? mb.stdout.trim() : a.base;
    const files = gitScopeFiles(["diff", "--name-only", `${base}...HEAD`]) || [];
    const patch = run("git", ["diff", `${base}...HEAD`]).stdout;
    return mk("base", `branch vs ${a.base} (${count(files.length)})`, files, { base, patch });
  }
  return null;
}

function inScope(scope: Scope | null, file: string | null | undefined): boolean {
  if (!scope || !scope.files.length) return true;
  const f = (file || "").replace(/^\.\//, "");
  return scope.files.some((p) => f === p || f.endsWith("/" + p));
}

// Unified diff → { added: Map<file, Set<line>>, newFiles: Set<file> } for new-file line numbers.
function parseDiff(patch: string | null | undefined): DiffData {
  const added = new Map<string, Set<number>>();
  const newFiles = new Set<string>();
  let file: string | null = null;
  let newLine = 0;
  let inHunk = false;
  for (const line of (patch || "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/ b\/(.+)$/);
      file = m ? m[1]! : null;
      inHunk = false;
      continue;
    }
    if (line.startsWith("new file mode") && file) { newFiles.add(file); continue; }
    if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      file = p === "/dev/null" ? null : p.replace(/^b\//, "");
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@")) {
      const m = line.match(/\+(\d+)(?:,(\d+))?/);
      if (m) { newLine = Number(m[1]!); inHunk = true; }
      continue;
    }
    if (!inHunk || !file) continue;
    if (line.startsWith("+")) {
      if (!added.has(file)) added.set(file, new Set<number>());
      added.get(file)!.add(newLine);
      newLine++;
    } else if (line.startsWith("-")) {
      // deleted line: new-file numbering does not advance
    } else if (line.startsWith(" ")) {
      newLine++;
    } else if (line.startsWith("\\")) {
      // "\ No newline at end of file"
    } else {
      inHunk = false;
    }
  }
  return { added, newFiles };
}

function relPath(file: string | null | undefined): string {
  const f = (file || "").replace(/^\.\//, "");
  const root = state.root.replace(/\/$/, "") + "/";
  return f.startsWith(root) ? f.slice(root.length) : f;
}

// true when a finding belongs to the change being reviewed. Whole-repo runs count everything.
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

function stepOxlint(files: string[] | null): OxlintResult {
  const cfg = state.oxlintConfig;
  const targets = (files && files.length ? files : state.sources).map((f) => (isAbsolute(f) ? f : join(state.root, f)));
  if (!targets.length) return { tool: "oxlint", skipped: "no TypeScript sources found" };
  const chunkSize = 400;
  const chunks: string[][] = [];
  for (let i = 0; i < targets.length; i += chunkSize) chunks.push(targets.slice(i, i + chunkSize));

  let typeAwareFailed = false;
  let stdout = "";
  let stderr = "";
  let ms = 0;
  let badStatus = 0;
  let spawnError: Error | undefined = undefined;

  const runChunk = (part: string[], typeAware: boolean): RunResult => {
    const args = [...part];
    if (cfg) args.unshift("-c", cfg);
    if (typeAware) return npxMany([OXLINT, "oxlint-tsgolint"], ["oxlint", "--type-aware", ...args]);
    return npx(OXLINT, args);
  };

  for (const part of chunks) {
    let cr = runChunk(part, Boolean(state.args.typeAware) && !typeAwareFailed);
    if (state.args.typeAware && !typeAwareFailed) {
      const failedNow = (cr.status ?? 0) > 1 || /Failed to find type-aware linter|Failed to parse oxlint configuration|Cannot find module|Error \[/.test(cr.stdout + cr.stderr);
      if (failedNow) {
        typeAwareFailed = true;
        cr = runChunk(part, false);
      }
    }
    stdout += cr.stdout;
    stderr += cr.stderr;
    ms += cr.ms;
    if ((cr.status ?? 0) > 1) badStatus = cr.status ?? 1;
    if (cr.error) spawnError = cr.error;
  }
  const r = { stdout, stderr, ms, status: badStatus, error: spawnError };
  const lines = (r.stdout + r.stderr).split("\n").filter((l) => /^\S+\.tsx?:\d+/.test(l.trim()) || /^×|Found|warning|error/.test(l.trim()));
  const byRule: Record<string, number> = {};
  for (const l of r.stdout.split("\n")) {
    const m = l.match(/\(([a-z0-9-]+)\)/i);
    if (!m || m[1] === "tsconfig-error") continue;
    if (/requires the .strictNullChecks. compiler option/.test(l)) continue;
    const rule = m[1]!;
    byRule[rule] = (byRule[rule] || 0) + 1;
  }
  const tsconfigError = /tsconfig-error|requires the .strictNullChecks. compiler option/.test(r.stdout);
  const toolFailure = (r.status ?? 0) > 1 || Boolean(r.error);
  const byGuideline: Record<string, number> = {};
  for (const [rule, count] of Object.entries(byRule)) {
    const g = guidelineFor(rule);
    if (g) byGuideline[g] = (byGuideline[g] || 0) + count;
  }
  const items = r.stdout.split("\n").filter((l) => /^.+?\.(ts|tsx|mts|cts):\d+:\d+:/.test(l.trim())).map((l): OxlintItem | null => {
    const m = l.match(/^(.+?):(\d+):(\d+):\s+(?:warning|error|info)\s+([a-z]+)\(([a-z0-9-]+)\):\s*(.*)$/i);
    if (!m) return null;
    let text = m[6] || "";
    let help: string | null = null;
    const hi = text.indexOf(" help: ");
    if (hi >= 0) { help = text.slice(hi + 7).trim(); text = text.slice(0, hi).trim(); }
    const rule = m[5]!;
    return { source: "oxlint", file: m[1]!, line: Number(m[2]!), rule, guideline: guidelineFor(rule) || null, message: text, help };
  }).filter((it): it is OxlintItem => it !== null);
  for (const it of items) it.introduced = introducedByDiff(it.file, it.line);
  const total = items.length || Object.values(byRule).reduce((a, b) => a + b, 0);
  const introducedCount = items.filter((i) => i.introduced).length;
  const fallbackNew = items.length ? introducedCount : state.scope ? 0 : total;
  return {
    tool: "oxlint", ran: true, toolFailure, scanned: targets.length,
    typeAware: state.args.typeAware ? (typeAwareFailed ? "failed" : tsconfigError ? "unavailable (repo tsconfig lacks types)" : "on") : "off",
    ms: r.ms, findings: total, introduced: fallbackNew, preExisting: total - fallbackNew,
    byRule, byGuideline, items, log: r.stderr,
  };
}

function tscConfigs(root: string): string[] {
  const main = join(root, "tsconfig.json");
  if (!existsSync(main)) return [];
  try {
    const raw = readFileSync(main, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,\s*([}\]])/g, "$1");
    const j = JSON.parse(raw) as { references?: Array<{ path?: string }>; files?: unknown[] };
    const refs = (j.references || []).map((x) => (x && x.path) || "").filter(Boolean);
    const filesEmpty = Array.isArray(j.files) && j.files.length === 0;
    if (filesEmpty && refs.length) return refs.map((x) => (x.endsWith(".json") ? x : join(x, "tsconfig.json")));
  } catch {}
  return ["tsconfig.json"];
}

const UNRESOLVED_TS = /error TS(2307|7016|2304|2688|2792|1479)/;
const INCOMPATIBLE_TS = /error TS(5101|5102|5103)/;

function stepTsc(info: Info): TscResult {
  if (state.args.skipTsc) return { tool: "tsc", skipped: "--skip-tsc" };
  const configs = tscConfigs(state.root);
  if (!configs.length) return { tool: "tsc", skipped: "no tsconfig.json" };

  const runTsc = (extra: string[]): { out: string; ms: number } => {
    let out = "";
    let ms = 0;
    for (const cfg of configs) {
      const r = npx(TSC, ["-p", isAbsolute(cfg) ? cfg : join(state.root, cfg), "--noEmit", "--pretty", "false", ...extra], { timeout: 300000 });
      out += r.stdout + r.stderr;
      ms += r.ms;
    }
    return { out, ms };
  };

  // Pass 1: the repo's own config, read-only. This is what the repo's CI believes.
  const base = runTsc([]);
  const lines = base.out.split("\n").filter((l) => /error TS\d+/.test(l));
  const incompatible = lines.filter((l) => INCOMPATIBLE_TS.test(l));
  const unresolved = lines.filter((l) => UNRESOLVED_TS.test(l));
  const allReal = lines.filter((l) => !UNRESOLVED_TS.test(l) && !INCOMPATIBLE_TS.test(l));
  const scoped = Boolean(state.scope && state.scope.files.length);
  const real = scoped
    ? allReal.filter((l) => {
      const m = l.match(/^(.+?)\(\d+,\d+\): error TS/);
      return Boolean(m && inScope(state.scope, m[1]!));
    })
    : allReal;
  const degraded = !info.hasNodeModules || unresolved.length > 0;

  if (incompatible.length && !real.length) {
    const code = (incompatible[0]!.match(/TS\d+/) || ["TS51xx"])[0]!;
    return { tool: "tsc", ran: true, ms: base.ms, skipped: `tsconfig incompatible with the compiler (${code}: baseUrl removed)` };
  }

  // Pass 2: our strict overlay, advisory. Never gates: the repo already chose its strictness.
  let strictGaps: number | null = null;
  if (!degraded && !real.length) {
    const probe = runTsc(["--strict", "--noUncheckedIndexedAccess", "--exactOptionalPropertyTypes", "--noImplicitOverride", "--noFallthroughCasesInSwitch"]);
    strictGaps = probe.out.split("\n").filter((l) => /error TS\d+/.test(l) && !UNRESOLVED_TS.test(l) && !INCOMPATIBLE_TS.test(l)).length;
    base.ms += probe.ms;
  }

  return {
    tool: "tsc", ran: true, toolFailure: false, ok: degraded ? null : real.length === 0,
    ms: base.ms, degraded, errors: real.length, errorsTotal: allReal.length, scoped, unresolvedImports: unresolved.length, strictGaps,
    sample: real.slice(0, 5),
    note: degraded ? "node_modules missing: unresolved imports were ignored, type-check is partial" : null,
  };
}

function main() {
  state.args = parseArgs(process.argv.slice(2));
  state.root = state.args.root;
  const selfDir = new URL(".", import.meta.url).pathname;
  // Only the skill's own lint config — never the target repo's.
  const candidates = [process.env.MAINTAIN_LINTRC, resolve(selfDir, "../references/lint.json")].filter((p): p is string => Boolean(p));
  state.oxlintConfig = candidates.find((p) => existsSync(p)) || null;

  const info = projectInfo(state.root);
  const scope = resolveScope(info);
  state.scope = scope;
  state.diff = parseDiff(scope && scope.patch);
  if (scope && scope.error) {
    console.error(`scope error: ${scope.label}`);
    process.exit(2);
  }
  if (scope && scope.kind !== "none" && scope.files.length === 0) {
    const report = {
      skill: "vitest-maintainable-code", repo: state.root,
      scope: { kind: scope.kind, label: scope.label, files: [] },
      status: "clean", exitCode: 0, counts: { fix: 0, existing: 0 },
      fix: [], existing: [], checks: [], notes: ["no test files in scope"],
    };
    if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
    console.log("vitest-maintainable-code");
    console.log("");
    console.log(`repo    ${state.root}`);
    console.log(`scope   ${scope.label}`);
    console.log("");
    console.log("no test files in scope");
    console.log("");
    console.log("RESULT  clean");
    process.exit(0);
  }
  const files = scope && scope.files.length ? scope.files : null;
  state.sources = collectSources(state.root);
  const vLint: OxlintResult = stepOxlint(files);
  const vTsc: TscResult = stepTsc(info);
  const steps: Step[] = [vLint, vTsc];
  // ---- report -------------------------------------------------------------
  const pub = (it: OxlintItem): PubFinding => {
    const out: PubFinding = { origin: "lint", file: relPath(it.file || "") };
    if (it.guideline) out.guideline = it.guideline;
    if (it.rule) out.rule = it.rule;
    if (it.line) out.line = it.line;
    if (it.message) out.message = it.message;
    if (it.help) out.help = it.help;
    return out;
  };

  // The same function can be reported by oxlint (cyclomatic) and fallow (cognitive). Keep one.
  const dedupe = (list: PubFinding[]): PubFinding[] => {
    const seen = new Map<string, Set<string>>();
    const kept = list.filter((it) => {
      if (!it.guideline || !it.file || it.line == null) return true;
      const key = `${it.guideline}|${it.file}|${it.line}`;
      const sources = seen.get(key) || new Set<string>();
      if (sources.size && !sources.has(it.origin)) return false; // other step already reported this
      sources.add(it.origin);
      seen.set(key, sources);
      return true;
    });
    return kept.sort((a, b) => String(a.guideline ?? "zz").localeCompare(String(b.guideline ?? "zz")) || (a.file || "").localeCompare(b.file || "") || (a.line || 0) - (b.line || 0));
  };

  const fix = dedupe([
    ...(vLint.items || []).filter((i) => i.introduced),
  ].map(pub));

  const existing = dedupe([
    ...(vLint.items || []).filter((i) => !i.introduced),
  ].map(pub));


  const check = (name: string, s: Step, extra: Record<string, unknown> = {}): Check => {
    if (s.skipped) return { name, outcome: "skipped", reason: s.skipped };
    if (s.toolFailure || (s.note && !s.ms)) return { name, outcome: "failed", reason: s.note || "tool failed", ms: s.ms ?? null };
    return { name, outcome: "ok", ms: s.ms, ...extra };
  };
  const tscOutcome = vTsc.skipped ? null
    : vTsc.degraded || vTsc.ok === null ? "partial"
      : (vTsc.errors || 0) > 0 ? "issues"
        : "ok";
  const checks = [
    check("lint", vLint, {
      outcome: vLint.typeAware && vLint.typeAware !== "off" && vLint.typeAware !== "on" ? "partial" : "ok",
      files: vLint.scanned, findings: vLint.findings, fix: vLint.introduced || 0, existing: vLint.preExisting || 0,
      typeAware: vLint.typeAware, rules: vLint.byRule,
    }),
    vTsc.skipped ? { name: "typecheck", outcome: "skipped", reason: vTsc.skipped }
      : check("typecheck", vTsc, {
        outcome: tscOutcome, issues: vTsc.errors || 0, issuesTotal: vTsc.errorsTotal ?? null,
        unresolvedImports: vTsc.unresolvedImports || 0, strictGaps: vTsc.strictGaps ?? null,
      }),
  ];


  const toolFailed = checks.some((c) => c.outcome === "failed")
    || (state.args.gateTsc && (vTsc.errors || 0) > 0);
  const coveragePartial = checks.some((c) => c.outcome === "partial")
    || (vTsc.errors || 0) > 0 && !state.args.gateTsc;
  const status = toolFailed || fix.length ? "fix" : existing.length || coveragePartial ? "attention" : "clean";

  const scopeOut = scope
    ? { kind: scope.kind, label: scope.label, files: scope.files }
    : { kind: "repo", label: "whole repo", files: state.sources };
  const notes = [scope && scope.note].filter((n): n is string => Boolean(n));
  if (state.args.typeAware && vLint.typeAware && vLint.typeAware !== "on" && vLint.typeAware !== "off") notes.push(`type-aware rules ${vLint.typeAware}`);

  const report = {
    skill: "vitest-maintainable-code",
    repo: state.root,
    scope: scopeOut,
    hasNodeModules: info.hasNodeModules,
    status,
    exitCode: status === "fix" ? 1 : 0,
    counts: { fix: fix.length, existing: existing.length },
    fix, existing, checks, notes,
    config: { lint: state.oxlintConfig },
  };

  if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(status === "fix" ? 1 : 0); }

  // ---- text ---------------------------------------------------------------
  const secs = (ms: number | null | undefined): string => ((ms || 0) / 1000).toFixed(1) + "s";
  const itemLine = (it: PubFinding): string => {
    const tag = it.guideline ? it.guideline : it.origin;
    const rel = it.rule || it.kind || "issue";
    const loc = it.file ? `${it.file}${it.line ? ":" + it.line : ""}` : "";
    const lines = [`  ${tag.padEnd(7)} ${rel.padEnd(26)} ${loc}`.trimEnd()];
    const detail = [it.message, it.help].filter(Boolean).join(" — ");
    if (detail) lines.push(`          ${detail}`);
    return lines.join("\n");
  };
  const checkLine = (c: Check): string => {
    const name = c.name.padEnd(10);
    if (c.outcome === "skipped") return `  ${name} skipped       ${c.reason}`;
    if (c.outcome === "failed") return `  ${name} failed        ${c.reason}`;
    const ms = secs(c.ms).padStart(6);
    let info = "";
    if (c.name === "lint") info = `${c.findings} ${c.findings === 1 ? "finding" : "findings"} (${c.fix} fix, ${c.existing} existing) / ${c.files} file${c.files === 1 ? "" : "s"}`;
    else if (c.name === "typecheck") {
      info = c.outcome === "issues" ? `${c.issues} issue${c.issues === 1 ? "" : "s"}${c.issuesTotal != null && c.issuesTotal !== c.issues ? ` of ${c.issuesTotal} repo-wide` : ""}`
        : c.outcome === "partial" ? "type-check incomplete"
          : "clean";
      if (c.unresolvedImports) info += `, ${c.unresolvedImports} unresolved imports`;
      if (c.strictGaps) info += `, ${c.strictGaps} strict gaps`;
    } else info = c.outcome;
    return `  ${name} ${c.outcome.padEnd(8)} ${ms}  ${info}`;
  };

  console.log("vitest-maintainable-code");
  console.log("");
  console.log(`repo    ${state.root}`);
  console.log(`scope   ${scope ? scope.label : "whole repo"}`);
  console.log(`deps    node_modules ${info.hasNodeModules ? "present" : "absent"}`);
  for (const n of notes) console.log(`note    ${n}`);
  console.log("");
  const LIMIT = 12;
  const section = (title: string, list: PubFinding[]): void => {
    if (!list.length) return;
    console.log(`${title} (${list.length})`);
    for (const it of list.slice(0, LIMIT)) console.log(itemLine(it));
    if (list.length > LIMIT) console.log(`  … and ${list.length - LIMIT} more (use --json for the full list)`);
    console.log("");
  };
  section("FIX", fix);
  section("EXISTING", existing);
  console.log("CHECKS");
  for (const c of checks) console.log(checkLine(c));
  console.log("");
  const parts = [];
  if (fix.length) parts.push(`${fix.length} to fix`);
  if (existing.length) parts.push(`${existing.length} existing`);
  if (coveragePartial) parts.push("coverage partial");
  console.log(`RESULT  ${status}${parts.length ? "  (" + parts.join(", ") + ")" : ""}`);
  process.exit(status === "fix" ? 1 : 0);
}

main();
