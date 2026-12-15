#!/usr/bin/env node
// maintain.ts — zero-install React maintainability loop.
// Tools come from the npx cache; the project needs no devDependencies and no node_modules.
// Usage:
//   npx -y @oxc-node/cli@1.0.4 maintain.ts                      # whole project
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --changed            # working tree vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --staged             # index vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --commit [ref]       # one commit vs its parent (default HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --base origin/main   # branch vs merge-base(ref, HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --pr <number>        # GitHub pull request, via gh
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --files a.tsx b.tsx  # explicit files
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --json               # machine-readable
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --effect-rules       # opt-in: effect anti-pattern rules
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --react-doctor       # opt-in: deep React scan (telemetry off)
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { tmpdir } from "node:os";
import { existsSync, readFileSync, readdirSync, rmSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";

const OXLINT = "oxlint@1.98.0";
const RULE_TO_GUIDELINE: Record<string, string> = {
  "rules-of-hooks": "r6",
  "exhaustive-deps": "r6",
  "hooks": "r6",
  "exhaustive-effect-dependencies": "r6",
  "jsx-key": "r5",
  "no-array-index-key": "r5",
  "no-children-prop": "r4",
  "void-dom-elements-no-children": "r12",
  "jsx-no-constructed-context-values": "r9",
  "error-boundaries": "r10",
  "set-state-in-effect": "r1",
  "no-deriving-state-in-effects": "r1",
  "set-state-in-render": "r1",
  "immutability": "r8",
  "purity": "r8",
  "preserve-manual-memoization": "r8",
  "use-memo": "r8",
  "void-use-memo": "r8",
  "incompatible-library": "r8",
  "static-components": "r7",
  "no-unstable-nested-components": "r7",
  "refs": "r11",
  // react-you-might-not-need-an-effect (opt-in --effect-rules)
  "no-derived-state": "r1",
  "no-chain-state-updates": "r1",
  "no-adjust-state-on-prop-change": "r1",
  "no-reset-all-state-on-prop-change": "r1",
  "no-event-handler": "r2",
  "no-pass-live-state-to-parent": "r2",
  "no-pass-data-to-parent": "r2",
  "no-external-store-subscription": "r2",
  "no-initialize-state": "r2",
  // jsx-a11y subset
  "alt-text": "r12",
  "anchor-has-content": "r12",
  "anchor-is-valid": "r12",
  "aria-props": "r12",
  "aria-role": "r12",
  "no-autofocus": "r12",
  "label-has-associated-control": "r12",
  "click-events-have-key-events": "r12",
  "no-aria-hidden-on-focusable": "r12",
};
const guidelineFor = (rule: string): string | undefined =>
  RULE_TO_GUIDELINE[rule] ?? RULE_TO_GUIDELINE[Object.keys(RULE_TO_GUIDELINE).find((k) => k.endsWith("/" + rule))!];
const FALLOW = "fallow@3.58.0";
const TSC = "typescript@7.0.2";

function parseArgs(argv: string[]): Args {
  const out: Args = { base: null, json: false, root: process.cwd(), skipTsc: false, maxCognitive: 8, maxCyclomatic: 8, changed: false, staged: false, commit: null, pr: null, files: null, effectRules: false, reactDoctor: false };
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
    else if (a === "--effect-rules") out.effectRules = true;
    else if (a === "--react-doctor") out.reactDoctor = true;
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
  effectRules: boolean;
  reactDoctor: boolean;
};
type ScopeKind = "files" | "changed" | "staged" | "commit" | "pr" | "base" | "none" | "error" | "repo";
type Scope = { kind: ScopeKind; label: string; files: string[]; patch?: string; untracked?: string[]; note?: string | null; error?: boolean; base?: string | null };
type DiffData = { added: Map<string, Set<number>>; newFiles: Set<string> };
type Info = { root: string; hasPackageJson: boolean; hasNodeModules: boolean; isGit: boolean; base: BaseInfo | null };
type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string; error: Error | undefined; ms: number };
type RunOpts = { cwd?: string; timeout?: number };
type Step = { tool: string; skipped?: string; ran?: boolean; toolFailure?: boolean; note?: string | null; ms?: number };
type OxlintItem = { source: string; file: string; line: number; rule: string; guideline: string | null; message: string; help: string | null; introduced?: boolean };
type OxlintResult = Step & { scanned?: number; typeAware?: string; findings?: number; introduced?: number; preExisting?: number; byRule?: Record<string, number>; byGuideline?: Record<string, number>; items?: OxlintItem[]; log?: string };
type FallowRaw = { name?: string; path?: string; line?: number; export_name?: string | null; introduced?: boolean; cognitive?: number; cyclomatic?: number; line_count?: number };
type CloneGroup = { instances?: Array<{ file?: string; start_line?: number }>; introduced?: boolean; suggested_name?: string | null; token_count?: number };
type FallowData = { findings?: FallowRaw[]; dead_code?: { unused_exports?: FallowRaw[]; unused_files?: FallowRaw[]; unused_types?: FallowRaw[] }; complexity?: { findings?: FallowRaw[] }; duplication?: { clone_groups?: CloneGroup[] }; verdict?: string | null; error?: unknown; message?: string };
type HealthFinding = { fn: string | undefined; file: string | undefined; line: number | undefined; cognitive: number | undefined; cyclomatic: number | undefined; lines: number | undefined };
type HealthResult = Step & { scoped?: boolean; totalFindings?: number; maxCognitive?: number | null; maxCyclomatic?: number | null; findings?: HealthFinding[]; warnedNoNodeModules?: boolean; log?: string };
type AuditItem = { source: string; kind: string; name?: string | null; file?: string | null; line?: number | null; guideline?: string; cognitive?: number; cyclomatic?: number; tokens?: number; message?: string };
type AuditResult = Step & { base?: string | null; scope?: string; verdict?: string | null; clientFiltered?: boolean; deadCode?: number; complexity?: number; duplication?: number; introduced?: number; newDeadCode?: number; newComplexity?: number; newDup?: number; newItems?: AuditItem[]; existingItems?: AuditItem[]; findings?: Array<{ name?: string; path?: string; line?: number; cognitive?: number; cyclomatic?: number }>; log?: string };
type TscResult = Step & { ok?: boolean | null; degraded?: boolean; errors?: number; errorsTotal?: number; scoped?: boolean; unresolvedImports?: number; strictGaps?: number | null; sample?: string[] };
type DoctorRaw = { filePath?: string; line?: number | null; rule?: string; category?: string; message?: string; help?: string };
type DeepItem = { source: string; file: string; line: number | null; rule: string; guideline: string | null; message: string; help: string | null; introduced: boolean };
type DeepResult = Step & { items?: DeepItem[]; introduced?: number; preExisting?: number; byRule?: Record<string, number>; log?: string };
type PubFinding = { origin: string; guideline?: string; rule?: string; kind?: string; name?: string; file: string; line?: number | null; message?: string | null; help?: string | null; cognitive?: number; cyclomatic?: number };
type Hotspot = { function: string | undefined; file: string; line: number | undefined; cognitive: number | undefined; cyclomatic: number | undefined; lines: number | undefined };
type LintConfig = { jsPlugins?: string[]; rules?: Record<string, string>; [key: string]: unknown };
type Check = { name: string; outcome: string; reason?: string; ms?: number | null; files?: number; findings?: number; fix?: number; existing?: number; typeAware?: string; rules?: Record<string, number>; hotspots?: number; worstCognitive?: number | null; worstCyclomatic?: number | null; inScope?: boolean; new?: number; deadCode?: number | null; complexity?: number | null; duplicates?: number | null; issues?: number; issuesTotal?: number | null; unresolvedImports?: number; strictGaps?: number | null };
type State = { args: Args; root: string; scope: Scope | null; diff: DiffData; oxlintConfig: string | null; effectConfig?: string | null; effectSkip?: string | null; fallowConfig: string | null; sources: string[]; doctorItems?: DeepItem[] };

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
  const exts = /\.(ts|tsx|mts|cts)$/;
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
  return files.filter((f) => exts.test(f) && !f.endsWith(".d.ts") && !skip.test(f)).slice(0, cap);
}

const SCOPE_TS = /\.(ts|tsx|mts|cts)$/;
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|coverage|vendor)(\/|$)|(^|\/)\.[^/]+(\/|$)/;

const tsPaths = (list: string[]): string[] => list.map((f) => f.replace(/^\.\//, "").trim()).filter((f) => f && SCOPE_TS.test(f) && !f.endsWith(".d.ts") && !SKIP_DIR.test(f));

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
function introducedByDiff(file: string, line: number | undefined): boolean {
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
  const cfg = state.effectConfig || state.oxlintConfig;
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
    const m = l.match(/^(.+?):(\d+):(\d+):\s+(?:warning|error|info)\s+([a-z0-9-]+)\(([a-z0-9-]+)\):\s*(.*)$/i);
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

function stepFallow(): HealthResult {
  const args = ["health", "--format", "json", "--max-cognitive", String(state.args.maxCognitive), "--max-cyclomatic", String(state.args.maxCyclomatic)];
  if (state.fallowConfig) args.push("--config", state.fallowConfig);
  args.push("--root", state.root);
  const r = npx(FALLOW, args);
  let data: FallowData | null = null;
  try { data = JSON.parse(r.stdout) as FallowData; } catch {}
  let findings: HealthFinding[] = (data?.findings || []).map((f) => ({ fn: f.name, file: f.path, line: f.line, cognitive: f.cognitive, cyclomatic: f.cyclomatic, lines: f.line_count }));
  const total = findings.length;
  if (state.scope && state.scope.files.length) findings = findings.filter((f) => inScope(state.scope, f.file));
  return {
    tool: "fallow:health", ran: r.status === 0 || r.status === 1, toolFailure: (r.status ?? 0) > 1 || Boolean(r.error), ms: r.ms,
    scoped: Boolean(state.scope && state.scope.files.length), totalFindings: total,
    maxCognitive: findings.length ? Math.max(...findings.map((f) => f.cognitive ?? 0)) : null,
    maxCyclomatic: findings.length ? Math.max(...findings.map((f) => f.cyclomatic ?? 0)) : null,
    findings: findings.sort((a, b) => (b.cognitive ?? 0) - (a.cognitive ?? 0)).slice(0, 8),
    warnedNoNodeModules: /node_modules.*does not exist/.test(r.stderr + r.stdout),
    log: r.stderr,
  };
}

function stepFallowAudit(info: Info): AuditResult {
  if (!info.isGit && !state.args.pr) return { tool: "fallow:audit", skipped: "not a git repository" };
  const scope = state.scope;
  const auditArgs: string[] = ["audit", "--format", "json"];
  let base: string | null = null;
  let patchFile: string | null = null;
  let cleaned: string | null = null;

  if (scope && scope.kind === "base") {
    base = scope.base ?? null;
    if (base !== null) auditArgs.push("--base", base);
  } else if (scope && scope.kind === "staged") {
    auditArgs.push("--staged");
  } else if (scope && (scope.kind === "changed" || scope.kind === "commit" || scope.kind === "pr")) {
    if (!scope.patch || !scope.patch.trim()) return { tool: "fallow:audit", skipped: "no diff to audit (untracked-only change)" };
    const dir = mkdtempSync(join(tmpdir(), "maintain-"));
    patchFile = join(dir, "scope.patch");
    writeFileSync(patchFile, scope.patch);
    cleaned = dir;
    auditArgs.push("--diff-file", patchFile);
  } else if (scope && (scope.kind === "files" || scope.kind === "none")) {
    return { tool: "fallow:audit", skipped: "explicit file list has no diff; pass --changed, --commit, --base or --pr for audit" };
  } else {
    const ref = state.args.base;
    if (ref) {
      const check = run("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]);
      if (!check.ok) return { tool: "fallow:audit", toolFailure: true, base: ref, note: `base ref '${ref}' does not exist in this repository` };
    }
    base = ref || (info.base && info.base.mergeBase) || null;
    if (!base) return { tool: "fallow:audit", skipped: "no base ref (pass --base, or set an upstream branch)" };
    auditArgs.push("--base", base);
  }

  if (state.fallowConfig) auditArgs.push("--config", state.fallowConfig);
  auditArgs.push("--root", state.root);
  const r = npx(FALLOW, auditArgs);
  if (cleaned) { try { rmSync(cleaned, { recursive: true, force: true }); } catch {} }
  let data: FallowData | null = null;
  try { data = JSON.parse(r.stdout) as FallowData; } catch {}
  if (!data || data.error) {
    return { tool: "fallow:audit", toolFailure: true, base, note: data?.message || "audit produced no JSON", log: r.stderr };
  }
  // fallow's --diff-file only narrows when the patch matches the working tree; for commit / PR / other
  // refs it reports project-wide numbers. Scope the counts to the same file list the other steps use.
  const clientFilter = Boolean(scope && scope.files.length && scope.kind !== "base");
  const scoped = <T,>(arr: T[] | undefined, pathOf: (x: T) => string | undefined): T[] => (arr || []).filter((x) => !clientFilter || inScope(scope, pathOf(x)));
  const isNew = <T extends { introduced?: boolean; line?: number | null }>(x: T, pathOf: (x: T) => string | undefined): boolean => x.introduced === true || (x.introduced === undefined && introducedByDiff(pathOf(x) ?? "", x.line ?? undefined));

  const dc = data.dead_code || {};
  const unusedExports = scoped(dc.unused_exports, (x) => x.path);
  const unusedFiles = scoped(dc.unused_files, (x) => x.path);
  const unusedTypes = scoped(dc.unused_types, (x) => x.path);
  const cxList = scoped((data.complexity && data.complexity.findings) || [], (f) => f.path);
  const groups = scoped((data.duplication && data.duplication.clone_groups) || [], (g) => ((g.instances || [])[0] || {}).file);

  const deadCode = unusedExports.length + unusedFiles.length + unusedTypes.length;
  const complexity = cxList.length;
  const duplication = groups.length;
  const newDeadCode = [...unusedExports, ...unusedFiles, ...unusedTypes].filter((x) => isNew(x, (y) => y.path)).length;
  const newComplexity = cxList.filter((f) => isNew(f, (y) => y.path)).length;
  const newDup = groups.filter((g) => g.introduced === true).length;

  const allDc = [...unusedExports, ...unusedTypes, ...unusedFiles];
  const dcItem = (x: FallowRaw): AuditItem => x.export_name
    ? { source: "fallow", kind: "unused-export", name: x.export_name, file: x.path, line: x.line ?? null, message: `export ${x.export_name} is never imported` }
    : { source: "fallow", kind: "unused-file", file: x.path, line: null, message: "file is not reachable from any entry point" };
  const cxItem = (f: FallowRaw): AuditItem => ({
    source: "fallow", kind: "complexity", name: f.name, file: f.path, line: f.line, guideline: "r7",
    cognitive: f.cognitive, cyclomatic: f.cyclomatic,
    message: `${f.name}: cognitive ${f.cognitive}, cyclomatic ${f.cyclomatic}`,
  });
  const dupItem = (g: CloneGroup): AuditItem => {
    const inst: { file?: string; start_line?: number } = (g.instances || [])[0] || {};
    return { source: "fallow", kind: "duplicate", name: g.suggested_name || null, file: inst.file || null, line: inst.start_line ?? null, tokens: g.token_count, message: `clone group of ${(g.instances || []).length} instances, ${g.token_count} tokens` };
  };
  const newItems: AuditItem[] = [
    ...allDc.filter((x) => isNew(x, (y) => y.path)).map(dcItem),
    ...cxList.filter((f) => isNew(f, (y) => y.path)).map(cxItem),
    ...groups.filter((g) => g.introduced === true).map(dupItem),
  ];
  const existingItems: AuditItem[] = [
    ...allDc.filter((x) => !isNew(x, (y) => y.path)).map(dcItem),
    ...cxList.filter((f) => !isNew(f, (y) => y.path)).map(cxItem),
    ...groups.filter((g) => g.introduced !== true).map(dupItem),
  ];

  return {
    tool: "fallow:audit", ran: r.status === 0 || r.status === 1, toolFailure: (r.status ?? 0) > 1 || Boolean(r.error),
    ms: r.ms, base, scope: scope ? scope.kind : "auto", verdict: data.verdict ?? null,
    clientFiltered: clientFilter,
    deadCode, complexity, duplication,
    introduced: newDeadCode + newComplexity + newDup,
    newDeadCode, newComplexity, newDup,
    newItems, existingItems,
    findings: cxList.slice(0, 8).map((f) => ({ name: f.name, path: f.path, line: f.line, cognitive: f.cognitive, cyclomatic: f.cyclomatic })),
    log: r.stderr,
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


const DOCTOR_TAGS: Record<string, string> = {
  "no-giant-component": "r7", "no-high-complexity-react-function": "r7", "only-export-components": "r7",
  "no-side-effect-in-state-updater-function": "r1", "rerender-state-only-in-handlers": "r3",
  "no-fetch-in-effect": "r2", "no-fetch-response-used-without-status-check": "r2",
  "no-create-object-url-without-revoke": "r2", "no-missing-key": "r5", "no-array-index-key": "r5",
};
function stepReactDoctor(info: Info): DeepResult {
  const args = [state.root, "--json", "--no-score", "--no-supply-chain"];
  if (state.scope && state.scope.kind === "base" && state.scope.base) args.push("--scope", "changed", "--base", state.scope.base);
  const r = npx("react-doctor@latest", args, { timeout: 300000 });
  if ((r.status ?? 0) > 2 || r.error) return { tool: "deep", toolFailure: true, note: "react-doctor failed to run", log: (r.stderr || "").slice(0, 400) };
  let data: { diagnostics?: DoctorRaw[]; projects?: Array<{ diagnostics?: DoctorRaw[] }> } | null = null;
  try { data = JSON.parse(r.stdout); } catch { return { tool: "deep", toolFailure: true, note: "react-doctor produced no JSON", log: (r.stderr || "").slice(0, 400) }; }
  const raw: DoctorRaw[] = data!.diagnostics || ((data!.projects || [])[0] || {}).diagnostics || [];
  const items: DeepItem[] = raw.map((d): DeepItem => {
    const file = relPath(d.filePath || "");
    const line = d.line || null;
    const introduced = state.scope && state.scope.kind === "base" ? true : introducedByDiff(file, line || 0);
    let guideline: string | null = d.rule ? DOCTOR_TAGS[d.rule] ?? null : null;
    if (!guideline && d.category === "Accessibility") guideline = "r12";
    if (!guideline && d.category === "Security") guideline = "r13";
    return { source: "fallow", file, line, rule: "deep/" + (d.rule || ""), guideline, message: d.message || "", help: d.help || null, introduced };
  });
  return {
    tool: "deep", ran: true, toolFailure: false, ms: r.ms, items,
    introduced: items.filter((i) => i.introduced).length, preExisting: items.filter((i) => !i.introduced).length,
    byRule: items.reduce((m: Record<string, number>, i) => (m[i.rule] = (m[i.rule] || 0) + 1, m), {}),
  };
}

function main() {
  state.args = parseArgs(process.argv.slice(2));
  state.root = state.args.root;
  const selfDir = new URL(".", import.meta.url).pathname;
  // Only the skill's own configs — never the target repo's.
  const candidates = [process.env.MAINTAIN_LINTRC, resolve(selfDir, "../references/lint.json")].filter((p): p is string => Boolean(p));
  state.oxlintConfig = candidates.find((p) => existsSync(p)) || null;
  if (state.args.effectRules && state.oxlintConfig) {
    const pluginCandidates = [
      join(state.root, "node_modules", "eslint-plugin-react-you-might-not-need-an-effect", "dist", "index.mjs"),
      join(homedir(), ".cache", "maintainable-code", "plugins", "node_modules", "eslint-plugin-react-you-might-not-need-an-effect", "dist", "index.mjs"),
    ];
    const pluginPath = pluginCandidates.find((p) => existsSync(p));
    if (pluginPath) {
      try {
        const merged = JSON.parse(readFileSync(state.oxlintConfig, "utf8")) as LintConfig;
        merged.jsPlugins = [pluginPath];
        merged.rules = { ...(merged.rules || {}),
          "react-you-might-not-need-an-effect/no-derived-state": "error",
          "react-you-might-not-need-an-effect/no-chain-state-updates": "error",
          "react-you-might-not-need-an-effect/no-event-handler": "error",
          "react-you-might-not-need-an-effect/no-adjust-state-on-prop-change": "error",
          "react-you-might-not-need-an-effect/no-reset-all-state-on-prop-change": "error",
          "react-you-might-not-need-an-effect/no-pass-live-state-to-parent": "error",
          "react-you-might-not-need-an-effect/no-pass-data-to-parent": "error",
          "react-you-might-not-need-an-effect/no-external-store-subscription": "error",
          "react-you-might-not-need-an-effect/no-initialize-state": "error",
        };
        const tmp = join(mkdtempSync(join(tmpdir(), "react-skill-")), "lint.json");
        writeFileSync(tmp, JSON.stringify(merged));
        state.effectConfig = tmp;
      } catch {}
    } else {
      state.effectSkip = "react-you-might-not-need-an-effect not installed (repo node_modules or ~/.cache/maintainable-code/plugins)";
    }
  }
  const analysisCandidates = [process.env.MAINTAIN_METRICSRC, resolve(selfDir, "../references/metrics.json")].filter((p): p is string => Boolean(p));
  state.fallowConfig = analysisCandidates.find((p) => existsSync(p)) || null;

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
      skill: "react-maintainable-code", repo: state.root,
      scope: { kind: scope.kind, label: scope.label, files: [] },
      status: "clean", exitCode: 0, counts: { fix: 0, existing: 0, hotspots: 0 },
      fix: [], existing: [], hotspots: [], checks: [], notes: ["no changed files in scope"],
    };
    if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
    console.log("react-maintainable-code");
    console.log("");
    console.log(`repo    ${state.root}`);
    console.log(`scope   ${scope.label}`);
    console.log("");
    console.log("no changed files in scope");
    console.log("");
    console.log("RESULT  clean");
    process.exit(0);
  }
  const files = scope && scope.files.length ? scope.files : null;
  state.sources = collectSources(state.root);
  const fallowDir = join(state.root, ".fallow");
  const hadFallowDir = existsSync(fallowDir);
  const vLint: OxlintResult = stepOxlint(files);
  const vHealth: HealthResult = stepFallow();
  const vAudit: AuditResult = stepFallowAudit(info);
  const vTsc: TscResult = stepTsc(info);
  const vDeep: DeepResult = state.args.reactDoctor ? stepReactDoctor(info) : { tool: "deep" };
  const steps: Step[] = [vLint, vHealth, vAudit, vTsc, ...(state.args.reactDoctor ? [vDeep] : [])];
  if (!hadFallowDir) { try { rmSync(fallowDir, { recursive: true, force: true }); } catch {} }
  // ---- report -------------------------------------------------------------
  state.doctorItems = vDeep.items || [];
  const wholeRepo = !scope;

  const pub = (it: OxlintItem | AuditItem | DeepItem): PubFinding => {
    const item = it as Partial<OxlintItem> & Partial<AuditItem> & Partial<DeepItem>;
    const out: PubFinding = { origin: item.source === "fallow" ? "audit" : "lint", file: relPath(item.file || "") };
    if (item.guideline) out.guideline = item.guideline;
    if (item.rule) out.rule = item.rule;
    if (item.kind) out.kind = item.kind;
    if (item.name) out.name = item.name;
    if (item.line) out.line = item.line;
    if (item.message) out.message = item.message;
    if (item.help) out.help = item.help;
    if (item.cognitive != null) out.cognitive = item.cognitive;
    if (item.cyclomatic != null) out.cyclomatic = item.cyclomatic;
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

  const doctorFix = (state.doctorItems || []).filter((i) => i.introduced);
  const doctorExisting = (state.doctorItems || []).filter((i) => !i.introduced);
  const fix = dedupe([
    ...(vLint.items || []).filter((i) => i.introduced),
    ...(vAudit.newItems || []),
    ...doctorFix,
  ].map(pub));

  const existing = dedupe([
    ...(vLint.items || []).filter((i) => !i.introduced),
    ...(vAudit.existingItems || []),
    ...doctorExisting,
  ].map(pub));

  const hotspots: Hotspot[] = (vHealth.findings || []).map((f) => ({
    function: f.fn, file: relPath(f.file), line: f.line, cognitive: f.cognitive, cyclomatic: f.cyclomatic, lines: f.lines,
  }));

  const check = (name: string, s: Step, extra: Record<string, unknown> = {}): Check => {
    if (s.skipped) return { name, outcome: "skipped", reason: s.skipped };
    if (s.toolFailure || (s.note && !s.ms)) return { name, outcome: "failed", reason: s.note || "tool failed", ms: s.ms ?? null };
    return { name, outcome: "ok", ms: s.ms, ...extra };
  };
  const tscOutcome = vTsc.skipped ? null
    : vTsc.degraded || vTsc.ok === null ? "partial"
      : (vTsc.errors || 0) > 0 ? "issues"
        : "ok";
  const checks: Check[] = [
    check("lint", vLint, {
      outcome: vLint.typeAware && vLint.typeAware !== "off" && vLint.typeAware !== "on" ? "partial" : "ok",
      files: vLint.scanned, findings: vLint.findings, fix: vLint.introduced || 0, existing: vLint.preExisting || 0,
      typeAware: vLint.typeAware, rules: vLint.byRule,
    }),
    check("metrics", vHealth, {
      outcome: vHealth.warnedNoNodeModules ? "partial" : "ok",
      hotspots: (vHealth.findings || []).length,
      worstCognitive: vHealth.maxCognitive ?? null, worstCyclomatic: vHealth.maxCyclomatic ?? null,
      inScope: Boolean(vHealth.scoped),
    }),
    check("audit", vAudit, {
      outcome: "ok", new: vAudit.introduced || 0, deadCode: vAudit.deadCode ?? null,
      complexity: vAudit.complexity ?? null, duplicates: vAudit.duplication ?? null,
    }),
    vTsc.skipped ? { name: "typecheck", outcome: "skipped", reason: vTsc.skipped }
      : check("typecheck", vTsc, {
        outcome: tscOutcome, issues: vTsc.errors || 0, issuesTotal: vTsc.errorsTotal ?? null,
        unresolvedImports: vTsc.unresolvedImports || 0, strictGaps: vTsc.strictGaps ?? null,
      }),
    ...(state.args.reactDoctor ? [check("deep", vDeep, { outcome: "ok", findings: (vDeep.items || []).length, fix: vDeep.introduced || 0, existing: vDeep.preExisting || 0 })] : []),
  ];

  const toolFailed = checks.some((c) => c.outcome === "failed")
    || (state.args.gateTsc && (vTsc.errors || 0) > 0);
  const coveragePartial = checks.some((c) => c.outcome === "partial")
    || (vTsc.errors || 0) > 0 && !state.args.gateTsc;
  const hotFix = wholeRepo && hotspots.length > 0;
  const status = toolFailed || fix.length || hotFix ? "fix" : existing.length || coveragePartial ? "attention" : "clean";

  const scopeOut = scope
    ? { kind: scope.kind, label: scope.label, files: scope.files }
    : { kind: "repo", label: "whole repo", files: state.sources };
  const notes = [scope && scope.note, state.effectSkip].filter((n): n is string => Boolean(n));
  if (state.args.typeAware && vLint.typeAware && vLint.typeAware !== "on" && vLint.typeAware !== "off") notes.push(`type-aware rules ${vLint.typeAware}`);

  const report = {
    skill: "react-maintainable-code",
    repo: state.root,
    scope: scopeOut,
    hasNodeModules: info.hasNodeModules,
    status,
    exitCode: status === "fix" ? 1 : 0,
    counts: { fix: fix.length, existing: existing.length, hotspots: hotspots.length },
    fix, existing, hotspots, checks, notes,
    config: { lint: state.oxlintConfig, metrics: state.fallowConfig },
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
    else if (c.name === "metrics") info = c.hotspots ? `${c.hotspots} hotspot${c.hotspots === 1 ? "" : "s"}${c.inScope ? " in scope" : ""}, worst cognitive ${c.worstCognitive ?? "-"}` : "no hotspots";
    else if (c.name === "audit") info = `${c.new} new, ${c.deadCode} dead-code, ${c.complexity} complexity, ${c.duplicates} duplicate groups`;
    else if (c.name === "deep") info = `${c.findings} findings (${c.fix} fix, ${c.existing} existing)`;
    else if (c.name === "typecheck") {
      info = c.outcome === "issues" ? `${c.issues} issue${c.issues === 1 ? "" : "s"}${c.issuesTotal != null && c.issuesTotal !== c.issues ? ` of ${c.issuesTotal} repo-wide` : ""}`
        : c.outcome === "partial" ? "type-check incomplete"
          : "clean";
      if (c.unresolvedImports) info += `, ${c.unresolvedImports} unresolved imports`;
      if (c.strictGaps) info += `, ${c.strictGaps} strict gaps`;
    } else info = c.outcome;
    return `  ${name} ${c.outcome.padEnd(8)} ${ms}  ${info}`;
  };

  console.log("react-maintainable-code");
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
  if (hotspots.length) {
    console.log(`HOTSPOTS${wholeRepo ? "" : " (in scope)"}`);
    for (const h of hotspots) console.log(`  cognitive ${String(h.cognitive).padStart(3)}  cyclomatic ${String(h.cyclomatic).padStart(3)}  ${h.function}  ${h.file}:${h.line}`);
    console.log("");
  }
  console.log("CHECKS");
  for (const c of checks) console.log(checkLine(c));
  console.log("");
  const parts = [];
  if (fix.length) parts.push(`${fix.length} to fix`);
  if (existing.length) parts.push(`${existing.length} existing`);
  if (hotFix) parts.push(`${hotspots.length} hotspot${hotspots.length === 1 ? "" : "s"}`);
  if (coveragePartial) parts.push("coverage partial");
  console.log(`RESULT  ${status}${parts.length ? "  (" + parts.join(", ") + ")" : ""}`);
  process.exit(status === "fix" ? 1 : 0);
}

main();
