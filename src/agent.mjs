// src/agent.mjs — Agent 核心：规划 → 调技能 → 记忆 → 组答
// 关键点：模型只负责"理解与措辞"，事实一律来自技能返回值，避免模型编造。

import * as memory from "./memory.mjs";
import * as skills from "./skills.mjs";

export const SYSTEM_PROMPT = `你是运行在用户本机的离线个人助理。
规则：
1) 只能依据 <tools> 中提供的真实执行结果回答，不得编造数字、路径或结论。
2) 若执行结果含 error，必须如实说明失败原因与替代方案。
3) 回答用简体中文，先给结论，再给依据，控制在 120 字以内。
4) 未执行任何技能时，明确说明"未获得工具数据"。`;

/** 规则路由：把自然语言请求映射为确定的技能调用序列（不依赖模型，可测试） */
export function plan(input) {
  const text = String(input || "").trim();
  const steps = [];
  if (!text) return steps;

  const calc = text.match(/(?:算一下|计算|求值|eval)\s*[:：]?\s*([\d\s.+\-*/%()]+)/i);
  if (calc) steps.push({ skill: "calc.eval", args: { expr: calc[1].trim() }, why: "请求中包含算术表达式" });

  const file = text.match(/(?:看看|读一下|分析|摘要|digest)\s*([\w./\\-]+\.\w+)/i);
  if (file) steps.push({ skill: "file.digest", args: { path: file[1].replace(/\\/g, "/") }, why: "请求指向一个工作区文件" });

  const remember = text.match(/(?:记住|记一下|记住：)\s*[：:]?\s*(.+)$/);
  if (remember) {
    const body = remember[1].trim();
    const tags = /偏好|喜欢|习惯/.test(body) ? ["preference"] : /待办|要做|明天/.test(body) ? ["todo"] : ["fact"];
    steps.push({ skill: "memo.add", args: { text: body, tags: tags.join(",") }, why: "用户要求长期记住一条信息" });
  }

  const asksRecall = /(?:之前|上次|还记得|我说过|记忆|回忆)/.test(text);
  if (asksRecall && !remember) {
    steps.push({ skill: "memo.search", args: { query: text, k: 5 }, why: "请求需要检索历史记忆" });
  }

  // 兜底：当没有任何技能被命中，用记忆检索提供上下文依据
  if (!steps.length) {
    steps.push({ skill: "memo.search", args: { query: text, k: 3 }, why: "无明确工具意图，先检索本地记忆作为依据" });
  }
  return steps;
}

function renderToolResults(results) {
  return results
    .map((r, i) => {
      const head = `#${i + 1} ${r.skill} ${r.ok ? "OK" : "ERROR"} (${r.ms}ms)`;
      const body = r.ok ? JSON.stringify(r.output) : r.error;
      return `${head}\n${body}`;
    })
    .join("\n");
}

/** 离线确定性回答：不调用模型，把工具结果整理成中文结论 */
export function composeOffline(input, results, ctx) {
  const lines = [];
  const failed = results.filter((r) => !r.ok);
  const ok = results.filter((r) => r.ok);
  if (ok.length === 1 && ok[0].skill === "calc.eval") {
    lines.push(`计算结果是 ${ok[0].output.value}（表达式 ${ok[0].output.expr}）。`);
  } else if (ok.length === 1 && ok[0].skill === "file.digest") {
    const d = ok[0].output;
    lines.push(`文件 ${d.path} 共 ${d.lines} 行、${d.chars} 字符，最长行 ${d.longestLine.length} 字符。`);
  } else if (ok.length === 1 && ok[0].skill === "memo.add") {
    lines.push(`已记住："${ok[0].output.text}"（标签 ${ok[0].output.tags.join("/") || "无"}）。`);
  } else if (ok.length === 1 && ok[0].skill === "memo.search") {
    const { count, hits } = ok[0].output;
    lines.push(count ? `在本地记忆中找到 ${count} 条相关记录：` : "本地记忆中没有相关记录。");
    for (const h of hits.slice(0, 3)) lines.push(`· [${h.kind}] ${String(h.text).slice(0, 80)}`);
  } else {
    lines.push(`执行了 ${results.length} 个技能，成功 ${ok.length} 个、失败 ${failed.length} 个。`);
    for (const r of ok) lines.push(`· ${r.skill} → ${JSON.stringify(r.output).slice(0, 100)}`);
  }
  if (ctx?.hits?.length) lines.push(`（另检索到 ${ctx.hits.length} 条历史记忆作为上下文）`);
  for (const f of failed) lines.push(`⚠ ${f.skill} 失败：${f.error}`);
  return lines.join("\n");
}

/**
 * 主循环：规划 → 执行 → 记忆 → 组答
 * @param {object} store 记忆库
 * @param {string} input 用户输入
 * @param {{backend:object, maxSteps?:number, useModel?:boolean}} opts
 */
export async function run(store, input, { backend, maxSteps = 3, useModel = true } = {}) {
  const startedAt = Date.now();
  const steps = plan(input).slice(0, maxSteps);
  const results = [];

  for (const step of steps) {
    const t0 = Date.now();
    const r = skills.invoke(store, step.skill, step.args);
    results.push({ ...r, skill: step.skill, why: step.why, ms: Date.now() - t0 });
    memory.recordSkillUse(store, step.skill, r.ok);
  }

  const ctx = memory.buildContext(store, input, { budget: 800, k: 4 });
  let answer;
  let composer = "offline";
  if (useModel && backend && backend.kind !== "offline") {
    try {
      const prompt = [
        `<memory>\n${ctx.text || "(无相关记忆)"}\n</memory>`,
        `<tools>\n${renderToolResults(results)}\n</tools>`,
        `<question>${input}</question>`,
      ].join("\n");
      const out = await backend.chat(
        [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: prompt }],
        { numPredict: 220 }
      );
      const text = String(out?.text ?? out ?? "").trim();
      answer = text || composeOffline(input, results, ctx);
      composer = backend.kind + (backend.model ? ":" + backend.model : "");
    } catch (err) {
      answer = composeOffline(input, results, ctx) + `\n（模型调用失败，已回退离线汇总：${err?.message || err}）`;
      composer = "offline-fallback";
    }
  } else {
    answer = composeOffline(input, results, ctx);
  }

  memory.addTurn(store, { user: input, assistant: answer, skill: steps.map((s) => s.skill).join(",") || null, meta: { composer } });
  return { input, steps, results, answer, composer, ms: Date.now() - startedAt };
}
