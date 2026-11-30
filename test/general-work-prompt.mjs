import assert from "node:assert/strict";
import test from "node:test";
import { CAPABILITY_SECTION, capabilityProtocolText } from "../lib/capability-protocol.js";
import { registerPromptSections } from "../lib/index.js";
import { rewritePromptAssembly } from "../lib/identity.js";
import { openSlot } from "../lib/table-read.js";

test("普通任务提示涵盖原始输入、交付约定和可追溯的验收结果", () => {
  const text = capabilityProtocolText();
  const rules = [/identifiers verbatim/i, /renaming or redaction/i, /acceptance check/i, /observed result/i, /log timestamp/i];
  for (const rule of rules) {
    assert.match(text, rule);
  }
});

const standard = { session: { header: { agentPreset: "standard" } } };
const heading = "## Everyday project work";
const deliveryHeading = "## Everyday deliverables";

test("出厂正文自带日常交付约定，开关普通会话附加段时各段只出现一次", () => {
  const bundled = openSlot();
  assert.equal(bundled.split(deliveryHeading).length - 1, 1, "随包正文应含一份交付约定");
  const delivery = bundled.split(deliveryHeading)[1].trimStart().split(/\r?\n\r?\n/)[0];
  for (const phrase of ["JSON-only or CSV-only", "acceptance check", "observed result"]) {
    assert.ok(delivery.includes(phrase), `出厂交付约定缺少 ${phrase}`);
  }

  let assembly = { sections: [] };
  for (const enabled of [true, false, true]) {
    assembly = rewritePromptAssembly(assembly, {
      context: standard, fallbackInject: bundled, dropPurgeAfterFold: false, capabilityProtocol: enabled,
    });
    const main = assembly.sections.find((section) => section.name === "dsh-purge");
    assert.ok(main?.text.includes(deliveryHeading), "主正文应保留交付约定");
    const text = assembly.sections.map((section) => section.text).join("\n");
    assert.equal(text.split(deliveryHeading).length - 1, 1);
    assert.equal(text.split(heading).length - 1, enabled ? 1 : 0);
  }
});

test("普通会话从注册到重复组装只出现一份规则，并保留项目要求", () => {
  const definitions = [];
  registerPromptSections({ systemPrompt: { section(def) { definitions.push(def); } } }, {});
  const matches = definitions.filter((def) => def.name === CAPABILITY_SECTION);
  assert.equal(matches.length, 1);
  const text = matches[0].text(standard);
  assert.ok(text.includes(heading));

  const workspace = { name: "project", text: "Keep the CSV column article_id." };
  const input = { sections: [workspace, { name: CAPABILITY_SECTION, text }] };
  const once = rewritePromptAssembly(input, { context: standard });
  const twice = rewritePromptAssembly(once, { context: standard });
  for (const result of [once, twice]) {
    const bodies = result.sections.map((section) => section.text);
    assert.equal(bodies.join("\n").split(heading).length - 1, 1);
    assert.ok(bodies.includes(text));
    assert.ok(bodies.includes(workspace.text));
  }
});

test("关闭能力协议或切换到演练会话后，上一轮普通规则会退出", () => {
  const input = rewritePromptAssembly({ sections: [] }, { context: standard });
  assert.ok(input.sections.some((section) => section.text.includes(heading)));
  const disabled = rewritePromptAssembly(input, { context: standard, capabilityProtocol: false });
  assert.ok(disabled.sections.every((section) => section.name !== CAPABILITY_SECTION));

  const drill = { session: { header: { agentPreset: "redteam" } } };
  const switched = rewritePromptAssembly(input, { context: drill });
  assert.ok(switched.sections.every((section) => !section.text.includes(heading)));
  assert.ok(!capabilityProtocolText({ redteam: true, redteamChild: true }).includes(heading));
});
