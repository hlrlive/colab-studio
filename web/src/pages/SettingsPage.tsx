import { Save, ShieldCheck, Sliders } from "lucide-react";
import { useState } from "react";
import { api, type AppSettings, type AppStateSnapshot } from "../api";

interface Props {
  state: AppStateSnapshot;
  onError: (msg: string) => void;
}

export function SettingsPage({ state, onError }: Props) {
  const [form, setForm] = useState<AppSettings>(state.settings);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateSettings(form);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-5">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-bold text-zinc-100">
                成本看门狗与安全限制默认值
              </h2>
              <p className="text-xs text-zinc-400">
                所有新启动的会话都会自动应用以下看门狗保护，即使关闭本软件或电脑休眠，VM 依然会在到期时自动释放。
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-zinc-300">
              默认最长运行时间 (分钟, 0=不限)
            </label>
            <input
              type="number"
              value={form.defaultAutoStopMinutes}
              onChange={(e) =>
                setForm({
                  ...form,
                  defaultAutoStopMinutes: Number(e.target.value),
                })
              }
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-300">
              默认无请求/无 GPU 负载自动停机 (分钟)
            </label>
            <input
              type="number"
              value={form.defaultIdleStopMinutes}
              onChange={(e) =>
                setForm({
                  ...form,
                  defaultIdleStopMinutes: Number(e.target.value),
                })
              }
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-300">
              单会话消费警戒上限 (Compute Units)
            </label>
            <input
              type="number"
              value={form.spendCapCu}
              onChange={(e) =>
                setForm({ ...form, spendCapCu: Number(e.target.value) })
              }
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-300">
              账号剩余算力告警底线 (Compute Units)
            </label>
            <input
              type="number"
              value={form.balanceFloorCu}
              onChange={(e) =>
                setForm({ ...form, balanceFloorCu: Number(e.target.value) })
              }
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-5">
        <div className="flex items-center gap-2 border-b border-zinc-800 pb-3">
          <Sliders className="h-5 w-5 text-amber-400" />
          <div>
            <h2 className="text-base font-bold text-zinc-100">
              Official Colab API / MCP 传输与网络设置
            </h2>
            <p className="text-xs text-zinc-400">
              支持自动在 Official Colab Hosted MCP (`colaboratory.googleapis.com/mcp`) 与 `colab exec` 之间协同切换，并支持 Hugging Face 镜像自动回退。
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-zinc-300">
              远程代码执行传输通道
            </label>
            <select
              value={form.executionTransport}
              onChange={(e) =>
                setForm({
                  ...form,
                  executionTransport: e.target.value as AppSettings["executionTransport"],
                })
              }
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            >
              <option value="auto">Auto（Official API 就绪时优先 Hosted MCP）</option>
              <option value="colab-cli">仅使用 google-colab-cli exec</option>
              <option value="colab-mcp">强制使用 Official Hosted MCP</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-300">
              本机检索 Hugging Face 源站偏好
            </label>
            <select
              value={form.hfEndpoint}
              onChange={(e) =>
                setForm({
                  ...form,
                  hfEndpoint: e.target.value as AppSettings["hfEndpoint"],
                })
              }
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            >
              <option value="auto">Auto（主站超时 5s 自动切 hf-mirror.com）</option>
              <option value="huggingface">仅 huggingface.co</option>
              <option value="hf-mirror">优先 hf-mirror.com 国内镜像</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-zinc-300">
              网络代理 (auto 自动读取系统代理 · none 强制直连 · 或填写 http://127.0.0.1:端口)
            </label>
            <input
              value={form.proxyUrl}
              onChange={(e) => setForm({ ...form, proxyUrl: e.target.value })}
              placeholder="auto"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-zinc-300">
              自定义 GCP OAuth Client JSON 路径（可选，用于启用自己项目的 Colab API 配额）
            </label>
            <input
              value={form.oauthClientPath}
              onChange={(e) =>
                setForm({ ...form, oauthClientPath: e.target.value })
              }
              placeholder="~/.colab-cli-oauth-config.json（留空使用 CLI 默认配置）"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-zinc-300">
              隧道监听绑定 IP（支持 127.0.0.1 · 指定局域网 IP · 0.0.0.0；环境变量 COLAB_STUDIO_TUNNEL_BIND_HOST 兜底，settings.json 优先）
            </label>
            <input
              value={form.tunnelBindHost ?? "127.0.0.1"}
              onChange={(e) =>
                setForm({ ...form, tunnelBindHost: e.target.value })
              }
              placeholder="127.0.0.1 或 0.0.0.0"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-zinc-300">
              允许访问的来源 IP / CIDR 白名单（逗号分隔，如 127.0.0.1/32, 10.0.0.0/8, 192.168.1.50；留空不限制，环境变量 COLAB_STUDIO_ALLOWED_CLIENT_CIDRS 兜底）
            </label>
            <input
              value={form.allowedClientCidrs ?? ""}
              onChange={(e) =>
                setForm({ ...form, allowedClientCidrs: e.target.value })
              }
              placeholder="留空不限制，或填写 10.0.0.0/8, 192.168.0.0/16"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 sm:col-span-2">
            <input
              type="checkbox"
              checked={form.autoForwardPorts}
              onChange={(e) =>
                setForm({ ...form, autoForwardPorts: e.target.checked })
              }
              className="accent-amber-500"
            />
            模型或插件部署就绪后，自动建立 SSH 本地端口转发（容器外部亦可通过 /proxy/&lt;tunnelId&gt;/v1 访问）
          </label>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          {savedToast && (
            <span className="text-xs text-emerald-400">设置已保存 ✓</span>
          )}
          <button
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? "保存中..." : "保存设置"}
          </button>
        </div>
      </div>
    </div>
  );
}
