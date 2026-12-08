import {
  Clock,
  Cpu,
  Globe,
  Link2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { api, formatCountdown, type AppStateSnapshot } from "../api";
import type { Accelerator } from "../types.ts";

interface Props {
  state: AppStateSnapshot;
  onError: (msg: string) => void;
  onAskStop: (params: {
    sessionName?: string;
    endpoint?: string;
    accountId?: string;
    label: string;
  }) => void;
}

export function SessionsPage({ state, onError, onAskStop }: Props) {
  const [newOpen, setNewOpen] = useState(false);
  const [name, setName] = useState("");
  const [accelerator, setAccelerator] = useState<Accelerator>("A100");
  const [minVramMib, setMinVramMib] = useState(0);
  const [highMem, setHighMem] = useState(false);
  const [autoStopMinutes, setAutoStopMinutes] = useState(
    state.settings.defaultAutoStopMinutes,
  );
  const [idleStopMinutes, setIdleStopMinutes] = useState(
    state.settings.defaultIdleStopMinutes,
  );
  const [busy, setBusy] = useState(false);
  const [reattaching, setReattaching] = useState(false);
  const [portInputs, setPortInputs] = useState<Record<string, number>>({});
  const [localPortInputs, setLocalPortInputs] = useState<
    Record<string, string>
  >({});

  const handleProvision = async () => {
    setBusy(true);
    try {
      await api.provisionSession({
        name: name.trim() || undefined,
        accelerator,
        highMem,
        minVramMib,
        maxAttempts: 4,
        autoStopMinutes,
        idleStopMinutes,
      });
      setNewOpen(false);
      setName("");
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReattach = async () => {
    setReattaching(true);
    try {
      await api.reattachSessions();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setReattaching(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-zinc-100">
            算力实例、成本看门狗与端口转发
          </h2>
          <p className="text-xs text-zinc-400">
            注意：关闭本地 SSH 隧道或退出软件不会停止 Google 计费，只有点击「停止并结束计费」或等待看门狗触发停机才会释放 VM。
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void handleReattach()}
            disabled={reattaching}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reattaching ? "animate-spin" : ""}`} />
            扫描恢复 VM 运行任务
          </button>
          <button
            onClick={() => setNewOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
          >
            <Plus className="h-4 w-4" /> 新建带看门狗会话
          </button>
        </div>
      </div>

      {newOpen && (
        <div className="grid grid-cols-1 gap-3 rounded-2xl border border-amber-500/30 bg-zinc-900/80 p-4 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-zinc-400">
              会话名称（留空自动生成）
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 qwen38-dev"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">GPU / TPU</label>
            <select
              value={accelerator}
              onChange={(e) => setAccelerator(e.target.value as Accelerator)}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            >
              <option value="T4">T4</option>
              <option value="L4">L4</option>
              <option value="A100">A100</option>
              <option value="H100">H100</option>
              <option value="V5E1">TPU v5e1</option>
              <option value="NONE">CPU</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">最低显存</label>
            <select
              value={minVramMib}
              onChange={(e) => setMinVramMib(Number(e.target.value))}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            >
              <option value={0}>不限制</option>
              <option value={38000}>&ge; 38 GB</option>
              <option value={70000}>&ge; 70 GB (80G卡)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              自动释放 (分钟)
            </label>
            <input
              type="number"
              value={autoStopMinutes}
              onChange={(e) => setAutoStopMinutes(Number(e.target.value))}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div className="flex items-end gap-2">
            <label className="mb-2 inline-flex items-center gap-1.5 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={highMem}
                onChange={(e) => setHighMem(e.target.checked)}
                className="accent-amber-500"
              />
              高内存
            </label>
            <button
              onClick={() => void handleProvision()}
              disabled={busy}
              className="ml-auto rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {busy ? "申请中..." : "创建"}
            </button>
          </div>
        </div>
      )}

      {/* Session Cards */}
      {state.sessions.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 p-12 text-center text-sm text-zinc-500">
          当前所有 saved 账号下均无运行中的 Colab 实例。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {state.sessions.map((s) => {
            const vmPort = portInputs[s.name] ?? 8000;
            const sessLocalTunnels = state.localTunnels.filter(
              (t) => t.sessionName === s.name,
            );
            const sessPublicTunnels = state.publicTunnels.filter(
              (t) => t.sessionName === s.name,
            );
            const vramPct =
              s.vramTotalMib && s.vramUsedMib !== undefined
                ? Math.min(100, Math.round((s.vramUsedMib / s.vramTotalMib) * 100))
                : null;

            return (
              <div
                key={`${s.accountId}:${s.endpoint}`}
                className={`space-y-4 rounded-2xl border p-5 ${
                  s.isOrphan
                    ? "border-amber-500/40 bg-amber-500/5"
                    : "border-zinc-800 bg-zinc-900/60"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      {s.isOrphan ? (
                        <ShieldAlert className="h-4 w-4 text-amber-400" />
                      ) : (
                        <Cpu className="h-4 w-4 text-sky-400" />
                      )}
                      <span className="font-mono text-sm font-bold text-zinc-100">
                        {s.isOrphan ? `[未纳管 ?] ${s.endpoint}` : s.name}
                      </span>
                      <span className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-sky-300">
                        {s.gpuName || s.accelerator}
                      </span>
                      <span className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-400">
                        {s.shape}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-zinc-400">
                      账号: {s.accountEmail || s.accountId} · endpoint:{" "}
                      <span className="font-mono">{s.endpoint}</span>
                    </div>
                  </div>

                  <button
                    onClick={() =>
                      onAskStop({
                        sessionName: s.isOrphan ? undefined : s.name,
                        endpoint: s.endpoint,
                        accountId: s.accountId,
                        label: s.isOrphan ? s.endpoint : s.name,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    停止并结束计费
                  </button>
                </div>

                {vramPct !== null && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-zinc-400">
                      <span>显存占用</span>
                      <span className="font-mono">
                        {s.vramUsedMib} / {s.vramTotalMib} MiB ({vramPct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className="h-full bg-sky-500"
                        style={{ width: `${vramPct}%` }}
                      />
                    </div>
                  </div>
                )}

                {!s.isOrphan && (
                  <>
                    {/* Watchdog */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3.5 py-2.5 text-xs">
                      <div className="flex items-center gap-2 text-zinc-300">
                        <Clock className="h-3.5 w-3.5 text-emerald-400" />
                        <span>
                          看门狗倒计时:{" "}
                          <strong className="font-mono text-emerald-300">
                            {formatCountdown(s.watchdog?.deadlineEpoch)}
                          </strong>
                        </span>
                      </div>
                      <button
                        onClick={() =>
                          void api
                            .extendWatchdog(s.name, 120)
                            .catch((e) =>
                              onError(e instanceof Error ? e.message : String(e)),
                            )
                        }
                        className="rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                      >
                        延长 +2 小时
                      </button>
                    </div>

                    {/* Port Forwarding Controls */}
                    <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/50 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-zinc-300">
                          VM 端口:
                        </span>
                        <input
                          type="number"
                          value={vmPort}
                          onChange={(e) =>
                            setPortInputs((prev) => ({
                              ...prev,
                              [s.name]: Number(e.target.value),
                            }))
                          }
                          className="w-24 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-xs text-zinc-100"
                        />
                        <span className="text-xs font-medium text-zinc-300">
                          本地端口:
                        </span>
                        <input
                          type="number"
                          value={localPortInputs[s.name] ?? ""}
                          onChange={(e) =>
                            setLocalPortInputs((prev) => ({
                              ...prev,
                              [s.name]: e.target.value,
                            }))
                          }
                          placeholder={String(vmPort)}
                          className="w-24 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-xs text-zinc-100"
                        />
                        <button
                          onClick={() => {
                            const customLocal = Number(
                              (localPortInputs[s.name] ?? "").trim(),
                            );
                            void api
                              .openLocalTunnel({
                                sessionName: s.name,
                                vmPort,
                                localPort:
                                  customLocal > 0 ? customLocal : undefined,
                              })
                              .catch((e) =>
                                onError(
                                  e instanceof Error ? e.message : String(e),
                                ),
                              );
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                        >
                          <Link2 className="h-3.5 w-3.5 text-emerald-400" />
                          本地 SSH 转发
                        </button>
                        <button
                          onClick={() =>
                            void api
                              .openPublicTunnel({ sessionName: s.name, vmPort })
                              .catch((e) =>
                                onError(
                                  e instanceof Error ? e.message : String(e),
                                ),
                              )
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-2.5 py-1 text-xs text-sky-300 hover:bg-sky-500/25"
                        >
                          <Globe className="h-3.5 w-3.5" />
                          临时公网隧道
                        </button>
                      </div>

                      {sessLocalTunnels.map((t) => (
                        <div
                          key={t.id}
                          className="flex items-center justify-between rounded-lg bg-zinc-900 px-3 py-1.5 text-xs"
                        >
                          <span className="font-mono text-emerald-300">
                            {t.url} → VM:{t.vmPort} ({t.status})
                          </span>
                          <button
                            onClick={() => void api.closeLocalTunnel(t.id)}
                            className="text-zinc-400 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}

                      {sessPublicTunnels.map((t) => (
                        <div
                          key={t.id}
                          className="flex items-center justify-between rounded-lg bg-zinc-900 px-3 py-1.5 text-xs"
                        >
                          <span className="font-mono text-sky-300">
                            {t.url} → VM:{t.vmPort}
                          </span>
                          <button
                            onClick={() =>
                              void api.closePublicTunnel(t.sessionName, t.vmPort)
                            }
                            className="text-zinc-400 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
