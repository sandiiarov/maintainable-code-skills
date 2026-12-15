import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs as parseCssArgs, parseDiff as parseCssDiff, parseStylingFinding, parseFallowStyling, styleTag } from "../skills/css-maintainable-code/scripts/maintain.ts";
import { parseArgs as parseTwArgs, parseDiff as parseTwDiff } from "../skills/tailwind-maintainable-code/scripts/maintain.ts";
import { parseArgs as parseTsArgs, parseDiff as parseTsDiff, parseFallowResult, parseOxlintLine as parseTsOxlintLine, guidelineFor as tsGuidelineFor } from "../skills/typescript-maintainable-code/scripts/maintain.ts";
import { parseArgs as parseReactArgs, parseFallowResult as parseReactFallow, parseDoctorResult, parseOxlintLine as parseReactOxlintLine, guidelineFor as reactGuidelineFor } from "../skills/react-maintainable-code/scripts/maintain.ts";
import { parseArgs as parseVitestArgs, parseDiff as parseVitestDiff, parseOxlintLine as parseVitestOxlintLine, guidelineFor as vitestGuidelineFor } from "../skills/vitest-maintainable-code/scripts/maintain.ts";

test("parseArgs defaults and explicit flags per skill", () => {
  assert.equal(parseCssArgs(["--staged", "--root", "/tmp/x"]).staged, true);
  assert.equal(parseTwArgs(["--files", "a.tsx", "b.jsx"]).files?.length, 2);
  const tsArgs = parseTsArgs(["--type-aware", "--gate-tsc", "--skip-tsc", "--max-cognitive", "12"]);
  assert.equal(tsArgs.typeAware, true);
  assert.equal(tsArgs.gateTsc, true);
  assert.equal(tsArgs.skipTsc, true);
  assert.equal(tsArgs.maxCognitive, 12);
  const reactArgs = parseReactArgs(["--effect-rules", "--react-doctor", "--commit"]);
  assert.equal(reactArgs.effectRules, true);
  assert.equal(reactArgs.reactDoctor, true);
  assert.equal(reactArgs.commit, "HEAD");
  const vitestArgs = parseVitestArgs(["--base", "main", "--files", "src/a.test.ts"]);
  assert.equal(vitestArgs.base, "main");
  assert.deepEqual(vitestArgs.files, ["src/a.test.ts"]);
});

test("parseDiff tracks added lines and new files", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/a.ts",
    "@@ -0,0 +1,2 @@",
    "+const a = 1;",
    "+const b = 2;",
  ].join("\n");
  for (const parseDiff of [parseCssDiff, parseTwDiff, parseTsDiff, parseVitestDiff]) {
    const diff = parseDiff(patch);
    assert.equal(diff.newFiles.has("src/a.ts"), true);
    assert.equal(diff.added.get("src/a.ts")?.has(1), true);
    assert.equal(diff.added.get("src/a.ts")?.has(2), true);
  }
});

test("CSS styling findings are validated and tagged", () => {
  assert.equal(parseStylingFinding("nope"), null);
  const normalized = parseStylingFinding({ path: "src/a.css", line: 4, code: "css-token-drift", sub_kind: "raw-color", message: "raw colour", value: "#fff" });
  assert.ok(normalized);
  assert.equal(normalized?.line, 4);
  if (normalized) assert.equal(styleTag(normalized), "c1");
  const bad = parseFallowStyling("not json");
  assert.equal(bad.ok, false);
  const notObject = parseFallowStyling("[]");
  assert.equal(notObject.ok, false);
  const parsed = parseFallowStyling(JSON.stringify({ styling_findings: [{ path: "a.css", code: "css-dead-surface" }], styling_health: { score: 90, grade: "A" } }));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.data.styling_findings.length, 1);
    assert.equal(parsed.data.styling_health.score, 90);
  }
});

test("Fallow JSON boundary rejects invalid payloads and keeps valid data", () => {
  for (const parse of [parseFallowResult, parseReactFallow]) {
    assert.equal(parse("{").ok, false);
    assert.equal(parse("null").ok, false);
    const parsed = parse(JSON.stringify({
      dead_code: { unused_exports: [{ path: "a.ts", export_name: "x", line: 1, introduced: true }], unused_files: ["bad-entry"] },
      complexity: { findings: [{ path: "a.ts", name: "f", line: 2, cognitive: 5, cyclomatic: 4 }] },
      duplication: { clone_groups: [{ instances: [{ file: "a.ts", start_line: 3 }], token_count: 20, introduced: false }] },
    }));
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.data.dead_code?.unused_exports?.length, 1);
      assert.equal(parsed.data.dead_code?.unused_files?.length, 0);
      assert.equal(parsed.data.complexity?.findings?.length, 1);
      assert.equal(parsed.data.duplication?.clone_groups?.length, 1);
    }
  }
});

test("React doctor diagnostics parse top-level and project payloads", () => {
  assert.equal(parseDoctorResult("nope").ok, false);
  assert.equal(parseDoctorResult("{}").ok, true);
  const nested = parseDoctorResult(JSON.stringify({ projects: [{ diagnostics: [{ filePath: "src/a.tsx", line: 10, rule: "no-giant-component", category: "Architecture", message: "too big" }] }] }));
  assert.equal(nested.ok, true);
  if (nested.ok) {
    assert.equal(nested.diagnostics.length, 1);
    assert.equal(nested.diagnostics[0]?.rule, "no-giant-component");
  }
  assert.equal(parseDoctorResult(JSON.stringify({ diagnostics: [{ nope: true }] })).ok, true);
});

test("oxlint lines parse and reject malformed output", () => {
  const tsLine = "src/a.ts:12:3: warning typescript(no-explicit-any): Unexpected any. help: Use unknown.";
  const tsItem = parseTsOxlintLine(tsLine);
  assert.equal(tsItem?.rule, "no-explicit-any");
  assert.equal(tsItem?.line, 12);
  assert.equal(tsItem?.help, "Use unknown.");
  assert.equal(parseTsOxlintLine("src/a.ts:12:3: warning"), null);
  const reactItem = parseReactOxlintLine("src/a.tsx:4:1: error react(rules-of-hooks): bad hook");
  assert.equal(reactItem?.rule, "rules-of-hooks");
  const vitestItem = parseVitestOxlintLine("src/a.test.ts:1:1: warning vitest(no-focused-tests): focused");
  assert.equal(vitestItem?.rule, "no-focused-tests");
  assert.equal(parseVitestOxlintLine("summary"), null);
});

test("guideline lookup maps exact and plugin-prefixed rule names", () => {
  assert.equal(tsGuidelineFor("no-explicit-any"), 7);
  assert.equal(tsGuidelineFor("typescript/no-explicit-any"), 7);
  assert.equal(tsGuidelineFor("missing-rule"), undefined);
  assert.equal(reactGuidelineFor("rules-of-hooks"), "r6");
  assert.equal(reactGuidelineFor("react-hooks/rules-of-hooks"), "r6");
  assert.equal(vitestGuidelineFor("no-focused-tests"), "v6");
  assert.equal(vitestGuidelineFor("vitest/no-focused-tests"), "v6");
});
