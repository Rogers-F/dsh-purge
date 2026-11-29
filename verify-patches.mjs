/* 补丁表完整性自检 —— 不碰宿主，只校验 ALL_PATCHES 的定义结构。
 *
 * 跑法：node verify-patches.mjs   （npm test 会先跑它）
 *
 * 为什么要这一层：补丁是正则驱动的，pattern 写错、replace 漏写、id 撞车，
 * 都不会在加载时报错，只会在 apply 那一刻静默失配。这一层先把结构性错误挡住。
 */
import { ALL_PATCHES } from "./lib/core.js";

const errors = [];
const seen = new Map();

ALL_PATCHES.forEach((p, i) => {
  const tag = `[${i}] id=${p?.id} name=${p?.name || "?"}`;

  if (typeof p?.id !== "number" || !Number.isFinite(p.id) || p.id < 0) errors.push(`${tag}: id 无效`);
  if (seen.has(p?.id)) errors.push(`${tag}: id 与第 ${seen.get(p?.id)} 条重复`);
  else seen.set(p?.id, i);

  if (!p?.name) errors.push(`${tag}: 缺 name`);
  if (!p?.file && !p?.files) errors.push(`${tag}: 缺 file/files`);
  /* 两种写法都支持：
     A) replacements: [{ pattern, replace }]        —— 一条补丁多组替换
     B) patterns: [字符串/正则...] + replace: 字符串  —— 单组替换，多个候选 pattern
     老补丁大量使用 B，别把它判成"结构错误"。 */
  const hasReplacements = Array.isArray(p?.replacements) && p.replacements.length > 0;
  const hasPatterns = Array.isArray(p?.patterns) && p.patterns.length > 0;
  if (!hasReplacements && !hasPatterns) {
    errors.push(`${tag}: 既没有 replacements 也没有 patterns —— 这条补丁不会做任何事`);
  }

  if (hasPatterns) {
    if (typeof p.replace !== "string") errors.push(`${tag}: patterns 形态缺 replace（必须是 string）`);
    p.patterns.forEach((pat, pi) => {
      if (pat === undefined) errors.push(`${tag} patterns[${pi}]: 缺 pattern`);
      else if (!(pat instanceof RegExp) && typeof pat !== "string") {
        errors.push(`${tag} patterns[${pi}]: 必须是 RegExp 或 string`);
      } else if (pat instanceof RegExp && pat.source.trim() === "") {
        errors.push(`${tag} patterns[${pi}]: 空正则会匹配一切`);
      } else if (typeof pat === "string" && pat.trim() === "") {
        errors.push(`${tag} patterns[${pi}]: 空字符串会匹配一切`);
      }
    });
  }

  (Array.isArray(p?.replacements) ? p.replacements : []).forEach((r, ri) => {
    const rt = `${tag} replacement[${ri}]`;
    if (r?.pattern === undefined) errors.push(`${rt}: 缺 pattern`);
    else if (!(r.pattern instanceof RegExp) && typeof r.pattern !== "string") {
      errors.push(`${rt}: pattern 必须是 RegExp 或 string`);
    } else if (r.pattern instanceof RegExp && r.pattern.source.trim() === "") {
      errors.push(`${rt}: pattern 是空正则（会匹配一切）`);
    }
    if (r?.replace === undefined) errors.push(`${rt}: 缺 replace`);
    else if (typeof r.replace !== "string") errors.push(`${rt}: replace 必须是 string`);
  });

  if (Array.isArray(p?.markers) && p.markers.length === 0) {
    errors.push(`${tag}: markers 是空数组（要么别写，要么写内容）`);
  }
});

/* 关键补丁必须存在：缺了就等于注入/设置兼容整条线断了 */
for (const id of [40]) {
  if (!seen.has(id)) errors.push(`关键补丁缺失: id=${id}（COMPLETE_PROMPT_KEEP_INJECT）`);
}

/* 补丁 40 至少要有一条"单行、自包含"的兜底替换，宿主改形状时还能命中 */
const p40 = ALL_PATCHES.find((p) => p?.id === 40);
if (p40) {
  const lineLevel = p40.replacements.some(
    (r) => r.pattern instanceof RegExp && !r.pattern.source.includes("\\n") && !r.pattern.source.includes("waterfall"),
  );
  if (!lineLevel) errors.push("补丁 40: 缺一条单行兜底替换（宿主改 assemble 形状时会整块失配）");
  if (!p40.markers || p40.markers.length === 0) errors.push("补丁 40: 缺 markers —— ensureHostClean 的清洗门禁认这个");
}

console.log(`补丁总数: ${ALL_PATCHES.length}`);
if (errors.length) {
  console.error(`\n发现 ${errors.length} 个结构问题:`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log("补丁表结构自检通过 ✓");
