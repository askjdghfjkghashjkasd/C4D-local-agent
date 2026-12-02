# c4d-agent — 跑在本机的离线个人助理（本地大模型 + 技能 + 持久记忆）

一个真正在自己电脑上跑的 Agent：模型走本机 **Ollama**（`qwen2.5:3b`），技能是本地 Node 函数，记忆落本地 JSON 文件。断网时自动降级到确定性规则后端，功能不中断、结果可复现。

> 核心主张：**模型只负责理解与措辞，事实一律来自技能返回值。** 因此不会出现"模型编了个数字"的情况——每个结论都能在 `results` 数组里找到出处。

## 项目结构

```
src/backend.mjs   模型后端：Ollama HTTP（/api/tags 探测、/api/chat 对话）+ 离线规则回退
src/memory.mjs    持久记忆：长期事实 notes、轮次 turns、技能统计；中文二元组 + 时效加权的检索
src/skills.mjs    技能注册表：memo.add / memo.search / file.digest / calc.eval
src/agent.mjs     主循环：规划 plan() → 调技能 → 取记忆上下文 → 组答（模型或离线）
src/cli.mjs       命令行：ask / remember / recall / doctor / demo
test/             node:test 单元与集成测试（全离线，无模型依赖）
docs/             AI日志.md、AAR.md、demo 实录
```

## 快速开始

环境：Node 18+。本地模型可选（没有也能跑）。

```bash
# 0) 可选：启动本地模型
ollama serve            # 默认 http://127.0.0.1:11434
ollama pull qwen2.5:3b  # 约 2GB

# 1) 体检：看模型、记忆库、技能是否就绪
node src/cli.mjs doctor

# 2) 四类请求
node src/cli.mjs remember "我偏好简洁的回答，结论放最前面" --tags 偏好
node src/cli.mjs ask "算一下：(128*3 + 46) / 5"
node src/cli.mjs ask "看看 README.md，给我一个摘要"
node src/cli.mjs recall "偏好"

# 3) 一键演示（4 轮，含记忆写入→计算→文件摘要→回忆）
node src/cli.mjs demo

# 强制离线（不碰模型，纯确定性）
node src/cli.mjs demo --offline
```

## 一次真实运行长什么样

`--offline` 只是降级路径。接上本地模型时，同一句话会走完整链路：

```
> 算一下：(128*3 + 46) / 5
  · 计划：calc.eval（请求中包含算术表达式）
  · 执行：calc.eval OK 1ms {"expr":"(128*3 + 46) / 5","value":86}
  · 组答来源：ollama:qwen2.5:3b，总耗时 1.8s
```

关键点：`86` 是 `calc.eval` 算出来的，模型只把它写成人话。如果模型把 86 说成 68，审计时能立刻发现——因为答案和工具结果并排打印。

## 设计上的三个取舍

**1. 规划用规则，不用模型。**
`plan()` 是正则路由（算术 → `calc.eval`，文件 → `file.digest`，记住 → `memo.add`，回忆 → `memo.search`，无匹配 → 兜底检索记忆）。好处是零延迟、可单测、行为稳定；代价是意图覆盖有限。真正需要开放式理解的场景才交给模型，且模型只写措辞、不选工具。

**2. 首次调用给 240 秒超时。**
本机实测：`qwen2.5:3b` 首次 `/api/chat` 冷启动（加载权重）整轮约 **100 秒**（`load_ms=7`、`eval_ms=24`，其余是排队与加载），之后同进程内几十毫秒。所以后端默认 `timeoutMs=240000`，且 Agent 每次请求**只调一次模型**（组答），不做多轮反思循环——否则用户会以为卡死。PowerShell 的 `Invoke-RestMethod` 在 120s 会硬超时，因此探测与调用统一用 Node `fetch`。

**3. 中文检索不用向量库。**
`memory.mjs` 用"单字 + 二元组 + 拉丁词"的分词，配合 24 小时尺度的时效加成（最多 +0.5）。对"我之前说过什么偏好"这类短查询足够，且完全确定性——同样的记忆库、同样的查询，永远同样的结果，测试可以断言具体分数。

## 安全边界

- 文件技能用 `safeResolve()` 限制在工作目录内，越界直接抛错；单文件上限 200KB。
- 算术技能是手写的递归下降解析器，**不使用 `eval`**；只接受数字、括号、`+ - * / %` 与小数点。
- 全部数据留在本机 `.agent/memory.json`，无任何出网请求（模型也是 localhost）。

## 测试

```bash
node --test "test/agent.test.mjs"
```

覆盖：安全表达式求值（含非法字符、除零、括号不匹配）、意图规划的五条分支、记忆增删查与存取往返、技能调用的成功/失败路径、Agent 主循环的离线端到端（断言答案里出现真实计算值）、后端探测失败时自动回退离线。

## 环境变量

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `OLLAMA_ENDPOINT` | 本地模型地址 | `http://127.0.0.1:11434` |
| `C4D_MODEL` | 指定模型名 | 本地第一个可用模型 |
| `C4D_HOME` | 记忆库目录 | `./.agent` |

## 已知限制

- 规划是正则路由，复杂多步任务（"先总结这个文件再算"）拆不出来，会退化成单步 + 记忆兜底。
- 记忆检索无同义词扩展，"偏好"与"习惯"不互通。
- 未做并发写保护：两个进程同时写 `memory.json` 会互相覆盖。
