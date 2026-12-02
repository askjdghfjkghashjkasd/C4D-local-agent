# Agent 技能（C4D 本地大模型 Agent 技能）

## 技能定义
- 技能入口与调用规范：`SKILL.md`
- 运行形态：本地离线优先（无网络依赖），支持记忆持久化

## 实现文件
- `src/agent.mjs`：Agent 主循环（解析意图 → 选技能 → 执行 → 记录）
- `src/skills.mjs`：技能注册表与调用分发
- `src/memory.mjs`：本地记忆读写（JSON 落盘）
- `src/backend.mjs`：模型/后端适配层
- `src/cli.mjs`：命令行入口

## 演示证据
- `docs/demo.md`：演示脚本说明
- `docs/_demo-offline.txt`：离线运行实录
- `docs/_real-run.txt`：真实运行实录

## 用法
```bash
node src/cli.mjs
node --test test/agent.test.mjs
```
