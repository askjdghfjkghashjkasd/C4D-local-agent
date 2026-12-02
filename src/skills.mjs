// src/skills.mjs — 技能注册表：名称 / 描述 / 参数 schema / 执行函数
// 技能是 Agent 与真实世界交互的唯一出口，全部纯本地、可单独测试。

import fs from "node:fs";
import path from "node:path";
import * as memory from "./memory.mjs";

const ROOT = process.cwd();

function safeResolve(rel) {
  const abs = path.resolve(ROOT, rel);
  if (!abs.startsWith(path.resolve(ROOT))) throw new Error("拒绝访问工作区之外的路径：" + rel);
  return abs;
}

// 安全四则运算：只允许数字、括号、加减乘除取模、空格与小数点
export function evalArithmetic(expr) {
  const raw = String(expr || "").trim();
  const src = raw.replace(/\s+/g, "");
  if (!src) throw new Error("表达式为空");
  if (!/^[\d\s.+\-*/%()]+$/.test(src)) throw new Error("表达式含非法字符");
  if (src.length > 120) throw new Error("表达式过长");
  // 用受限递归下降替代 eval，避免任意代码执行
  let pos = 0;
  const peek = () => src[pos];
  const eat = (ch) => { if (src[pos] === ch) { pos++; return true; } return false; };
  const num = () => {
    const start = pos;
    while (/[\d.]/.test(peek() || "")) pos++;
    if (start === pos) throw new Error("期望数字，位置 " + pos);
    return Number(src.slice(start, pos));
  };
  const factor = () => {
    if (eat("(")) { const v = exprRule(); if (!eat(")")) throw new Error("缺少右括号"); return v; }
    if (eat("-")) return -factor();
    if (eat("+")) return factor();
    return num();
  };
  const term = () => {
    let v = factor();
    for (;;) {
      if (eat("*")) v *= factor();
      else if (eat("/")) { const d = factor(); if (d === 0) throw new Error("除以零"); v /= d; }
      else if (eat("%")) { const d = factor(); if (d === 0) throw new Error("取模零"); v %= d; }
      else return v;
    }
  };
  function exprRule() {
    let v = term();
    for (;;) {
      if (eat("+")) v += term();
      else if (eat("-")) v -= term();
      else return v;
    }
  }
  const result = exprRule();
  if (pos !== src.length) throw new Error("表达式含未解析部分，位置 " + pos);
  return result;
}

/** 文件摘要：行数 / 字符 / 最长行 / 前若干行预览，不读取超出工作区的路径 */
export function digestFile(rel, { preview = 5, maxBytes = 200000 } = {}) {
  const abs = safeResolve(rel);
  const st = fs.statSync(abs);
  if (st.size > maxBytes) throw new Error(`文件过大（${st.size} 字节 > ${maxBytes}）`);
  const text = fs.readFileSync(abs, "utf8");
  const lines = text.split(/\r?\n/);
  const longest = lines.reduce((a, l) => (l.length > a.length ? l : a), "");
  return {
    path: rel,
    bytes: st.size,
    lines: lines.length,
    chars: text.length,
    longestLine: { length: longest.length, text: longest.slice(0, 80) },
    preview: lines.slice(0, preview),
  };
}

const registry = new Map();

export function register(skill) {
  for (const key of ["name", "desc", "run"]) if (!skill[key]) throw new Error("技能缺少字段：" + key);
  registry.set(skill.name, { args: {}, ...skill });
  return skill.name;
}

export function list() {
  return [...registry.values()].map((s) => ({ name: s.name, desc: s.desc, args: Object.keys(s.args) }));
}

export function get(name) {
  return registry.get(name) || null;
}

/** 执行技能，统一返回 { ok, output?, error? }，绝不抛出到 Agent 循环 */
export function invoke(store, name, args = {}) {
  const skill = registry.get(name);
  if (!skill) return { ok: false, error: `未注册的技能：${name}` };
  try {
    const output = skill.run(args, { store, memory });
    return { ok: true, output };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

// ---------- 内置技能 ----------

register({
  name: "memo.add",
  desc: "把一条长期事实/偏好/待办写入持久记忆",
  args: { text: "要记住的内容", tags: "逗号分隔的标签（可选）" },
  run: ({ text, tags }, { store }) => {
    const note = memory.addNote(store, text, { tags });
    return { saved: note.id, text: note.text, tags: note.tags };
  },
});

register({
  name: "memo.search",
  desc: "在持久记忆中检索相关事实与历史轮次",
  args: { query: "关键词或问句", k: "返回条数，默认 5" },
  run: ({ query, k }, { store }) => {
    const hits = memory.search(store, query, { k: Number(k) || 5 });
    return {
      count: hits.length,
      hits: hits.map(({ entry, score }) => ({
        kind: entry.kind,
        score: Number(score.toFixed(2)),
        text: entry.kind === "note" ? entry.text : `Q:${entry.user} / A:${entry.assistant}`,
        ts: entry.ts,
      })),
    };
  },
});

register({
  name: "file.digest",
  desc: "读取工作区内文本文件并给出结构摘要（行数/字符/最长行/预览）",
  args: { path: "相对工作区的文件路径", preview: "预览行数，默认 5" },
  run: ({ path: rel, preview }) => digestFile(rel, { preview: Number(preview) || 5 }),
});

register({
  name: "calc.eval",
  desc: "计算四则表达式（仅数字、括号与 + - * / %），不使用 eval",
  args: { expr: "例如 (12+3)*4/5" },
  run: ({ expr }) => ({ expr, value: evalArithmetic(expr) }),
});

export { registry };
