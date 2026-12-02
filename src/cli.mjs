#!/usr/bin/env node
// src/cli.mjs — 命令行入口：ask / remember / recall / demo / doctor
import path from "node:path";
import * as memory from "./memory.mjs";
import * as skills from "./skills.mjs";
import * as agent from "./agent.mjs";
import { resolveBackend, probe, DEFAULT_ENDPOINT } from "./backend.mjs";

function parse(argv) {
  const args = argv.slice(2);
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--offline") flags.offline = true;
    else if (a === "--json") flags.json = true;
    else if (a === "--home") flags.home = path.resolve(args[++i]);
    else if (a === "--tags") flags.tags = args[++i];
    else rest.push(a);
  }
  return { cmd: rest[0] || "help", text: rest.slice(1).join(" "), flags };
}

function printResult(r) {
  console.log("");
  console.log(`> ${r.input}`);
  for (const s of r.steps) console.log(`  · 计划：${s.skill}（${s.why}）`);
  for (const res of r.results) {
    console.log(`  · 执行：${res.skill} ${res.ok ? "OK" : "ERROR"} ${res.ms}ms ${res.ok ? JSON.stringify(res.output).slice(0, 120) : res.error}`);
  }
  console.log(`  · 组答来源：${r.composer}，总耗时 ${r.ms}ms`);
  console.log("");
  console.log(r.answer.split("\n").map((l) => "  " + l).join("\n"));
}

async function main() {
  const { cmd, text, flags } = parse(process.argv);
  const home = flags.home || process.env.C4D_HOME || path.join(process.cwd(), ".agent");
  const store = memory.load(home);

  if (cmd === "help" || cmd === "h" || cmd === "--help") {
    console.log(`c4d-agent — 本地大模型驱动的离线 Agent

用法：
  node src/cli.mjs ask "<请求>" [--offline] [--json] [--home <dir>]
  node src/cli.mjs remember "<内容>" [--tags 偏好,待办]
  node src/cli.mjs recall "<关键词>"
  node src/cli.mjs doctor
  node src/cli.mjs demo

环境变量：
  C4D_HOME        记忆库目录（默认 ./.agent）
  OLLAMA_ENDPOINT 本地模型地址（默认 http://127.0.0.1:11434）
  OLLAMA_MODEL    模型名（默认 qwen2.5:3b）`);
    return;
  }

  if (cmd === "remember") {
    if (!text) throw new Error("用法：remember \"<内容>\"");
    const note = memory.addNote(store, text, { tags: flags.tags || [] });
    memory.save(store, home);
    console.log(`已写入记忆 ${note.id}：${note.text}（标签 ${note.tags.join("/") || "无"}）`);
    return;
  }

  if (cmd === "recall") {
    const hits = memory.search(store, text || "", { k: 10 });
    console.log(hits.length ? `命中 ${hits.length} 条：` : "没有匹配记录。");
    for (const { entry, score } of hits) {
      console.log(`  [${entry.kind} ${score.toFixed(2)}] ${entry.ts.slice(0, 19)} ${(entry.text || `Q:${entry.user} A:${entry.assistant}`).slice(0, 100)}`);
    }
    return;
  }

  if (cmd === "doctor") {
    const p = await probe();
    console.log(`记忆库：${memory.memoryPath(home)}`);
    console.log(`记忆统计：${JSON.stringify(memory.stats(store))}`);
    console.log(`本地模型：${p.online ? `可用（${DEFAULT_ENDPOINT}，模型 ${p.models.join(", ")}）` : `不可用（${p.reason || DEFAULT_ENDPOINT}）`}`);
    console.log(`已注册技能：${skills.list().map((s) => s.name).join(", ")}`);
    return;
  }

  if (cmd === "demo") {
    const settled = await resolveBackend(flags.offline ? { prefer: "offline" } : {});
    const backend = settled.backend;
    console.log(`后端：${backend.kind}${backend.model ? " / " + backend.model : ""}`);
    const script = [
      "记住：我偏好简洁的回答，结论放在最前面。",
      "算一下：(128*3 + 46) / 5",
      "看看 README.md，给我一个摘要",
      "我之前说过我的回答偏好是什么？",
    ];
    for (const q of script) {
      const r = await agent.run(store, q, { backend });
      memory.save(store, home);
      printResult(r);
    }
    console.log(`\n记忆统计：${JSON.stringify(memory.stats(store))}`);
    return;
  }

  if (cmd === "ask") {
    if (!text) throw new Error("用法：ask \"<请求>\"");
    const { backend } = await resolveBackend(flags.offline ? { prefer: "offline" } : {});
    const r = await agent.run(store, text, { backend });
    memory.save(store, home);
    if (flags.json) console.log(JSON.stringify(r, null, 2));
    else printResult(r);
    return;
  }

  throw new Error(`未知子命令：${cmd}`);
}

main().catch((err) => {
  console.error("失败：" + (err?.message || err));
  process.exitCode = 1;
});
