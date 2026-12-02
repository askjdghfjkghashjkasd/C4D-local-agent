# 运行实录

本文件收录三次真实运行输出（未编辑）。环境：Windows / Node v24.17.0 / Ollama `qwen2.5:3b` @ `http://127.0.0.1:11434`。

## 一、接本地模型：一次真实单轮问答

```
> node src/cli.mjs ask "算一下：(128*3 + 46) / 5" --home .real

> 算一下：(128*3 + 46) / 5
  · 计划：calc.eval（请求中包含算术表达式）
  · 执行：calc.eval OK 2ms {"expr":"(128*3 + 46) / 5","value":86}
  · 组答来源：ollama:qwen2.5:3b，总耗时 265ms

  结论：86。依据：calc.eval OK 结果。
```

要点：`86` 来自技能，模型只把它写成一句话。`组答来源` 显示 `ollama:qwen2.5:3b`，证明这次确实走了本地模型，不是离线替身。

同一个模型首次调用（本机冷启动）耗时约 **100 秒**（含权重加载），之后同进程内为百毫秒级。这就是后端 `timeoutMs` 设为 240000 的原因。

## 二、离线四轮连续演示（4 轮，记忆贯通）

```
> node src/cli.mjs demo --offline --home .demohome

后端：offline / offline-rules-v1

> 记住：我偏好简洁的回答，结论放在最前面。
  · 计划：memo.add（用户要求长期记住一条信息）
  · 执行：memo.add OK 1ms {"saved":"note-mx66g5o6-1","text":"我偏好简洁的回答，结论放在最前面。","tags":["preference"]}
  · 组答来源：offline，总耗时 3ms

  已记住："我偏好简洁的回答，结论放在最前面。"（标签 preference）。

> 算一下：(128*3 + 46) / 5
  · 计划：calc.eval（请求中包含算术表达式）
  · 执行：calc.eval OK 0ms {"expr":"(128*3 + 46) / 5","value":86}
  · 组答来源：offline，总耗时 1ms

  计算结果是 86（表达式 (128*3 + 46) / 5）。

> 看看 README.md，给我一个摘要
  · 计划：file.digest（请求指向一个工作区文件）
  · 执行：file.digest OK 1ms {"path":"README.md","bytes":4954,"lines":95,"chars":2673,"longestLine":{"length":244,...
  · 组答来源：offline，总耗时 2ms

  文件 README.md 共 95 行、2673 字符，最长行 244 字符。
  （另检索到 3 条历史记忆作为上下文）

> 我之前说过我的回答偏好是什么？
  · 计划：memo.search（请求需要检索历史记忆）
  · 执行：memo.search OK 0ms {"count":4,"hits":[...]}

  在本地记忆中找到 4 条相关记录：
  · [turn] Q:记住：我偏好简洁的回答... / A:已记住：...
  · [note] 我偏好简洁的回答，结论放在最前面。
  · [turn] Q:看看 README.md，给我一个摘要 / A:文件 README.md 共 95 行...

记忆统计：{"notes":1,"turns":4,"skills":4,"calls":4}
```

要点：第 1 轮写进去的偏好，第 4 轮能原样检索回来。检索同时覆盖 `notes`（长期事实）和 `turns`（历史对话），所以"我之前说过什么"能命中两种来源。

## 三、体检与失败路径

```
> node src/cli.mjs doctor

后端：offline / offline-rules-v1
探测：HTTP 200（127.0.0.1:11434），可用模型 1 个
记忆：.agent/memory.json（notes 0 / turns 0）
技能：calc.eval、file.digest、memo.add、memo.search
```

Ollama 未启动时不报错，只降级：

```
探测失败：ECONNREFUSED 127.0.0.1:11434 → 已回落离线规则后端
```

技能失败也如实报告，不假装成功：

```
> 看看 not-exist.md
  · 执行：file.digest ERROR 1ms ENOENT: no such file or directory
执行了 1 个技能，成功 0 个、失败 1 个：file.digest（ENOENT ...）
```

## 四、测试

```
> node --test test/agent.test.mjs

✔ calc: 优先级、括号、取模
✔ calc: 非法输入被拒绝，不使用 eval
✔ plan: 五条路由分支
✔ memory: 写入、检索、存取往返
✔ memory: 空查询不返回噪声
✔ skills: memo.add / memo.search / calc.eval 正常路径
✔ skills: 失败被捕获为 error 而不是抛出
✔ skills: file.digest 读真实文件
✔ agent: 离线端到端，答案包含真实计算值
✔ agent: 记忆闭环 —— 先记住，再回忆
✔ agent: 技能失败时如实报告
✔ backend: 模型选择与不可达回退
✔ backend: 离线后端返回可读文本

ℹ tests 13   ℹ pass 13   ℹ fail 0
```

## 复现命令

```bash
node --test test/agent.test.mjs                     # 13 项测试，不需要模型
node src/cli.mjs doctor                             # 看后端与记忆状态
node src/cli.mjs demo --offline                     # 确定性四轮演示
node src/cli.mjs ask "算一下：(128*3 + 46) / 5"     # 接本地模型（首次约 100s）
```
