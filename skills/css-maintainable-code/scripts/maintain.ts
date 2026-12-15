#!/usr/bin/env node
// maintain.ts — zero-install CSS maintainability loop.
// Usage:
//   npx -y @oxc-node/cli@1.0.4 maintain.ts                      # whole project styles
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --changed            # working tree vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --staged             # index vs HEAD
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --commit [ref]       # one commit vs its parent (default HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --base origin/main   # branch vs merge-base(ref, HEAD)
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --pr <number>        # GitHub pull request via gh
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --files a.css b.scss # explicit files
//   npx -y @oxc-node/cli@1.0.4 maintain.ts --json               # machine-readable
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = "css-maintainable-code";
const FALLOW = "fallow@3.58.0";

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
type Scope =
  | { kind: "files"; label: string; files: string[]; note: string | null }
  | { kind: "changed"; label: string; files: string[]; patch: string; untracked: string[]; note: string | null }
  | { kind: "staged"; label: string; files: string[]; patch: string }
  | { kind: "commit"; label: string; files: string[]; patch: string; base: string | null }
  | { kind: "pr"; label: string; files: string[]; patch: string }
  | { kind: "base"; label: string; files: string[]; patch: string; base: string }
  | { kind: "none"; label: string; files: [] }
  | { kind: "error"; label: string; files: []; error: true };
type DiffData = { added: Map<string, Set<number>>; newFiles: Set<string> };
type Info = { root: string; hasPackageJson: boolean; hasNodeModules: boolean; isGit: boolean };
type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string; error: Error | undefined; ms: number };
type RunOpts = { cwd?: string; timeout?: number };
type Outcome = "ok" | "partial" | "skipped" | "failed" | "issues";
type Status = "clean" | "attention" | "fix";
type StyleFindingRaw = {
  path: string;
  line: number | null;
  code: string;
  sub_kind: string | null;
  message: string;
  fix_hint: string | null;
  value: string | number | null;
};
type Finding = {
  source: string;
  file: string;
  line: number | null;
  rule: string;
  guideline: string | null;
  message: string;
  help: string | null;
  introduced: boolean;
  code: string;
};
type StylesResult = {
  tool: string;
  skipped?: string;
  toolFailure: boolean;
  note?: string;
  log?: string;
  ran?: boolean;
  ms?: number;
  score?: number | null;
  grade?: string | null;
  penalties?: Record<string, unknown>;
  byCode?: Record<string, number>;
  total?: number;
  items?: Finding[];
  introduced?: number;
  preExisting?: number;
};
type Check = {
  name: string;
  outcome: Outcome;
  reason?: string | undefined;
  ms?: number | undefined;
  score?: number | null | undefined;
  grade?: string | null | undefined;
  findings?: number | undefined;
  fix?: number | undefined;
  existing?: number | undefined;
  byCode?: Record<string, number>;
};
type PubFinding = { origin: string; guideline?: string; rule: string; file: string; line?: number; message?: string; help?: string };
type FallowStylingResponse = {
  styling_findings: StyleFindingRaw[];
  styling_health: { score: number | null; grade: string | null; penalties: Record<string, unknown> };
};
type State = {
  args: Args;
  root: string;
  scope: Scope | null;
  diff: DiffData;
  metricsConfig: string | null;
  sources: string[];
};

const defaultArgs = (): Args => ({ base: null, json: false, root: process.cwd(), skipRoot: false, changed: false, staged: false, commit: null, pr: null, files: null });
const state: State = { args: defaultArgs(), root: process.cwd(), scope: null, diff: { added: new Map(), newFiles: new Set() }, metricsConfig: null, sources: [] };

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
    while (arg && !arg.startsWith("-")) {
      out.files.push(arg);
      j++;
      arg = argv[j + 1];
    }
    return j;
  }
  return null;
}

function applyFlag(out: Args, flag: string): boolean {
  if (flag === "--changed") { out.changed = true; return true; }
  if (flag === "--staged") { out.staged = true; return true; }
  if (flag === "--json") { out.json = true; return true; }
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
const STYLE_RE = /\.(css|scss|sass|less)$/i;
const isStylePath = (f: string): boolean => STYLE_RE.test(f) && !SKIP_DIR.test(f);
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
  const info: Info = { root, hasPackageJson: existsSync(pkg), hasNodeModules: existsSync(join(root, "node_modules")), isGit: false };
  info.isGit = run("git", ["rev-parse", "--show-toplevel"]).ok;
  return info;
}

function gitScopeFiles(args: string[]): string[] | null {
  const r = run("git", args);
  if (!r.ok) return null;
  return [...new Set(stylePaths(r.stdout.split("\n")))];
}

function count(n: number): string {
  return n + " file" + (n === 1 ? "" : "s");
}

function filesScope(files: string[] | null): Scope {
  const selected = stylePaths(files ?? []);
  const present = selected.filter((x) => existsSync(join(state.root, x)));
  const missing = selected.filter((x) => !present.includes(x));
  return {
    kind: "files",
    label: "explicit files (" + count(present.length) + ")",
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
    label: "working tree vs HEAD (" + count(files.length) + ")",
    files,
    patch: run("git", ["diff", "HEAD"]).stdout,
    untracked,
    note: untracked.length ? untracked.length + " untracked file(s)" : null,
  };
}

function stagedScope(): Scope {
  const files = gitScopeFiles(["diff", "--cached", "--name-only"]) ?? [];
  return { kind: "staged", label: "staged vs HEAD (" + count(files.length) + ")", files, patch: run("git", ["diff", "--cached"]).stdout };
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
  const files = stylePaths(gh.stdout.split("\n"));
  return { kind: "pr", label: "pull request #" + pr + " (" + count(files.length) + ")", files, patch: run("gh", ["pr", "diff", String(pr)]).stdout };
}

function baseScope(ref: string): Scope {
  const check = run("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]);
  if (!check.ok) return { kind: "error", label: "base ref '" + ref + "' not found", files: [], error: true };
  const mb = run("git", ["merge-base", ref, "HEAD"]);
  const base = mb.ok ? mb.stdout.trim() : ref;
  const files = gitScopeFiles(["diff", "--name-only", base + "...HEAD"]) ?? [];
  return { kind: "base", label: "branch vs " + ref + " (" + count(files.length) + ")", files, patch: run("git", ["diff", base + "...HEAD"]).stdout, base };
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

function introducedByDiff(file: string, line: number): boolean {
  const scope = state.scope;
  if (!scope) return true;
  if (scope.kind === "files") return true;
  const f = relPath(file);
  if (scope.kind === "changed" && scope.untracked.includes(f)) return true;
  if (state.diff.newFiles.has(f)) return true;
  const set = state.diff.added.get(f);
  return Boolean(set?.has(Number(line)));
}

export function styleTag(f: StyleFindingRaw): string | null {
  const code = f.code;
  if (code === "css-token-drift") return "c1";
  if (code === "css-dead-surface") return "c5";
  if (code === "css-broken-reference") return "c6";
  if (code === "css-duplicate-block") return "c7";
  if (code === "css-selector-complexity") return "c4";
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const asString = (v: unknown): string | undefined => typeof v === "string" ? v : undefined;
const asLine = (v: unknown): number | null => typeof v === "number" ? v : null;

export function parseStylingFinding(v: unknown): StyleFindingRaw | null {
  if (!isRecord(v)) return null;
  const value = typeof v.value === "string" || typeof v.value === "number" ? v.value : null;
  return {
    path: asString(v.path) ?? "",
    line: asLine(v.line),
    code: asString(v.code) ?? "styling",
    sub_kind: asString(v.sub_kind) ?? null,
    message: asString(v.message) ?? "",
    fix_hint: asString(v.fix_hint) ?? null,
    value,
  };
}

export function parseFallowStyling(text: string): { ok: true; data: FallowStylingResponse } | { ok: false; error: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (cause) { return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }; }
  if (!isRecord(parsed)) return { ok: false, error: "expected a JSON object" };
  const rawFindings = Array.isArray(parsed.styling_findings) ? parsed.styling_findings : [];
  const findings = rawFindings.map(parseStylingFinding).filter((f): f is StyleFindingRaw => f !== null);
  const health = isRecord(parsed.styling_health) ? parsed.styling_health : {};
  return {
    ok: true,
    data: {
      styling_findings: findings,
      styling_health: {
        score: typeof health.score === "number" ? health.score : null,
        grade: asString(health.grade) ?? null,
        penalties: isRecord(health.penalties) ? health.penalties : {},
      },
    },
  };
}

function stylingItem(f: StyleFindingRaw): Finding {
  const file = relPath(f.path);
  const rule = f.sub_kind ?? f.code;
  const message = (f.fix_hint ?? f.message ?? f.code) + (f.value !== null ? " (value: " + f.value + ")" : "");
  return {
    source: "styles", file, line: f.line, rule, guideline: styleTag(f), message, help: null,
    introduced: introducedByDiff(file, f.line || 0), code: f.code,
  };
}

function stepStyles(): StylesResult {
  const args = ["health", "--css", "--format", "json", "--root", state.root];
  if (state.metricsConfig) args.push("--config", state.metricsConfig);
  const r = npx(FALLOW, args);
  const parsed = parseFallowStyling(r.stdout);
  if (!parsed.ok) return { tool: "styles", toolFailure: true, note: "styling analysis produced no usable JSON: " + parsed.error, log: (r.stderr || "").slice(0, 300) };
  const items: Finding[] = [];
  const byCode: Record<string, number> = {};
  for (const raw of parsed.data.styling_findings) {
    if (raw.sub_kind === "tailwind-arbitrary-value") continue;
    const file = relPath(raw.path);
    if (state.scope && state.scope.files.length && !inScope(file)) continue;
    if (!state.scope && !STYLE_RE.test(file)) continue;
    byCode[raw.code] = (byCode[raw.code] ?? 0) + 1;
    items.push(stylingItem(raw));
  }
  const sh = parsed.data.styling_health;
  return {
    tool: "styles", ran: true, toolFailure: (r.status ?? 0) > 1 || Boolean(r.error), ms: r.ms,
    score: sh.score, grade: sh.grade, penalties: sh.penalties,
    byCode, total: items.length, items,
    introduced: items.filter((i) => i.introduced).length, preExisting: items.filter((i) => !i.introduced).length,
  };
}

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

function pubFinding(it: Finding): PubFinding {
  const out: PubFinding = { origin: it.source, rule: it.rule, file: relPath(it.file) };
  if (it.guideline) out.guideline = it.guideline;
  if (it.line) out.line = it.line;
  if (it.message) out.message = it.message;
  if (it.help) out.help = it.help;
  return out;
}

function makeCheck(name: string, s: StylesResult, extra: Record<string, unknown> = {}): Check {
  if (s.skipped) return { name, outcome: "skipped", reason: s.skipped };
  if (s.toolFailure) return { name, outcome: "failed", reason: s.note || "tool failed" };
  return { name, outcome: "ok", ms: s.ms, ...extra };
}

function scopeNote(scope: Scope | null): string | null {
  return scope && "note" in scope ? scope.note : null;
}

function renderTextReport(input: {
  scope: Scope | null; scopeOut: { kind: string; label: string; files: string[] }; info: Info;
  fix: PubFinding[]; existing: PubFinding[]; styles: StylesResult; checks: Check[]; notes: string[];
  status: Status;
}): void {
  const itemLine = (it: PubFinding): string => {
    const tag = it.guideline ? it.guideline : it.origin;
    const rel = it.rule || "issue";
    const loc = it.file ? it.file + (it.line ? ":" + it.line : "") : "";
    const lines = [("  " + tag.padEnd(7) + " " + rel.padEnd(24) + " " + loc).trimEnd()];
    const detail = [it.message, it.help].filter(Boolean).join(" — ");
    if (detail) lines.push("          " + detail);
    return lines.join("\n");
  };
  const checkLine = (c: Check): string => {
    const name = c.name.padEnd(10);
    if (c.outcome === "skipped") return "  " + name + " skipped       " + c.reason;
    if (c.outcome === "failed") return "  " + name + " failed        " + c.reason;
    const ms = ((c.ms || 0) / 1000).toFixed(1) + "s";
    let info = "";
    if (c.name === "styles") {
      const codes = Object.entries(c.byCode || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => k + " " + n).join(", ");
      info = "score " + (c.score ?? "-") + (c.grade ? " (" + c.grade + ")" : "") + ", " + c.findings + " findings (" + c.fix + " fix, " + c.existing + " existing)" + (codes ? " — " + codes : "");
    }
    return "  " + name + " " + c.outcome.padEnd(8) + " " + ms.padStart(5) + "  " + info;
  };
  const section = (title: string, list: PubFinding[]): void => {
    if (!list.length) return;
    console.log(title + " (" + list.length + ")");
    for (const it of list.slice(0, 12)) console.log(itemLine(it));
    if (list.length > 12) console.log("  … and " + (list.length - 12) + " more (use --json for the full list)");
    console.log("");
  };
  const { scope, info, fix, existing, styles, checks, notes, status } = input;
  console.log(SKILL);
  console.log("");
  console.log("repo    " + state.root);
  console.log("scope   " + (scope ? scope.label : "whole repo"));
  console.log("deps    node_modules " + (info.hasNodeModules ? "present" : "absent"));
  for (const n of notes) console.log("note    " + n);
  console.log("");
  section("FIX", fix);
  section("EXISTING", existing);
  if (styles.score != null || styles.byCode) {
    console.log("STYLES");
    console.log("  score " + (styles.score ?? "-") + (styles.grade ? " (" + styles.grade + ")" : "") + "   " + (Object.entries(styles.byCode || {}).map(([k, n]) => k + " " + n).join(", ") || "no findings"));
    console.log("");
  }
  console.log("CHECKS");
  for (const c of checks) console.log(checkLine(c));
  console.log("");
  const parts: string[] = [];
  if (fix.length) parts.push(fix.length + " to fix");
  if (existing.length) parts.push(existing.length + " existing");
  console.log("RESULT  " + status + (parts.length ? "  (" + parts.join(", ") + ")" : ""));
}

function resolveMetricsConfig(): string | null {
  const selfDir = fileURLToPath(new URL(".", import.meta.url));
  const candidates = [process.env.MAINTAIN_CSS_METRICS, resolve(selfDir, "../references/metrics.json")].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? null;
}

function exitEmptyScope(scope: Scope, info: Info): never {
  const report = { skill: SKILL, repo: state.root, scope: { kind: scope.kind, label: scope.label, files: [] }, hasNodeModules: info.hasNodeModules, status: "clean", exitCode: 0, counts: { fix: 0, existing: 0 }, fix: [], existing: [], checks: [], notes: ["no CSS files in scope"] };
  if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
  console.log(SKILL);
  console.log("");
  console.log("repo    " + state.root);
  console.log("scope   " + scope.label);
  console.log("");
  console.log("no CSS files in scope");
  console.log("");
  console.log("RESULT  clean");
  process.exit(0);
}

function stylesCheck(styles: StylesResult): Check {
  return makeCheck("styles", styles, { score: styles.score ?? null, grade: styles.grade ?? null, findings: styles.total || 0, fix: styles.introduced || 0, existing: styles.preExisting || 0, byCode: styles.byCode || {} });
}

function computeStatus(styles: StylesResult, fix: PubFinding[], existing: PubFinding[]): Status {
  if (styles.toolFailure || fix.length) return "fix";
  return existing.length ? "attention" : "clean";
}

function main(): void {
  state.args = parseArgs(process.argv.slice(2));
  state.root = state.args.root;
  state.metricsConfig = resolveMetricsConfig();
  const info = projectInfo(state.root);
  const scope = resolveScope(info);
  state.scope = scope;
  state.diff = parseDiff(scope && "patch" in scope ? scope.patch : null);
  if (scope?.kind === "error") { console.error("scope error: " + scope.label); process.exit(2); }
  if (scope && scope.kind !== "none" && scope.files.length === 0) exitEmptyScope(scope, info);
  const styles = stepStyles();
  const fix = (styles.items ?? []).filter((i) => i.introduced).map(pubFinding);
  const existing = (styles.items ?? []).filter((i) => !i.introduced).map(pubFinding);
  const status = computeStatus(styles, fix, existing);
  const checks: Check[] = [stylesCheck(styles)];
  const scopeOut = scope ? { kind: scope.kind, label: scope.label, files: scope.files } : { kind: "repo", label: "whole repo", files: collectFiles(state.root, STYLE_RE) };
  const notes = [scopeNote(scope)].filter((n): n is string => n !== null);
  const report = {
    skill: SKILL, repo: state.root, scope: scopeOut, hasNodeModules: info.hasNodeModules,
    status, exitCode: status === "fix" ? 1 : 0, counts: { fix: fix.length, existing: existing.length },
    fix, existing,
    styles: { score: styles.score ?? null, grade: styles.grade ?? null, penalties: styles.penalties ?? {}, byCode: styles.byCode ?? {} },
    checks, notes,
    config: { metrics: state.metricsConfig },
  };
  if (state.args.json) { console.log(JSON.stringify(report, null, 2)); process.exit(status === "fix" ? 1 : 0); }
  renderTextReport({ scope, scopeOut, info, fix, existing, styles, checks, notes, status });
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