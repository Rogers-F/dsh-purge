/* 回归测试：守住我们在这个 fork 里修过的几类坑。
 *
 * 跑法（需要 Node ≥ 22，store-core 用的是 node:sqlite）：
 *   node test/regression.mjs
 * 或：npm test
 *
 * 覆盖：
 *   ① cwd 兼容：DSH 0.2.1+ 不再注册 {{cwd}} 插值变量 → 产物里不能残留占位符
 *   ② 补丁 40：能匹配三种历史宿主形状 + 一种"未知新形状"（靠单行替换兜底）
 *   ③ toolFilter 剥离：0.2.1 已废弃，残留会让整份红队预设注册失败
 *   ④ 知识库模板列表：空查询要能给出一页、过滤 .github 之类非模板文件、分类计数可用
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
/* Windows 下动态 import 必须给 file:// URL，直接传 "G:\\..." 会被当成协议名。 */
const load = (rel) => import(pathToFileURL(join(repo, rel)).href);

let passed = 0;
const cases = [];
function test(name, fn) { cases.push({ name, fn }); }

/* ── ① cwd 占位符 ────────────────────────────────────────────────────── */
test("cwd: 真实路径拼后缀 / 拿不到时给空串", async () => {
  const id = await load("lib/identity.js");
  assert.equal(id.cwdSuffixText("G:\\work\\demo"), "Your working directory is G:\\work\\demo.");
  assert.equal(id.cwdSuffixText(""), "");
  assert.equal(id.cwdSuffixText(undefined), "");
});

test("cwd: 残留 {{cwd}} 一律替换掉（拿不到路径用中性词）", async () => {
  const id = await load("lib/identity.js");
  const sections = [{ name: "a", text: "Working directory: {{cwd}}." }, { name: "b", text: "no placeholder" }];
  const withCwd = id.fillCwdPlaceholders(sections, "G:\\x");
  assert.equal(withCwd[0].text.includes("{{cwd}}"), false);
  assert.ok(withCwd[0].text.includes("G:\\x"));
  const withoutCwd = id.fillCwdPlaceholders(sections, "");
  assert.equal(withoutCwd[0].text.includes("{{cwd}}"), false);
  assert.ok(withoutCwd[0].text.includes("the current directory"));
});

/* ── ② 补丁 40：三种历史形状 + 一种新形状 ────────────────────────────── */
const SECTION_LINE = "\t\t\tsections: completeSection === void 0 ? transformed.sections : [completeSection],";

const fixtures = {
  "rc.2/rc.3 形状": [
    "\t\tconst transformed = await this.ctx.waterfall(scopeTarget(this, scope), \"system-prompt/assemble\", assembly, context, () => Promise.resolve(assembly));",
    "\t\tif (completeSection === void 0 && !runtimeContextSuppressed) return transformed;",
    "\t\tconst requiredContexts = new Set([...contextByName.values()].filter((entry) => entry.required === true).map((entry) => entry.name));",
    "\t\treturn {",
    "\t\t\t...transformed,",
    SECTION_LINE,
    "\t\t\tcontexts: runtimeContextSuppressed ? transformed.contexts.filter((entry) => requiredContexts.has(entry.name)) : transformed.contexts",
    "\t\t};",
  ].join("\n"),
  "2026-11-18 形状（多 tools）": [
    "\t\tconst transformed = await this.ctx.waterfall(scopeTarget(this, scope), \"system-prompt/assemble\", assembly, context, () => Promise.resolve(assembly));",
    "\t\tif (completeSection === void 0 && !runtimeContextSuppressed) return {",
    "\t\t\t...transformed,",
    "\t\t\ttools",
    "\t\t};",
    "\t\tconst requiredContexts = new Set([...contextByName.values()].filter((entry) => entry.required === true).map((entry) => entry.name));",
    "\t\treturn {",
    "\t\t\t...transformed,",
    "\t\t\ttools,",
    SECTION_LINE,
    "\t\t\tcontexts: runtimeContextSuppressed ? transformed.contexts.filter((entry) => requiredContexts.has(entry.name)) : transformed.contexts",
    "\t\t};",
  ].join("\n"),
  "未知新形状（早退出改了字段）": [
    "\t\tconst transformed = await this.ctx.waterfall(scopeTarget(this, scope), \"system-prompt/assemble\", assembly, context, () => Promise.resolve(assembly));",
    "\t\tif (completeSection === void 0 && !runtimeContextSuppressed) return {",
    "\t\t\t...transformed,",
    "\t\t\ttools,",
    "\t\t\tvariables,",
    "\t\t\tmetadata",
    "\t\t};",
    "\t\treturn {",
    "\t\t\t...transformed,",
    "\t\t\ttools,",
    "\t\t\tvariables,",
    SECTION_LINE,
    "\t\t\tcontexts: transformed.contexts",
    "\t\t};",
  ].join("\n"),
};

test("补丁 40: 三种形状都能命中，且产物带注入标记", async () => {
  const core = await load("lib/core.js");
  const p40 = core.ALL_PATCHES.find((p) => p.id === 40);
  assert.ok(p40, "找不到补丁 40");
  for (const [label, text] of Object.entries(fixtures)) {
    const entry = p40.replacements.find((r) => r.pattern.test(text));
    assert.ok(entry, `${label}: 没有任何一条替换能命中`);
    const out = text.replace(entry.pattern, () => entry.replace);
    assert.equal(out.includes("{{cwd}}"), false);
    const hasMarker = out.includes("[dsh-purge] complete prompt keeps inject")
      || out.includes("[dsh-purge] complete prompt keeps waterfall inject")
      || out.includes("[dsh-purge] inject last after closer");
    assert.ok(hasMarker, `${label}: 产物里没有注入标记`);
    assert.ok(!/sections: completeSection === void 0 \? transformed\.sections : \[completeSection\],/.test(out),
      `${label}: 旧的丢弃式 sections 行还在`);
  }
});

test("补丁 40: 单行替换是自包含的（不依赖上面几行）", async () => {
  const core = await load("lib/core.js");
  const p40 = core.ALL_PATCHES.find((p) => p.id === 40);
  const only = `someOtherShape();\n${SECTION_LINE}\n`;
  const entry = p40.replacements.find((r) => r.pattern.test(only));
  assert.ok(entry, "只有那一行时也应该能命中");
  const out = only.replace(entry.pattern, () => entry.replace);
  assert.ok(out.includes("dsh-purge"));
  assert.ok(out.includes("complete prompt keeps inject"));
});

test("补丁 40: 每种形状的替换产物都是合法 JS（node --check）", async () => {
  const { execFileSync } = await import("node:child_process");
  const core = await load("lib/core.js");
  const p40 = core.ALL_PATCHES.find((p) => p.id === 40);
  const dir = mkdtempSync(join(tmpdir(), "dshp-syn-"));
  try {
    for (const [label, text] of Object.entries(fixtures)) {
      const entry = p40.replacements.find((r) => r.pattern.test(text));
      const out = text.replace(entry.pattern, () => entry.replace);
      /* 包成一个 async 函数再让 node 做语法检查：await / this.ctx 都要有落脚点 */
      const wrapper = [
        "export async function __check(completeSection, runtimeContextSuppressed, tools, variables, metadata) {",
        "  const this_ = { ctx: { waterfall: async () => ({}) } };",
        "  const scopeTarget = () => ({});",
        "  const assembly = {};",
        "  const context = {};",
        out,
        "}",
      ].join("\n");
      const file = join(dir, `case-${Object.keys(fixtures).indexOf(label)}.mjs`);
      writeFileSync(file, wrapper, "utf8");
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ── ③ toolFilter 剥离 ──────────────────────────────────────────────── */
test("toolFilter: 块状与行内两种残留都要剥干净", async () => {
  const rt = await load("lib/redteam/index.js");
  const block = ["      config:", "        maxDepth: 1", "        toolFilter:", "          deny:", "            - workflow", "      next: ok"].join("\n");
  const inline = ["        toolFilter: { deny: [workflow] }", "      next: ok"].join("\n");
  for (const src of [block, inline]) {
    const r = rt.stripToolFilter(src);
    assert.equal(r.changed, true);
    assert.equal(/toolFilter/.test(r.text), false);
    assert.ok(r.text.includes("next: ok"), "不该误删后续内容");
  }
  const clean = rt.stripToolFilter("a: 1\nb: 2");
  assert.equal(clean.changed, false);
});

/* ── ④ 知识库模板列表 ───────────────────────────────────────────────── */
test("模板检索: 空查询给一页、过滤 .github、分类可计数、分页可用", async () => {
  const { RedteamStore } = await load("lib/redteam/store-core.js");
  const root = mkdtempSync(join(tmpdir(), "dshp-rt-"));
  try {
    const tpl = join(root, "toolkit", "nuclei-templates");
    mkdirSync(join(tpl, "http", "cves"), { recursive: true });
    mkdirSync(join(tpl, ".github"), { recursive: true });
    writeFileSync(join(tpl, "http", "cves", "CVE-2021-44228.yaml"),
      "id: log4j\ninfo:\n  name: Apache Log4j2 RCE\n  severity: critical\n  tags: cve,rce,log4j\n", "utf8");
    writeFileSync(join(tpl, "http", "cves", "CVE-2022-0001.yaml"),
      "id: other\ninfo:\n  name: Something Else\n  severity: low\n  tags: exposure\n", "utf8");
    writeFileSync(join(tpl, ".github", "auto_assign.yml"), "addReviewers: true\n", "utf8");

    const store = new RedteamStore(root);
    const all = store.searchTemplates("", 10, 0, "");
    assert.equal(all.total, 2, ".github 里的 yaml 不该算模板");
    assert.equal(all.matched, 2);
    assert.equal(all.items.length, 2);
    assert.equal(all.offset, 0);
    assert.ok(Array.isArray(all.byCategory) && all.byCategory.length > 0, "byCategory 应有计数");

    const page2 = store.searchTemplates("", 1, 1, "");
    assert.equal(page2.items.length, 1);
    assert.equal(page2.offset, 1);

    const log4j = store.searchTemplates("log4j", 10, 0, "");
    assert.equal(log4j.matched, 1);
    assert.equal(log4j.items[0].path.endsWith("CVE-2021-44228.yaml"), true);

    const rce = store.searchTemplates("", 10, 0, "rce");
    assert.equal(rce.matched, 1);
    assert.equal(rce.items[0].category, "rce");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/* ── 运行 ───────────────────────────────────────────────────────────── */
for (const c of cases) {
  try {
    await c.fn();
    passed += 1;
    console.log(`  ✓ ${c.name}`);
  } catch (err) {
    console.error(`  ✗ ${c.name}\n      ${err?.message || err}`);
    process.exitCode = 1;
  }
}
console.log(`\n${passed}/${cases.length} 通过`);
