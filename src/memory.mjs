// src/memory.mjs — 持久化记忆：轮次记录 + 长期事实 + 关键词/时效检索
// 纯本地 JSON 文件，无数据库依赖；检索算法确定性，可单元测试。

import fs from "node:fs";
import path from "node:path";

const EMPTY = { version: 1, createdAt: null, notes: [], turns: [], skillStats: {} };

export function memoryPath(home = process.env.C4D_HOME || path.join(process.cwd(), ".agent")) {
  return path.join(home, "memory.json");
}

export function load(home) {
  const p = memoryPath(home);
  try {
    const raw = fs.readFileSync(p, "utf8");
    const data = JSON.parse(raw);
    return { ...structuredClone(EMPTY), ...data };
  } catch {
    return { ...structuredClone(EMPTY), createdAt: new Date().toISOString() };
  }
}

export function save(store, home) {
  const p = memoryPath(home);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(store, null, 2), "utf8");
  return p;
}

let seq = 0;
function nextId(prefix) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

/** 长期事实（用户偏好、结论、待办）显式写入 */
export function addNote(store, text, { tags = [], source = "user" } = {}) {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("addNote: text 不能为空");
  const note = { id: nextId("note"), text: clean, tags: normalizeTags(tags), source, ts: new Date().toISOString() };
  store.notes.push(note);
  return note;
}

/** 一轮对话留痕（用于跨会话上下文与审计） */
export function addTurn(store, { user, assistant, skill = null, meta = {} }) {
  const turn = {
    id: nextId("turn"),
    user: String(user || ""),
    assistant: String(assistant || ""),
    skill,
    meta,
    ts: new Date().toISOString(),
  };
  store.turns.push(turn);
  return turn;
}

export function recordSkillUse(store, name, ok = true) {
  const s = store.skillStats[name] || { calls: 0, failures: 0 };
  s.calls += 1;
  if (!ok) s.failures += 1;
  store.skillStats[name] = s;
  return s;
}

export function normalizeTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || "").split(/[,，\s]+/);
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 8);
}

function tokenize(text) {
  const s = String(text || "").toLowerCase();
  const latin = s.match(/[a-z0-9_]+/g) || [];
  const cjk = s.match(/[\u4e00-\u9fff]/g) || [];
  const bigrams = [];
  const cjkRun = s.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRun) {
    for (let i = 0; i < run.length - 1; i++) bigrams.push(run.slice(i, i + 2));
  }
  return new Set([...latin, ...cjk, ...bigrams]);
}

export function scoreEntry(queryTokens, entry) {
  const text = `${entry.text || entry.user || ""} ${entry.assistant || ""} ${(entry.tags || []).join(" ")}`;
  const tokens = tokenize(text);
  let score = 0;
  for (const q of queryTokens) if (tokens.has(q)) score += 1;
  if (!score) return 0;
  // 时效加成：越新越高，最多 +0.5，保证同等相关性时新事实优先
  const ageH = (Date.now() - Date.parse(entry.ts || 0)) / 3600000;
  return score + 0.5 / (1 + Math.max(0, ageH) / 24);
}

/**
 * 检索：notes 与 turns 统一打分，返回前 k 条。
 * kind 可限定 "note" | "turn"。
 */
export function search(store, query, { k = 5, kind = "all" } = {}) {
  const queryTokens = tokenize(query);
  if (!queryTokens.size) return [];
  const pool = [];
  if (kind !== "turn") pool.push(...(store.notes || []).map((n) => ({ ...n, kind: "note" })));
  if (kind !== "note") pool.push(...(store.turns || []).map((t) => ({ ...t, kind: "turn" })));
  return pool
    .map((entry) => ({ entry, score: scoreEntry(queryTokens, entry) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || Date.parse(b.entry.ts) - Date.parse(a.entry.ts))
    .slice(0, k);
}

/** 供 prompt 使用的紧凑上下文（受字符预算约束） */
export function buildContext(store, query, { budget = 900, k = 4 } = {}) {
  const hits = search(store, query, { k });
  const lines = [];
  let used = 0;
  for (const { entry } of hits) {
    const body = entry.kind === "turn" ? `Q: ${entry.user}\nA: ${entry.assistant}` : entry.text;
    const line = `- [${entry.kind}${entry.ts ? " " + entry.ts.slice(0, 10) : ""}] ${body}`.replace(/\s+/g, " ").trim();
    if (used + line.length > budget) break;
    lines.push(line);
    used += line.length;
  }
  return { hits, text: lines.join("\n") };
}

export function stats(store) {
  return {
    notes: (store.notes || []).length,
    turns: (store.turns || []).length,
    skills: Object.keys(store.skillStats || {}).length,
    calls: Object.values(store.skillStats || {}).reduce((a, s) => a + s.calls, 0),
  };
}
