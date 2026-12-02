# SKILL: 本机离线个人助理（c4d-agent）

## 是什么

一个跑在用户自己电脑上的 Agent 技能包。它把三件事拼在一起：**本机大模型（Ollama）负责措辞、本地 Node 函数负责事实、本地 JSON 负责记忆**。没有网络也能工作（自动降级到确定性规则后端）。

适用于：不能把数据发到云上的场景（个人笔记、内部文件摘要、离线环境），以及需要"答案可追溯"的场景——每个数字、每个文件信息都来自某次技能调用的返回值，而不是模型生成的。

## 何时触发

| 用户意图 | 路由到 | 说明 |
| --- | --- | --- |
| "算一下 / 等于多少" + 含运算符 | `calc.eval` | 递归下降解析，不用 `eval` |
| "看看 / 摘要 XX 文件" | `file.digest` | 限工作目录内，≤200KB |
| "记住 / 以后都" | `memo.add` | 写入长期事实 |
| "我之前说过 / 你还记得" | `memo.search` | 中文二元组 + 时效加权 |
| 其他 | `memo.search` | 兜底检索，无命中则诚实说明 |

## 怎么用

```bash
node src/cli.mjs doctor                       # 体检：后端 / 模型 / 记忆库 / 技能
node src/cli.mjs ask "算一下：(128*3+46)/5"   # 单轮问答
node src/cli.mjs remember "我偏好短回答" --tags 偏好
node src/cli.mjs recall "偏好"
node src/cli.mjs demo                         # 4 轮连续演示
node src/cli.mjs demo --offline               # 强制离线，确定性输出
```

全局参数：`--json` 输出结构化结果（便于接别的程序）、`--home <dir>` 指定记忆库、`--offline` 不碰模型。

## 执行契约（写代码时必须守住）

1. **先规划再动手。** `plan(input)` 返回 `[{skill, args, why}]`，一次请求最多一条计划。不做多步推理链——那是本地小模型的幻觉高发区。
2. **技能失败不掩盖。** `invoke()` 永远返回 `{ok, output|error}`，不抛异常给上游。组答时必须把 `error` 原样告知用户。
3. **事实只从 `results` 来。** `SYSTEM_PROMPT` 明确禁止补全未出现在工具结果里的数字、文件名、路径。宁可说"工具失败了"，也不猜。
4. **每次请求只调一次模型。** 冷启动约 100 秒（`qwen2.5:3b` 加载权重），多轮反思会让用户以为卡死。超时设 240s。
5. **记忆读写分离。** 每轮结束 `addTurn` 记录输入/计划/答案，技能调用次数累计到 `skillStats`，供 `stats()` 展示使用画像。

## 输出形态

人类可读（默认）：

```
> 算一下：(128*3 + 46) / 5
  · 计划：calc.eval（请求中包含算术表达式）
  · 执行：calc.eval OK 1ms {"expr":"(128*3 + 46) / 5","value":86}
  · 组答来源：offline，总耗时 4ms
计算结果是 86。
```

结构化（`--json`）：`{input, steps, results, answer, composer, ms}`，`composer` 标明答案由 `ollama:qwen2.5:3b` 还是 `offline` 生成——这是审计的关键字段。

## 边界与失败模式

- **安全**：`file.digest` 经 `safeResolve()` 限制在 `process.cwd()` 内，越界直接拒绝；算术只接受 `0-9 . + - * / % ( )`。
- **后端不可达**：`resolveBackend()` 探测 `/api/tags`，失败即回落 `offlineBackend`，并在 `doctor` 中说明原因（`no-ollama` / `timeout` / `http-500`）。
- **模型说错话**：答案与 `results` 并排打印，人工一眼可核。这是设计选择——不追求"看起来流畅"，追求"错了能立刻看出来"。
- **并发写**：两个进程同时写 `memory.json` 会互相覆盖，未做锁。生产化需要文件锁或 SQLite。
- **规划覆盖有限**：正则路由不识复合意图（"先总结这个文件再算一下"只会命中一条）。扩展点在 `agent.plan()`。

## 验证

```bash
node --test test/agent.test.mjs     # 13 项，全离线，不依赖模型
```

覆盖：表达式安全性与错误类型、五条路由分支、记忆往返与空查询、技能成功/失败路径、离线端到端（断言答案含真实计算值）、后端探测失败自动回退。
