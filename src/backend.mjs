// src/backend.mjs — 本地大模型后端：Ollama HTTP 优先，离线确定性回退
// 设计原则：Agent 核心逻辑不依赖任何云端 API；后端可替换、可注入、可离线测试。

export const DEFAULT_ENDPOINT = "http://127.0.0.1:11434";

/** 探测本地 Ollama 服务与可用模型 */
export async function probe(endpoint = DEFAULT_ENDPOINT, timeoutMs = 4000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(new URL("/api/tags", endpoint), { signal: ctl.signal });
    if (!res.ok) return { online: false, reason: `HTTP ${res.status}`, models: [] };
    const body = await res.json();
    const models = (body.models || []).map((m) => m.name).filter(Boolean);
    return { online: true, models, reason: "" };
  } catch (err) {
    return { online: false, reason: err?.name === "AbortError" ? "timeout" : String(err?.message || err), models: [] };
  } finally {
    clearTimeout(timer);
  }
}

/** 选一个可用模型：环境变量优先，否则取本地第一个 */
export function pickModel(models, preferred = process.env.C4D_MODEL) {
  if (preferred && models.includes(preferred)) return preferred;
  return models[0] || null;
}

/**
 * Ollama 对话后端。
 * 注意：本机首次调用需加载模型，实测约 100s（含排队），因此默认超时给到 240s，
 * 并且 Agent 层必须尽量少的调用次数（一次决策 + 一次收口）。
 */
export function ollamaBackend({ endpoint = DEFAULT_ENDPOINT, model, timeoutMs = 240000 } = {}) {
  return {
    kind: "ollama",
    model,
    async chat(messages, { temperature = 0.2, numPredict = 320 } = {}) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const started = Date.now();
      try {
        const res = await fetch(new URL("/api/chat", endpoint), {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: ctl.signal,
          body: JSON.stringify({
            model,
            stream: false,
            options: { temperature, num_predict: numPredict },
            messages,
          }),
        });
        if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
        const body = await res.json();
        return {
          text: body?.message?.content ?? "",
          meta: {
            backend: "ollama",
            model: body.model || model,
            evalCount: body.eval_count ?? null,
            evalMs: Math.round((body.eval_duration || 0) / 1e6),
            wallMs: Date.now() - started,
          },
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * 离线确定性回退后端：不含模型推理，只按关键词/结构给出可预测回答。
 * 用途：无模型环境下的降级可用性证明 + 单元测试的稳定基线。
 */
export function offlineBackend({ name = "offline-rules-v1" } = {}) {
  return {
    kind: "offline",
    model: name,
    async chat(messages) {
      const user = [...messages].reverse().find((m) => m.role === "user")?.content || "";
      const started = Date.now();
      return {
        text: `（离线规则后端，无模型推理）收到：${user.slice(0, 60)}`,
        meta: { backend: "offline", model: name, evalCount: null, evalMs: 0, wallMs: Date.now() - started },
      };
    },
  };
}

/** 统一入口：能连本地模型就用本地模型，否则回退离线后端 */
export async function resolveBackend({ prefer = "auto", endpoint = DEFAULT_ENDPOINT } = {}) {
  if (prefer === "offline") return { backend: offlineBackend(), probe: { online: false, reason: "forced-offline", models: [] } };
  const p = await probe(endpoint);
  if (p.online && p.models.length) {
    const model = pickModel(p.models);
    return { backend: ollamaBackend({ endpoint, model }), probe: { ...p, model } };
  }
  return { backend: offlineBackend(), probe: p };
}
