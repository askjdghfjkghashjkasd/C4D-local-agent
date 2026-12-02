// test/agent.test.mjs — 全离线测试，不依赖本地模型
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as memory from "../src/memory.mjs";
import * as skills from "../src/skills.mjs";
import * as agent from "../src/agent.mjs";
import { evalArithmetic } from "../src/skills.mjs";
import { offlineBackend, resolveBackend, pickModel, probe } from "../src/backend.mjs";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "c4d-test-"));
}

test("calc: 优先级、括号、取模", () => {
  assert.equal(evalArithmetic("1+2*3"), 7);
  assert.equal(evalArithmetic("(1+2)*3"), 9);
  assert.equal(evalArithmetic("(128*3 + 46) / 5"), 86);
  assert.equal(evalArithmetic("10%4"), 2);
  assert.equal(evalArithmetic("-3+1"), -2);
});

test("calc: 非法输入被拒绝，不使用 eval", () => {
  assert.throws(() => evalArithmetic("process.exit(1)"), /非法字符/);
  assert.throws(() => evalArithmetic("1/0"), /除以零/);
  assert.throws(() => evalArithmetic("(1+2"), /缺少右括号/);
  assert.throws(() => evalArithmetic("1+2)"), /未解析/);
  assert.throws(() => evalArithmetic(""), /表达式为空/);
});

test("plan: 五条路由分支", () => {
  assert.equal(agent.plan("算一下：1+1")[0].skill, "calc.eval");
  assert.equal(agent.plan("看看 README.md")[0].skill, "file.digest");
  assert.equal(agent.plan("记住：我偏好短回答")[0].skill, "memo.add");
  assert.equal(agent.plan("我之前说过什么？")[0].skill, "memo.search");
  assert.equal(agent.plan("今天天气不错")[0].skill, "memo.search");
  assert.deepEqual(agent.plan("   "), []);
});

test("memory: 写入、检索、存取往返", () => {
  const home = tmpHome();
  const store = memory.load(home);
  memory.addNote(store, "我偏好简洁的回答，结论放最前面", { tags: ["偏好"] });
  memory.addNote(store, "明天要交 C4D 的 AAR", { tags: ["待办"] });

  const hits = memory.search(store, "回答偏好", { k: 3 });
  assert.ok(hits.length >= 1);
  assert.match(hits[0].entry.text, /偏好简洁/);

  memory.save(store, home);
  const reloaded = memory.load(home);
  assert.equal(reloaded.notes.length, 2);
  assert.deepEqual(reloaded.notes[0].tags, ["偏好"]);
  assert.equal(memory.stats(reloaded).notes, 2);
});

test("memory: 空查询不返回噪声", () => {
  const store = memory.load(tmpHome());
  memory.addNote(store, "任意内容");
  assert.deepEqual(memory.search(store, "", { k: 5 }), []);
});

test("skills: memo.add / memo.search / calc.eval 正常路径", () => {
  const store = memory.load(tmpHome());
  const add = skills.invoke(store, "memo.add", { text: "项目用 Node ESM", tags: "fact" });
  assert.equal(add.ok, true);
  assert.equal(add.output.tags[0], "fact");

  const find = skills.invoke(store, "memo.search", { query: "Node", k: 3 });
  assert.equal(find.ok, true);
  assert.equal(find.output.count, 1);

  const calc = skills.invoke(store, "calc.eval", { expr: "2*(3+4)" });
  assert.equal(calc.output.value, 14);
});

test("skills: 失败被捕获为 error 而不是抛出", () => {
  const store = memory.load(tmpHome());
  const unknown = skills.invoke(store, "nope.skill", {});
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /未注册/);

  const empty = skills.invoke(store, "memo.add", { text: "" });
  assert.equal(empty.ok, false);

  const traversal = skills.invoke(store, "file.digest", { path: "../../../windows/win.ini" });
  assert.equal(traversal.ok, false);
});

test("skills: file.digest 读真实文件", () => {
  const store = memory.load(tmpHome());
  const res = skills.invoke(store, "file.digest", { path: "README.md", preview: 3 });
  assert.equal(res.ok, true);
  assert.ok(res.output.lines > 10);
  assert.equal(res.output.preview.length, 3);
  assert.ok(res.output.longestLine.length > 0);
});

test("agent: 离线端到端，答案包含真实计算值", async () => {
  const home = tmpHome();
  const store = memory.load(home);
  const r = await agent.run(store, "算一下：(128*3 + 46) / 5", { backend: offlineBackend() });

  assert.equal(r.results[0].skill, "calc.eval");
  assert.equal(r.results[0].ok, true);
  assert.equal(r.steps.length, 1);
  assert.match(r.answer, /86/);
  assert.equal(r.composer, "offline");
  assert.equal(store.turns.length, 1);
  assert.equal(store.skillStats["calc.eval"].calls, 1);
});

test("agent: 记忆闭环 —— 先记住，再回忆", async () => {
  const home = tmpHome();
  const store = memory.load(home);
  const backend = offlineBackend();

  await agent.run(store, "记住：我习惯先看结论再看细节", { backend });
  const r2 = await agent.run(store, "我之前说过我的习惯吗", { backend });

  assert.equal(r2.results[0].skill, "memo.search");
  assert.match(r2.answer, /找到|条/);
  assert.equal(store.notes.length, 1);
  assert.equal(store.turns.length, 2);
});

test("agent: 技能失败时如实报告", async () => {
  const store = memory.load(tmpHome());
  const r = await agent.run(store, "看看 not-exist.md", { backend: offlineBackend() });
  assert.equal(r.results[0].ok, false);
  assert.match(r.answer, /失败/);
  assert.equal(memory.stats(store).calls, 1);
});

test("backend: 模型选择与不可达回退", async () => {
  assert.equal(pickModel(["a", "b"], "b"), "b");
  assert.equal(pickModel(["a", "b"], "zzz"), "a");
  assert.equal(pickModel([], "x"), null);

  const dead = await probe("http://127.0.0.1:1", 300);
  assert.equal(dead.online, false);

  const settled = await resolveBackend({ endpoint: "http://127.0.0.1:1" });
  assert.equal(settled.backend.kind, "offline");
  assert.ok(settled.probe.reason);
});

test("backend: 离线后端返回可读文本", async () => {
  const b = offlineBackend();
  const out = await b.chat([{ role: "user", content: "你好" }]);
  assert.match(out.text, /离线规则后端/);
  assert.equal(out.meta.backend, "offline");
});
