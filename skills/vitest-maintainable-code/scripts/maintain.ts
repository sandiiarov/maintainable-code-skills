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
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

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
export const guidelineFor = (rule: string): string | undefined => {
  const direct = RULE_TO_GUIDELINE[rule];
  if (direct !== undefined) return direct;
  const key = Object.keys(RULE_TO_GUIDELINE).find((k) => k.endsWith("/" + rule));
  if (key !== undefined) return RULE_TO_GUIDELINE[key];
  const bare = rule.includes("/") ? rule.slice(rule.lastIndexOf("/") + 1) : rule;
  return RULE_TO_GUIDELINE[bare];
};
const TSC = "typescript@7.0.2";

const defaultArgs = (): Args => ({ base: null, json: false, root: process.cwd(), skipTsc: false, maxCognitive: 8, maxCyclomatic: 8, changed: false, staged: false, commit: null, pr: null, files: null });

function parseValueFlag(out: Args, argv: string[], i: number): number | null {
  const flag = argv[i];
  const next = argv[i + 1];
  if (flag === "--base") { out.base = next ?? null; return i + 1; }
  if (flag === "--commit") {
    if (next && !next.startsWith("-")) { out.commit = next; return i + 1; }
    out.commit = "HEAD";
    return i;
  }
  if (flag === "--pr") { out.pr = next ?? null; return i + 1; }
  if (flag === "--root") { out.root = next ?? out.root; return i + 1; }
  if (flag === "--files") {
    out.files = [];
    let j = i;
    let arg = argv[j + 1];
    while (arg && !arg.startsWith("-")) { out.files.push(arg); j++; arg = argv[j + 1]; }
    return j;
  }
  if (flag === "--max-cognitive") { out.maxCognitive = Number(next); return i + 1; }
  if (flag === "--max-cyclomatic") { out.maxCyclomatic = Number(next); return i + 1; }
  return null;
}

function applyFlag(out: Args, flag: string): boolean {
  if (flag === "--changed") { out.changed = true; return true; }
  if (flag === "--staged") { out.staged = true; return true; }
  if (flag === "--json") { out.json = true; return true; }
  if (flag === "--skip-tsc") { out.skipTsc = true; return true; }
  if (flag === "--gate-tsc") { out.gateTsc = true; return true; }
  if (flag === "--type-aware") { out.typeAware = true; return true; }
  return false;
}

function helpText(): string {
  return (readFileSync(new URL(import.meta.url), "utf8").split("import ")[0] ?? "").replace(/^#!/, "");
}

export function parseArgs(argv: string[]): Args {
  const out = defaultArgs();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] ?? "";
    const advanced = parseValueFlag(out, argv, i);
    if (advanced !== null) { i = advanced; continue; }
    if (flag === "--help" || flag === "-h") { console.log(helpText()); process.exit(0); }
    if (applyFlag(out, flag)) continue;
    if (flag && !flag.startsWith("-")) out.root = flag;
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
type Scope =
  | { kind: "files"; label: string; files: string[]; note: string | null }
  | { kind: "changed"; label: string; files: string[]; patch: string; untracked: string[]; note: string | null }
  | { kind: "staged"; label: string; files: string[]; patch: string }
  | { kind: "commit"; label: string; files: string[]; patch: string; base: string | null }
  | { kind: "pr"; label: string; files: string[]; patch: string }
  | { kind: "base"; label: string; files: string[]; patch: string; base: string }
  | { kind: "none"; label: string; files: [] }
  | { kind: "error"; label: string; files: []; error: true };
type Outcome = "ok" | "partial" | "skipped" | "failed" | "issues";
type Status = "clean" | "attention" | "fix";
type DiffData = { added: Map<string, Set<number>>; newFiles: Set<string> };
type Info = { root: string; hasPackageJson: boolean; hasNodeModules: boolean; isGit: boolean; base: BaseInfo | null };
type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string; error: Error | undefined; ms: number };
type RunOpts = { cwd?: string; timeout?: number };
type Step = { tool: string; skipped?: string | undefined; ran?: boolean | undefined; toolFailure?: boolean | undefined; note?: string | null | undefined; ms?: number | undefined };
type OxlintItem = { source: string; file: string; line: number; rule: string; guideline: string | null; message: string; help: string | null; introduced?: boolean };
type OxlintResult = Step & { scanned?: number; typeAware?: string; findings?: number; introduced?: number; preExisting?: number; byRule?: Record<string, number>; byGuideline?: Record<string, number>; items?: OxlintItem[]; log?: string };
type TscResult = Step & { ok?: boolean | null; degraded?: boolean; errors?: number; errorsTotal?: number; scoped?: boolean; unresolvedImports?: number; strictGaps?: number | null; sample?: string[] };
type PubFinding = { origin: string; guideline?: string; rule?: string; kind?: string; name?: string | null; file: string; line?: number | null; message?: string | null; help?: string | null; cognitive?: number; cyclomatic?: number };
type Check = { name: string; outcome: Outcome; reason?: string | undefined; ms?: number | null | undefined; files?: number | undefined; findings?: number | undefined; fix?: number | undefined; existing?: number | undefined; typeAware?: string | undefined; rules?: Record<string, number> | undefined; issues?: number | undefined; issuesTotal?: number | null | undefined; unresolvedImports?: number | undefined; strictGaps?: number | null | undefined };
type State = {
  args: Args;
  root: string;
  scope: Scope | null;
  diff: DiffData;
  oxlintConfig: string | null;
  sources: string[];
};

const state: State = { args: defaultArgs(), root: process.cwd(), scope: null, diff: { added: new Map(), newFiles: new Set() }, oxlintConfig: null, sources: [] };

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

const tsPaths = (list: string[]): string[] => list.map((f) => f.replace(/^\.\//, "").trim()).filter((f) => f && isTest(f) && !f.endsWith(".d.ts") && !SKIP_DIR.test(f));

function gitScopeFiles(args: string[]): string[] | null {
  const r = run("git", args);
  if (!r.ok) return null;
  return [...new Set(tsPaths(r.stdout.split("\n")))];
}

function countFiles(n: number): string {
  return n + " file" + (n === 1 ? "" : "s");
}

function filesScope(files: string[] | null): Scope {
  const selected = tsPaths(files ?? []);
  const present = selected.filter((f) => existsSync(join(state.root, f)));
  const missing = selected.filter((f) => !present.includes(f));
  return {
    kind: "files",
    label: "explicit files (" + countFiles(present.length) + ")",
    files: present,
    note: missing.length ? "ignored " + missing.length + " path(s) not found: " + missing.slice(0, 3).join(", ") : null,
  };
}

function changedScope(): Scope {
  const tracked = gitScopeFiles(["diff", "--name-only", "HEAD"]) ?? [];
  const untracked = gitScopeFiles(["ls-files", "--others", "--exclude-standard"]) ?? [];
  const files = [...new Set([...tracked, ...untracked])];
  return {
    kind: "changed",
    label: "working tree vs HEAD (" + countFiles(files.length) + ")",
    files,
    patch: run("git", ["diff", "HEAD"]).stdout,
    untracked,
    note: untracked.length ? untracked.length + " untracked file(s) are linted but absent from fallow's diff" : null,
  };
}

function stagedScope(): Scope {
  const files = gitScopeFiles(["diff", "--cached", "--name-only"]) ?? [];
  return { kind: "staged", label: "staged vs HEAD (" + countFiles(files.length) + ")", files, patch: run("git", ["diff", "--cached"]).stdout };
}

function commitScope(commit: string): Scope {
  const check = run("git", ["rev-parse", "--verify", "--quiet", commit + "^{commit}"]);
  if (!check.ok) return { kind: "error", label: "commit '" + commit + "' not found", files: [], error: true };
  const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  const hasParent = run("git", ["rev-parse", "--verify", "--quiet", commit + "^"]).ok;
  const from = hasParent ? commit + "^" : EMPTY;
  const files = gitScopeFiles(["diff", "--name-only", from, commit]) ?? [];
  const subject = run("git", ["log", "-1", "--pretty=%h %s", commit]).stdout.trim();
  return { kind: "commit", label: "commit " + subject, files, patch: run("git", ["diff", from, commit]).stdout, base: hasParent ? commit + "^" : null };
}

function prScope(pr: string): Scope {
  const gh = run("gh", ["pr", "diff", String(pr), "--name-only"]);
  if (!gh.ok) return { kind: "error", label: "gh pr diff " + pr + " failed: " + ((gh.stderr || "").trim().split("\n")[0] ?? "").slice(0, 140), files: [], error: true };
  const files = [...new Set(tsPaths(gh.stdout.split("\n")))];
  return { kind: "pr", label: "pull request #" + pr + " (" + countFiles(files.length) + ")", files, patch: run("gh", ["pr", "diff", String(pr)]).stdout };
}

function baseScope(ref: string): Scope {
  const check = run("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]);
  if (!check.ok) return { kind: "error", label: "base ref '" + ref + "' not found", files: [], error: true };
  const mb = run("git", ["merge-base", ref, "HEAD"]);
  const base = mb.ok ? mb.stdout.trim() : ref;
  const files = gitScopeFiles(["diff", "--name-only", base + "...HEAD"]) ?? [];
  return { kind: "base", label: "branch vs " + ref + " (" + countFiles(files.length) + ")", files, patch: run("git", ["diff", base + "...HEAD"]).stdout, base };
}

function resolveGitScope(args: Args): Scope | null {
  if (args.changed) return changedScope();
  if (args.staged) return stagedScope();
  if (args.commit) return commitScope(args.commit);
  if (args.pr) return prScope(args.pr);
  if (args.base) return baseScope(args.base);
  return null;
}

function resolveScope(info: Info): Scope | null {
  const a = state.args;
  if (a.files) return filesScope(a.files);
  if (!info.isGit) {
    if (a.changed || a.staged || a.commit || a.base || a.pr) return { kind: "none", label: "not a git repository", files: [] };
    return null;
  }
  return resolveGitScope(a);
}

function inScope(scope: Scope | null, file: string | null | undefined): boolean {
  if (!scope || !scope.files.length) return true;
  const f = (file || "").replace(/^\.\//, "");
  return scope.files.some((p) => f === p || f.endsWith("/" + p));
}

// Unified diff → { added: Map<file, Set<line>>, newFiles: Set<file> } for new-file line numbers.
type DiffState = { diff: DiffData; file: string | null; newLine: number; inHunk: boolean };

function applyDiffHeader(state: DiffState, line: string): boolean {
  if (line.startsWith("diff --git ")) {
    state.file = line.match(/ b\/(.+)$/)?.[1] ?? null;
    state.inHunk = false;
    return true;
  }
  if (line.startsWith("new file mode")) {
    if (state.file) state.diff.newFiles.add(state.file);
    return true;
  }
  if (line.startsWith("+++ ")) {
    const path = line.slice(4).trim();
    state.file = path === "/dev/null" ? null : path.replace(/^b\//, "");
    state.inHunk = false;
    return true;
  }
  if (line.startsWith("@@")) {
    const lineNo = line.match(/\+(\d+)(?:,(\d+))?/)?.[1];
    if (lineNo !== undefined) { state.newLine = Number(lineNo); state.inHunk = true; }
    return true;
  }
  return false;
}

function applyDiffContent(state: DiffState, line: string): void {
  if (!state.inHunk || !state.file) return;
  if (line.startsWith("+")) {
    const set = state.diff.added.get(state.file) ?? new Set<number>();
    set.add(state.newLine);
    state.diff.added.set(state.file, set);
    state.newLine++;
    return;
  }
  if (line.startsWith(" ")) { state.newLine++; return; }
  if (!line.startsWith("-") && !line.startsWith("\\")) state.inHunk = false;
}

export function parseDiff(patch: string | null | undefined): DiffData {
  const state: DiffState = { diff: { added: new Map(), newFiles: new Set() }, file: null, newLine: 0, inHunk: false };
  for (const line of (patch || "").split("\n")) {
    if (!applyDiffHeader(state, line)) applyDiffContent(state, line);
  }
  return state.diff;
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
  if (scope.kind === "changed" && scope.untracked.includes(f)) return true;
  if (state.diff.newFiles.has(f)) return true;
  const set = state.diff.added.get(f);
  return Boolean(set && set.has(Number(line)));
}

export function parseOxlintLine(l: string): OxlintItem | null {
  if (!/^.+?\.(ts|tsx|mts|cts):\d+:\d+:/.test(l.trim())) return null;
  const m = l.match(/^(.+?):(\d+):(\d+):\s+(?:warning|error|info)\s+([a-z]+)\(([a-z0-9-]+)\):\s*(.*)$/i);
  if (!m) return null;
  const [, file, lineNo, , , rule, rawText] = m;
  if (!file || !lineNo || !rule) return null;
  let text = rawText || "";
  let help: string | null = null;
  const hi = text.indexOf(" help: ");
  if (hi >= 0) { help = text.slice(hi + 7).trim(); text = text.slice(0, hi).trim(); }
  return { source: "oxlint", file, line: Number(lineNo), rule, guideline: guidelineFor(rule) || null, message: text, help };
}

function runOxlint(targets: string[], cfg: string | null): { stdout: string; stderr: string; ms: number; status: number; error: Error | undefined; typeAwareFailed: boolean } {
  const chunks: string[][] = [];
  for (let i = 0; i < targets.length; i += 400) chunks.push(targets.slice(i, i + 400));
  let typeAwareFailed = false;
  let stdout = "", stderr = "", ms = 0, badStatus = 0;
  let spawnError: Error | undefined;
  const runChunk = (part: string[], typeAware: boolean): RunResult => {
    const args = [...(cfg ? ["-c", cfg] : []), ...part];
    if (typeAware) return npxMany([OXLINT, "oxlint-tsgolint"], ["oxlint", "--type-aware", ...args]);
    return npx(OXLINT, args);
  };
  for (const part of chunks) {
    let run = runChunk(part, Boolean(state.args.typeAware) && !typeAwareFailed);
    if (state.args.typeAware && !typeAwareFailed) {
      const failedNow = (run.status ?? 0) > 1 || /Failed to find type-aware linter|Failed to parse oxlint configuration|Cannot find module|Error \[/.test(run.stdout + run.stderr);
      if (failedNow) {
        typeAwareFailed = true;
        run = runChunk(part, false);
      }
    }
    stdout += run.stdout;
    stderr += run.stderr;
    ms += run.ms;
    if ((run.status ?? 0) > 1) badStatus = run.status ?? 1;
    if (run.error) spawnError = run.error;
  }
  return { stdout, stderr, ms, status: badStatus, error: spawnError, typeAwareFailed };
}

function summarizeOxlint(stdout: string): { items: OxlintItem[]; byRule: Record<string, number>; byGuideline: Record<string, number>; tsconfigError: boolean; parseFailed: boolean } {
  const byRule: Record<string, number> = {};
  for (const line of stdout.split("\n")) {
    const rule = line.match(/\(([a-z0-9-]+)\)/i)?.[1];
    if (!rule || rule === "tsconfig-error") continue;
    if (/requires the .strictNullChecks. compiler option/.test(line)) continue;
    byRule[rule] = (byRule[rule] ?? 0) + 1;
  }
  const tsconfigError = /tsconfig-error|requires the .strictNullChecks. compiler option/.test(stdout);
  const byGuideline: Record<string, number> = {};
  for (const [rule, count] of Object.entries(byRule)) {
    const guideline = guidelineFor(rule);
    if (guideline !== undefined) byGuideline[String(guideline)] = (byGuideline[String(guideline)] ?? 0) + count;
  }
  const candidateLines = stdout.split("\n").filter((line) => /^.+?\.(ts|tsx|mts|cts):\d+:\d+:/.test(line.trim()));
  const items = candidateLines.map(parseOxlintLine).filter((it): it is OxlintItem => it !== null);
  const parseFailed = candidateLines.length > 0 && items.length === 0;
  return { items, byRule, byGuideline, tsconfigError, parseFailed };
}

function stepOxlint(files: string[] | null): OxlintResult {
  const targets = (files && files.length ? files : state.sources).map((f) => (isAbsolute(f) ? f : join(state.root, f)));
  if (!targets.length) return { tool: "oxlint", skipped: "no TypeScript sources found" };
  const r = runOxlint(targets, state.oxlintConfig);
  const summary = summarizeOxlint(r.stdout);
  for (const item of summary.items) item.introduced = introducedByDiff(item.file, item.line);
  const toolFailure = (r.status ?? 0) > 1 || Boolean(r.error) || summary.parseFailed;
  const total = summary.items.length || Object.values(summary.byRule).reduce((a, b) => a + b, 0);
  const introducedCount = summary.items.filter((i) => i.introduced).length;
  const fallbackNew = summary.items.length ? introducedCount : state.scope ? 0 : total;
  return {
    tool: "oxlint", ran: true, toolFailure, scanned: targets.length,
    typeAware: state.args.typeAware ? (r.typeAwareFailed ? "failed" : summary.tsconfigError ? "unavailable (repo tsconfig lacks types)" : "on") : "off",
    ms: r.ms, findings: total, introduced: fallbackNew, preExisting: total - fallbackNew,
    byRule: summary.byRule, byGuideline: summary.byGuideline, items: summary.items, log: r.stderr,
    note: summary.parseFailed ? "oxlint output format not recognized" : undefined,
  };
}


const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const asString = (v: unknown): string | undefined => typeof v === "string" ? v : undefined;
const asArray = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

function tscConfigs(root: string): string[] {
  const mainConfig = join(root, "tsconfig.json");
  if (!existsSync(mainConfig)) return [];
  try {
    const raw = readFileSync(mainConfig, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,\s*([}\]])/g, "$1");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return ["tsconfig.json"];
    const refs = asArray(parsed.references).map((x) => isRecord(x) ? asString(x.path) : undefined).filter((x): x is string => Boolean(x));
    const filesEmpty = Array.isArray(parsed.files) && parsed.files.length === 0;
    if (filesEmpty && refs.length) return refs.map((x) => (x.endsWith(".json") ? x : join(x, "tsconfig.json")));
  } catch (cause) { console.error("warning: cannot read tsconfig.json: " + errorMessage(cause)); }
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
      const file = l.match(/^(.+?)\(\d+,\d+\): error TS/)?.[1];
      return file !== undefined && inScope(state.scope, file);
    })
    : allReal;
  const degraded = !info.hasNodeModules || unresolved.length > 0;

  if (incompatible.length && !real.length) {
    const code = incompatible[0]?.match(/TS\d+/)?.[0] ?? "TS51xx";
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


function pubFinding(it: OxlintItem): PubFinding {
  const out: PubFinding = { origin: "lint", file: relPath(it.file || "") };
  if (it.guideline) out.guideline = it.guideline;
  if (it.rule) out.rule = it.rule;
  if (it.line) out.line = it.line;
  if (it.message) out.message = it.message;
  if (it.help) out.help = it.help;
  return out;
}

function dedupeFindings(list: PubFinding[]): PubFinding[] {
  const seen = new Map<string, Set<string>>();
  const kept = list.filter((it) => {
    if (!it.guideline || !it.file || it.line == null) return true;
    const key = it.guideline + "|" + it.file + "|" + it.line;
    const sources = seen.get(key) ?? new Set<string>();
    if (sources.size && !sources.has(it.origin)) return false;
    sources.add(it.origin);
    seen.set(key, sources);
    return true;
  });
  return kept.sort((a, b) => String(a.guideline ?? "zz").localeCompare(String(b.guideline ?? "zz")) || (a.file || "").localeCompare(b.file || "") || (a.line || 0) - (b.line || 0));
}

function makeCheck(name: string, s: Step, extra: Record<string, unknown> = {}): Check {
  if (s.skipped) return { name, outcome: "skipped", reason: s.skipped };
  if (s.toolFailure || (s.note && !s.ms)) return { name, outcome: "failed", reason: s.note || "tool failed", ms: s.ms ?? null };
  return { name, outcome: "ok", ms: s.ms, ...extra };
}

function buildChecks(vLint: OxlintResult, vTsc: TscResult): Check[] {
  const tscOutcome: Outcome | null = vTsc.skipped ? null : vTsc.degraded || vTsc.ok === null ? "partial" : (vTsc.errors || 0) > 0 ? "issues" : "ok";
  return [
    makeCheck("lint", vLint, {
      outcome: vLint.typeAware && vLint.typeAware !== "off" && vLint.typeAware !== "on" ? "partial" : "ok",
      files: vLint.scanned, findings: vLint.findings, fix: vLint.introduced || 0, existing: vLint.preExisting || 0,
      typeAware: vLint.typeAware, rules: vLint.byRule,
    }),
    vTsc.skipped ? { name: "typecheck", outcome: "skipped", reason: vTsc.skipped }
      : makeCheck("typecheck", vTsc, {
        outcome: tscOutcome, issues: vTsc.errors || 0, issuesTotal: vTsc.errorsTotal ?? null,
        unresolvedImports: vTsc.unresolvedImports || 0, strictGaps: vTsc.strictGaps ?? null,
      }),
  ];
}

function lintCheckInfo(c: Check): string {
  return c.findings + " " + (c.findings === 1 ? "finding" : "findings") + " (" + c.fix + " fix, " + c.existing + " existing) / " + c.files + " file" + (c.files === 1 ? "" : "s");
}

function typecheckInfo(c: Check): string {
  if (c.outcome === "issues") {
    const total = c.issuesTotal != null && c.issuesTotal !== c.issues ? " of " + c.issuesTotal + " repo-wide" : "";
    return c.issues + " issue" + (c.issues === 1 ? "" : "s") + total + typecheckGaps(c);
  }
  return c.outcome === "partial" ? "type-check incomplete" + typecheckGaps(c) : "clean" + typecheckGaps(c);
}

function typecheckGaps(c: Check): string {
  let info = "";
  if (c.unresolvedImports) info += ", " + c.unresolvedImports + " unresolved imports";
  if (c.strictGaps) info += ", " + c.strictGaps + " strict gaps";
  return info;
}

function checkInfo(c: Check): string {
  if (c.name === "lint") return lintCheckInfo(c);
  if (c.name === "typecheck") return typecheckInfo(c);
  return c.outcome;
}

function renderTextReport(input: {
  scope: Scope | null; info: Info; fix: PubFinding[]; existing: PubFinding[]; checks: Check[]; notes: string[]; status: Status; coveragePartial: boolean;
}): void {
  const secs = (ms: number | null | undefined): string => ((ms || 0) / 1000).toFixed(1) + "s";
  const itemLine = (it: PubFinding): string => {
    const tag = it.guideline ? it.guideline : it.origin;
    const rel = it.rule || it.kind || "issue";
    const loc = it.file ? it.file + (it.line ? ":" + it.line : "") : "";
    const lines = [("  " + tag.padEnd(7) + " " + rel.padEnd(26) + " " + loc).trimEnd()];
    const detail = [it.message, it.help].filter(Boolean).join(" — ");
    if (detail) lines.push("          " + detail);
    return lines.join("\n");
  };
  const checkLine = (c: Check): string => {
    const name = c.name.padEnd(10);
    if (c.outcome === "skipped") return "  " + name + " skipped       " + c.reason;
    if (c.outcome === "failed") return "  " + name + " failed        " + c.reason;
    const ms = secs(c.ms).padStart(6);
    return "  " + name + " " + c.outcome.padEnd(8) + " " + ms + "  " + checkInfo(c);
  };

  const section = (title: string, list: PubFinding[]): void => {
    if (!list.length) return;
    console.log(title + " (" + list.length + ")");
    for (const it of list.slice(0, 12)) console.log(itemLine(it));
    if (list.length > 12) console.log("  … and " + (list.length - 12) + " more (use --json for the full list)");
    console.log("");
  };
  const { scope, info, fix, existing, checks, notes, status, coveragePartial } = input;
  console.log("vitest-maintainable-code");
  console.log("");
  console.log("repo    " + state.root);
  console.log("scope   " + (scope ? scope.label : "whole repo"));
  console.log("deps    node_modules " + (info.hasNodeModules ? "present" : "absent"));
  for (const n of notes) console.log("note    " + n);
  console.log("");
  section("FIX", fix);
  section("EXISTING", existing);
  console.log("CHECKS");
  for (const c of checks) console.log(checkLine(c));
  console.log("");
  const parts: string[] = [];
  if (fix.length) parts.push(fix.length + " to fix");
  if (existing.length) parts.push(existing.length + " existing");
  if (coveragePartial) parts.push("coverage partial");
  console.log("RESULT  " + status + (parts.length ? "  (" + parts.join(", ") + ")" : ""));
}

function loadLintConfig(): string | null {
  const selfDir = fileURLToPath(new URL(".", import.meta.url));
  const candidates = [process.env.MAINTAIN_LINTRC, resolve(selfDir, "../references/lint.json")].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? null;
}

function exitEmptyScope(scope: Scope): never {
  const report = {
    skill: "vitest-maintainable-code", repo: state.root,
    scope: { kind: scope.kind, label: scope.label, files: [] },
    status: "clean", exitCode: 0, counts: { fix: 0, existing: 0 },
    fix: [], existing: [], checks: [], notes: ["no test files in scope"],
  };
  if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
  console.log("vitest-maintainable-code");
  console.log("");
  console.log("repo    " + state.root);
  console.log("scope   " + scope.label);
  console.log("");
  console.log("no test files in scope");
  console.log("");
  console.log("RESULT  clean");
  process.exit(0);
}

function computeStatus(checks: Check[], vTsc: TscResult, fix: PubFinding[], existing: PubFinding[]): { status: Status; coveragePartial: boolean } {
  const toolFailed = checks.some((c) => c.outcome === "failed") || (state.args.gateTsc && (vTsc.errors || 0) > 0);
  const coveragePartial = checks.some((c) => c.outcome === "partial") || ((vTsc.errors || 0) > 0 && !state.args.gateTsc);
  const status: Status = toolFailed || fix.length ? "fix" : existing.length || coveragePartial ? "attention" : "clean";
  return { status, coveragePartial };
}

function collectNotes(scope: Scope | null, vLint: OxlintResult): string[] {
  const notes = [scope && "note" in scope ? scope.note : null].filter((n): n is string => Boolean(n));
  if (state.args.typeAware && vLint.typeAware && vLint.typeAware !== "on" && vLint.typeAware !== "off") notes.push("type-aware rules " + vLint.typeAware);
  return notes;
}

function main(): void {
  state.args = parseArgs(process.argv.slice(2));
  state.root = state.args.root;
  state.oxlintConfig = loadLintConfig();
  const info = projectInfo(state.root);
  const scope = resolveScope(info);
  state.scope = scope;
  state.diff = parseDiff(scope && "patch" in scope ? scope.patch : null);
  if (scope?.kind === "error") { console.error("scope error: " + scope.label); process.exit(2); }
  if (scope && scope.kind !== "none" && scope.files.length === 0) exitEmptyScope(scope);
  const files = scope && scope.files.length ? scope.files : null;
  state.sources = collectSources(state.root);
  const vLint = stepOxlint(files);
  const vTsc = stepTsc(info);
  const fix = dedupeFindings((vLint.items ?? []).filter((i) => i.introduced).map(pubFinding));
  const existing = dedupeFindings((vLint.items ?? []).filter((i) => !i.introduced).map(pubFinding));
  const checks = buildChecks(vLint, vTsc);
  const { status, coveragePartial } = computeStatus(checks, vTsc, fix, existing);
  const scopeOut = scope ? { kind: scope.kind, label: scope.label, files: scope.files } : { kind: "repo", label: "whole repo", files: state.sources };
  const notes = collectNotes(scope, vLint);
  const report = {
    skill: "vitest-maintainable-code", repo: state.root, scope: scopeOut, hasNodeModules: info.hasNodeModules,
    status, exitCode: status === "fix" ? 1 : 0,
    counts: { fix: fix.length, existing: existing.length },
    fix, existing, checks, notes,
    config: { lint: state.oxlintConfig },
  };
  if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(status === "fix" ? 1 : 0); }
  renderTextReport({ scope, info, fix, existing, checks, notes, status, coveragePartial });
  process.exit(status === "fix" ? 1 : 0);
}

function isDirectRun(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) main();
