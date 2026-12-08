import {
  CheckCircle2,
  ExternalLink,
  FolderPlus,
  Globe,
  Link2,
  Loader2,
  Play,
  Rocket,
  Search,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  api,
  pickText,
  type AppStateSnapshot,
  type HfRepoInspection,
  type PluginManifest,
  type PluginRun,
} from "../api";
import { ClientSnippets } from "../components/ClientSnippets";
import { QuantMatrix } from "../components/QuantMatrix";
import type { Accelerator } from "../types.ts";

interface Props {
  state: AppStateSnapshot;
  localMcpUrl: string;
  onNavigatePlayground: (runId: string) => void;
  onNavigateAccounts: () => void;
  onError: (msg: string) => void;
}

export function DeployPage({
  state,
  localMcpUrl,
  onNavigatePlayground,
  onNavigateAccounts,
  onError,
}: Props) {
  const lang = state.settings.language;
  const [selectedPluginId, setSelectedPluginId] = useState<string>("llama-cpp");
  const plugin: PluginManifest | undefined =
    state.plugins.find((p) => p.id === selectedPluginId) || state.plugins[0];

  const [inputs, setInputs] = useState<Record<string, string | number | boolean>>({});
  const [sessionMode, setSessionMode] = useState<"new" | "existing">("new");
  const [existingSession, setExistingSession] = useState<string>("");
  const [accelerator, setAccelerator] = useState<Accelerator>("A100");
  const [minVramMib, setMinVramMib] = useState<number>(0);
  const [highMem, setHighMem] = useState<boolean>(false);
  const [autoStopMinutes, setAutoStopMinutes] = useState<number>(
    state.settings.defaultAutoStopMinutes,
  );
  const [idleStopMinutes, setIdleStopMinutes] = useState<number>(
    state.settings.defaultIdleStopMinutes,
  );
  const [autoForwardLocal, setAutoForwardLocal] = useState<boolean>(true);
  const [openPublicTunnel, setOpenPublicTunnel] = useState<boolean>(false);

  const [hfInspection, setHfInspection] = useState<HfRepoInspection | null>(null);
  const [hfLoading, setHfLoading] = useState(false);
  const [hfError, setHfError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<
    Array<{ id: string; downloads: number; likes: number }>
  >([]);

  const [submitting, setSubmitting] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(
    state.runs[state.runs.length - 1]?.runId ?? null,
  );
  const [importOpen, setImportOpen] = useState(false);
  const [importPath, setImportPath] = useState("");
  const [snippetRun, setSnippetRun] = useState<PluginRun | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  type DeployProfile = {
    id: string;
    name: string;
    category: string;
    pluginId: string;
    accelerator: string;
    inputs: Record<string, string | number | boolean>;
  };
  const [profiles, setProfiles] = useState<DeployProfile[]>([]);
  const [profileCat, setProfileCat] = useState<string>("all");
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [showProfileDetails, setShowProfileDetails] = useState<boolean>(false);
  const [hostWorkflows, setHostWorkflows] = useState<string[]>([]);
  const [wfSyncBusy, setWfSyncBusy] = useState<boolean>(false);
  const [wfSyncMsg, setWfSyncMsg] = useState<string>("");
  const pendingProfileRef = useRef<DeployProfile | null>(null);

  useEffect(() => {
    void api
      .listProfiles()
      .then((res) => setProfiles(res.profiles || []))
      .catch(() => {});
    void api
      .listWorkflows()
      .then((res) => setHostWorkflows(res.workflows || []))
      .catch(() => {});
  }, []);

  const handlePullWorkflows = async () => {
    setWfSyncBusy(true);
    setWfSyncMsg("");
    try {
      const res = await api.pullWorkflows();
      setHostWorkflows(res.workflows || []);
      setWfSyncMsg(`已拉回 ${res.pulled.length} 个工作流到宿主机`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setWfSyncBusy(false);
    }
  };

  const handlePushWorkflows = async () => {
    setWfSyncBusy(true);
    setWfSyncMsg("");
    try {
      const res = await api.pushWorkflows();
      setWfSyncMsg(`已推送 ${res.pushed.length} 个工作流到 ComfyUI`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setWfSyncBusy(false);
    }
  };

  const applyProfile = (prof: DeployProfile) => {
    setActiveProfileId(prof.id);
    if (prof.pluginId !== selectedPluginId) {
      pendingProfileRef.current = prof;
      setSelectedPluginId(prof.pluginId);
    } else {
      setInputs((prev) => ({ ...prev, ...prof.inputs }));
      if (prof.accelerator) {
        setAccelerator(prof.accelerator as Accelerator);
      }
    }
  };

  const handleSaveCurrentProfile = async () => {
    if (!plugin) return;
    const name = window.prompt("输入新预设名称（如：FLUX.2-klein-9B 写实）");
    if (!name || !name.trim()) return;
    const cat =
      plugin.id.startsWith("comfyui")
        ? "image"
        : "text";
    try {
      const res = await api.saveProfile({
        name: name.trim(),
        category: cat,
        pluginId: plugin.id,
        accelerator,
        inputs,
      });
      setProfiles(res.profiles || []);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteProfile = async (id: string) => {
    try {
      const res = await api.deleteProfile(id);
      setProfiles(res.profiles || []);
      if (activeProfileId === id) setActiveProfileId(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  // Sync defaults when switching plugins
  useEffect(() => {
    if (!plugin) return;
    const next: Record<string, string | number | boolean> = {};
    for (const def of plugin.inputs) {
      if (def.default !== undefined) {
        next[def.id] = def.default;
      }
    }
    const pending = pendingProfileRef.current;
    if (pending && pending.pluginId === plugin.id) {
      pendingProfileRef.current = null;
      Object.assign(next, pending.inputs);
      setInputs(next);
      setAccelerator((pending.accelerator || plugin.provision.accelerator) as Accelerator);
    } else {
      setInputs(next);
      setAccelerator(plugin.provision.accelerator);
    }
    setMinVramMib(plugin.provision.min_vram_mib);
    setHighMem(plugin.provision.high_mem);
  }, [plugin?.id]);

  // Inspect HF repo whenever llama-cpp repo / quant / ctx / kv / mmproj changes
  const hfRepoVal =
    plugin?.id === "llama-cpp" ? String(inputs.repo || "") : "";
  useEffect(() => {
    if (plugin?.id !== "llama-cpp" || !hfRepoVal.includes("/")) {
      setHfInspection(null);
      return;
    }
    const timer = setTimeout(async () => {
      setHfLoading(true);
      setHfError(null);
      try {
        const res = await api.inspectHf({
          repo: hfRepoVal.trim(),
          quant: String(inputs.quant || "auto"),
          ctx: Number(inputs.ctx || 0),
          kv: String(inputs.kv || "auto"),
          mmproj: String(inputs.mmproj || "auto"),
        });
        setHfInspection(res);
      } catch (err) {
        setHfError(err instanceof Error ? err.message : String(err));
        setHfInspection(null);
      } finally {
        setHfLoading(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [
    plugin?.id,
    hfRepoVal,
    inputs.quant,
    inputs.ctx,
    inputs.kv,
    inputs.mmproj,
  ]);

  const activeRun =
    state.runs.find((r) => r.runId === activeRunId) ||
    state.runs[state.runs.length - 1] ||
    null;

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeRun?.logs.length]);

  const activeAcc = state.accounts.find((a) => a.id === state.activeAccountId);
  const managedSessions = state.sessions.filter((s) => !s.isOrphan);
  const initializedSessionMode = useRef(false);

  // If there's already an active managed session with no running/ready service (e.g. after a failed attempt), default to reusing it
  useEffect(() => {
    if (initializedSessionMode.current || managedSessions.length === 0) return;
    initializedSessionMode.current = true;
    const idleSession = managedSessions.find(
      (s) =>
        !state.runs.some(
          (r) =>
            r.sessionName === s.name &&
            (r.state === "ready" || r.state === "running"),
        ),
    );
    if (idleSession) {
      setSessionMode("existing");
      setExistingSession(idleSession.name);
    }
  }, [managedSessions.length]);

  const isAccelEligible = (acc: Accelerator): boolean | null => {
    if (!activeAcc || activeAcc.eligibleSpecs.length === 0) return null;
    const match = activeAcc.eligibleSpecs.find((s) => s.accelerator === acc);
    return match ? match.eligible : null;
  };

  const handleSearchHf = async (query: string) => {
    try {
      const res = await api.searchHf(query);
      setSearchResults(res.models);
    } catch {
      setSearchResults([]);
    }
  };

  const handleStart = async () => {
    if (!plugin) return;
    setSubmitting(true);
    try {
      const run = await api.startRun({
        pluginId: plugin.id,
        sessionName:
          sessionMode === "existing" && existingSession
            ? existingSession
            : undefined,
        provision:
          sessionMode === "new"
            ? {
                accelerator,
                minVramMib,
                highMem,
                autoStopMinutes,
                idleStopMinutes,
                maxAttempts: 4,
              }
            : undefined,
        inputs,
        autoForwardLocal,
        openPublicTunnel,
      });
      setActiveRunId(run.runId);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportPlugin = async () => {
    if (!importPath.trim()) return;
    try {
      const manifest = await api.importPlugin(importPath.trim());
      setSelectedPluginId(manifest.id);
      setImportOpen(false);
      setImportPath("");
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const selectedRunManifest = state.plugins.find(
    (p) => p.id === activeRun?.pluginId,
  );

  return (
    <div className="space-y-6">
      {/* Plugin Selector Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {state.plugins.map((p) => (
            <button
              key={p.id}
              onClick={() => setSelectedPluginId(p.id)}
              className={`rounded-xl border px-3.5 py-2 text-left transition ${
                plugin?.id === p.id
                  ? "border-amber-500/70 bg-amber-500/15 text-amber-200"
                  : "border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700"
              }`}
            >
              <div className="text-xs font-semibold">{pickText(p.name, lang)}</div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-400">
                {p.id} · v{p.version}
              </div>
            </button>
          ))}
        </div>

        <button
          onClick={() => setImportOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
          导入本地插件目录
        </button>
      </div>

      {importOpen && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 p-3">
          <input
            value={importPath}
            onChange={(e) => setImportPath(e.target.value)}
            placeholder="/path/to/my-plugin (需包含 plugin.toml + worker.py)"
            className="min-w-64 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100"
          />
          <button
            onClick={() => void handleImportPlugin()}
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
          >
            校验并安装
          </button>
        </div>
      )}

      {/* Custom Profiles Library */}
      <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-zinc-200">
              模型与配置预设库
            </span>
            {[
              { id: "all", label: "全部" },
              { id: "text", label: "文本" },
              { id: "image", label: "画图" },
              { id: "video", label: "视频" },
            ].map((c) => (
              <button
                key={c.id}
                onClick={() => setProfileCat(c.id)}
                className={`rounded-lg px-2 py-0.5 text-[11px] transition ${
                  profileCat === c.id
                    ? "bg-amber-500/20 text-amber-300"
                    : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {wfSyncMsg && (
              <span className="text-[11px] text-emerald-400">{wfSyncMsg}</span>
            )}
            <button
              onClick={() => void handlePullWorkflows()}
              disabled={wfSyncBusy}
              title="从当前运行的 ComfyUI 拉回所有工作流 JSON 到宿主机持久化保存"
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              ↓ 拉回工作流 ({hostWorkflows.length})
            </button>
            <button
              onClick={() => void handlePushWorkflows()}
              disabled={wfSyncBusy || hostWorkflows.length === 0}
              title="将宿主机保存的所有工作流 JSON 推回当前 ComfyUI"
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              ↑ 推回 VM
            </button>
            <button
              onClick={() => setShowProfileDetails((v) => !v)}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              {showProfileDetails ? "收起详情" : "详情列表"}
            </button>
            <button
              onClick={() => void handleSaveCurrentProfile()}
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20"
            >
              + 保存当前为预设
            </button>
          </div>
        </div>
        {showProfileDetails ? (
          <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950/70">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="px-2.5 py-1.5">名称</th>
                  <th className="px-2 py-1.5">分类</th>
                  <th className="px-2 py-1.5">插件</th>
                  <th className="px-2 py-1.5">推荐 GPU</th>
                  <th className="px-2.5 py-1.5">模型 / 参数</th>
                  <th className="px-2 py-1.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70 text-zinc-200">
                {profiles
                  .filter((p) => profileCat === "all" || p.category === profileCat)
                  .map((prof) => {
                    const summary = Object.entries(prof.inputs || {})
                      .filter(([, v]) => v !== "" && v !== undefined)
                      .map(([k, v]) => `${k}=${String(v)}`)
                      .join(" · ");
                    return (
                      <tr
                        key={prof.id}
                        className={
                          activeProfileId === prof.id
                            ? "bg-amber-500/10"
                            : "hover:bg-zinc-900/60"
                        }
                      >
                        <td className="px-2.5 py-1.5 font-medium">{prof.name}</td>
                        <td className="px-2 py-1.5 text-zinc-400">
                          {prof.category === "text"
                            ? "文本"
                            : prof.category === "video"
                              ? "视频"
                              : "画图"}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-zinc-300">
                          {prof.pluginId}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-amber-300">
                          {prof.accelerator}
                        </td>
                        <td className="max-w-md truncate px-2.5 py-1.5 font-mono text-zinc-400" title={summary}>
                          {summary || "-"}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-right">
                          <button
                            onClick={() => applyProfile(prof)}
                            className="mr-2 text-amber-300 hover:underline"
                          >
                            载入
                          </button>
                          <button
                            onClick={() => void handleDeleteProfile(prof.id)}
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            删除
                          </button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {profiles
              .filter((p) => profileCat === "all" || p.category === profileCat)
              .map((prof) => (
                <div
                  key={prof.id}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                    activeProfileId === prof.id
                      ? "border-amber-500/70 bg-amber-500/15 text-amber-200"
                      : "border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700"
                  }`}
                >
                  <button
                    onClick={() => applyProfile(prof)}
                    className="text-left"
                  >
                    {prof.name}
                  </button>
                  <button
                    onClick={() => void handleDeleteProfile(prof.id)}
                    title="删除预设"
                    className="ml-0.5 text-zinc-500 hover:text-rose-400"
                  >
                    ×
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>

      {/* Main Grid: Form + Live Run View */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Manifest Form + Provision Target */}
        {plugin && (
          <div className="space-y-5 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 xl:col-span-7">
            <div>
              <h2 className="text-base font-bold text-zinc-100">
                {pickText(plugin.name, lang)}
              </h2>
              {plugin.description && (
                <p className="mt-1 text-xs text-zinc-400">
                  {pickText(plugin.description, lang)}
                </p>
              )}
            </div>

            {/* Dynamic Inputs */}
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              {plugin.inputs.map((def) => {
                const val = inputs[def.id] ?? "";
                const isWide =
                  def.type === "hf-model" ||
                  def.id === "model" ||
                  def.id === "checkpoint_url" ||
                  def.id === "extra_args";
                return (
                  <div
                    key={def.id}
                    className={isWide ? "sm:col-span-2" : undefined}
                  >
                    <label className="mb-1 flex items-center justify-between text-xs font-medium text-zinc-300">
                      <span>
                        {pickText(def.label, lang)}
                        {def.required && (
                          <span className="ml-1 text-rose-400">*</span>
                        )}
                      </span>
                      {def.type === "hf-model" && (
                        <button
                          type="button"
                          onClick={() => void handleSearchHf(String(val || "Qwen3"))}
                          className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline"
                        >
                          <Search className="h-3 w-3" /> 搜索 HF GGUF
                        </button>
                      )}
                    </label>

                    {def.type === "select" ? (
                      <select
                        value={String(val)}
                        onChange={(e) =>
                          setInputs((prev) => ({
                            ...prev,
                            [def.id]: e.target.value,
                          }))
                        }
                        className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                      >
                        {(def.options || []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : def.type === "bool" ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200">
                        <input
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) =>
                            setInputs((prev) => ({
                              ...prev,
                              [def.id]: e.target.checked,
                            }))
                          }
                          className="accent-amber-500"
                        />
                        启用
                      </label>
                    ) : (
                      <input
                        type={
                          def.type === "number"
                            ? "number"
                            : def.type === "secret"
                              ? "password"
                              : "text"
                        }
                        min={def.min}
                        max={def.max}
                        value={String(val)}
                        onChange={(e) =>
                          setInputs((prev) => ({
                            ...prev,
                            [def.id]:
                              def.type === "number"
                                ? Number(e.target.value)
                                : e.target.value,
                          }))
                        }
                        className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                      />
                    )}

                    {def.help && (
                      <p className="mt-1 text-[11px] text-zinc-500">
                        {pickText(def.help, lang)}
                      </p>
                    )}

                    {def.type === "hf-model" && searchResults.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {searchResults.slice(0, 6).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setInputs((prev) => ({ ...prev, [def.id]: m.id }));
                              setSearchResults([]);
                            }}
                            className="rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 font-mono text-[11px] text-zinc-200 hover:border-amber-500"
                          >
                            {m.id}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {plugin.id === "llama-cpp" && (
              <QuantMatrix
                inspection={hfInspection}
                loading={hfLoading}
                error={hfError}
                hasHfToken={state.hasHfToken}
                onSelectQuant={(q) =>
                  setInputs((prev) => ({ ...prev, quant: q }))
                }
                onSwitchRepo={(repo) =>
                  setInputs((prev) => ({ ...prev, repo }))
                }
                onGoAccounts={onNavigateAccounts}
              />
            )}

            {/* Target Session & Cost Guard Section */}
            <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-200">
                  运行目标与算力看门狗
                </span>
                <div className="flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setSessionMode("new")}
                    className={`rounded-md px-2.5 py-1 ${
                      sessionMode === "new"
                        ? "bg-amber-500 font-semibold text-zinc-950"
                        : "text-zinc-400"
                    }`}
                  >
                    新建 GPU 会话
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSessionMode("existing");
                      if (!existingSession && managedSessions[0]) {
                        setExistingSession(managedSessions[0].name);
                      }
                    }}
                    className={`rounded-md px-2.5 py-1 ${
                      sessionMode === "existing"
                        ? "bg-amber-500 font-semibold text-zinc-950"
                        : "text-zinc-400"
                    }`}
                  >
                    复用现有会话 ({managedSessions.length})
                  </button>
                </div>
              </div>

              {sessionMode === "new" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">
                      GPU / TPU 规格
                    </label>
                    <select
                      value={accelerator}
                      onChange={(e) =>
                        setAccelerator(e.target.value as Accelerator)
                      }
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                    >
                      {(["T4", "L4", "A100", "H100", "G4", "NONE"] as Accelerator[]).map(
                        (acc) => {
                          const ok = isAccelEligible(acc);
                          const tag =
                            ok === true ? " ✓可用" : ok === false ? " (无权限)" : "";
                          return (
                            <option key={acc} value={acc}>
                              {acc === "NONE" ? "CPU" : acc}
                              {tag}
                            </option>
                          );
                        },
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">
                      最低显存要求 (MiB, 自动重试)
                    </label>
                    <select
                      value={minVramMib}
                      onChange={(e) => setMinVramMib(Number(e.target.value))}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                    >
                      <option value={0}>不限制 (0 MiB)</option>
                      <option value={20000}>&ge; 20 GB (L4 / A100)</option>
                      <option value={38000}>&ge; 38 GB (A100 40G+)</option>
                      <option value={70000}>&ge; 70 GB (仅保留 A100 80G)</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">
                      看门狗自动释放 (分钟)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={autoStopMinutes}
                      onChange={(e) => setAutoStopMinutes(Number(e.target.value))}
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                    />
                  </div>
                </div>
              ) : (
                <select
                  value={existingSession}
                  onChange={(e) => setExistingSession(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100"
                >
                  {managedSessions.length === 0 ? (
                    <option value="">暂无可用会话，请切换为「新建 GPU 会话」</option>
                  ) : (
                    managedSessions.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} — {s.gpuName || s.accelerator}{" "}
                        {s.vramTotalMib ? `(${s.vramTotalMib} MiB)` : ""}
                      </option>
                    ))
                  )}
                </select>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap gap-4 text-xs text-zinc-300">
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={autoForwardLocal}
                      onChange={(e) => setAutoForwardLocal(e.target.checked)}
                      className="accent-amber-500"
                    />
                    就绪后自动开本地 SSH 端口转发
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={openPublicTunnel}
                      onChange={(e) => setOpenPublicTunnel(e.target.checked)}
                      className="accent-amber-500"
                    />
                    同时创建临时公网 URL (Cloudflare)
                  </label>
                </div>

                <button
                  onClick={() => void handleStart()}
                  disabled={
                    submitting ||
                    (sessionMode === "existing" && !existingSession)
                  }
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-bold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Rocket className="h-4 w-4" />
                  )}
                  {submitting ? "正在启动..." : "开始部署到 Colab"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Right: Live Run View */}
        <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                实时部署进度与端点
              </h3>
              <p className="text-xs text-zinc-400">
                支持重启工具后在「算力与隧道」扫描恢复任务
              </p>
            </div>
            {state.runs.length > 1 && (
              <select
                value={activeRun?.runId || ""}
                onChange={(e) => setActiveRunId(e.target.value)}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-200"
              >
                {state.runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.runId} ({r.state})
                  </option>
                ))}
              </select>
            )}
          </div>

          {!activeRun ? (
            <div className="rounded-xl border border-dashed border-zinc-800 p-10 text-center text-xs text-zinc-500">
              尚未运行任务，请在左侧确认参数后点击「开始部署到 Colab」。
            </div>
          ) : (
            <div className="space-y-4">
              {/* Status banner */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {activeRun.state === "ready" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : activeRun.state === "failed" ||
                      activeRun.state === "cancelled" ? (
                      <XCircle className="h-4 w-4 text-rose-400" />
                    ) : (
                      <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                    )}
                    <span className="font-mono text-xs font-semibold text-zinc-100">
                      {activeRun.sessionName}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                      {activeRun.state.toUpperCase()}
                    </span>
                    {activeRun.reattached && (
                      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">
                        断点重连
                      </span>
                    )}
                  </div>
                  {(activeRun.state === "running" ||
                    activeRun.state === "starting") && (
                    <button
                      onClick={() => void api.cancelRun(activeRun.runId)}
                      className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/25"
                    >
                      取消并清理
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-zinc-300">{activeRun.message}</p>
                {activeRun.progress !== null && (
                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className={`h-full transition-all duration-300 ${
                        activeRun.state === "ready"
                          ? "bg-emerald-500"
                          : "bg-amber-500"
                      }`}
                      style={{
                        width: `${Math.round(activeRun.progress * 100)}%`,
                      }}
                    />
                  </div>
                )}
              </div>

              {/* Stages */}
              {selectedRunManifest && (
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {selectedRunManifest.stages.map((st, idx) => {
                    const activeIdx = selectedRunManifest.stages.findIndex(
                      (x) => x.id === activeRun.stage,
                    );
                    const done =
                      activeRun.state === "ready" || idx < activeIdx;
                    const cur =
                      activeRun.state !== "ready" && idx === activeIdx;
                    return (
                      <div
                        key={st.id}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                          done
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : cur
                              ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                              : "border-zinc-800 bg-zinc-950/40 text-zinc-500"
                        }`}
                      >
                        {idx + 1}. {pickText(st.label, lang)}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Ready Outputs & Actions */}
              {activeRun.state === "ready" && (
                <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5">
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {activeRun.outputs.quant !== undefined && (
                      <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-emerald-300">
                        量化: {String(activeRun.outputs.quant)}
                      </span>
                    )}
                    {activeRun.outputs.n_ctx !== undefined && (
                      <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-zinc-200">
                        ctx: {String(activeRun.outputs.n_ctx)}
                      </span>
                    )}
                    {activeRun.outputs.tok_per_s !== undefined && (
                      <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-amber-300">
                        {String(activeRun.outputs.tok_per_s)} tok/s
                      </span>
                    )}
                    {activeRun.outputs.mmproj !== undefined &&
                      activeRun.outputs.mmproj !== null && (
                        <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-sky-300">
                          mmproj ✓
                        </span>
                      )}
                  </div>

                  {/* Endpoint URLs */}
                  <div className="space-y-1.5">
                    {activeRun.endpoints.map((ep) => (
                      <div
                        key={ep.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="font-medium text-zinc-200">
                            {pickText(ep.label, lang)}{" "}
                            <span className="font-mono text-[10px] text-zinc-500">
                              (VM :{ep.vmPort})
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-emerald-400">
                            {ep.localUrl || "尚未开启本地转发"}
                          </div>
                          {ep.publicUrl && (
                            <div className="font-mono text-[11px] text-sky-400">
                              {ep.publicUrl}
                            </div>
                          )}
                        </div>
                        <div className="flex gap-1.5">
                          {!ep.localUrl ? (
                            <button
                              onClick={() =>
                                void api
                                  .openLocalTunnel({
                                    sessionName: activeRun.sessionName,
                                    vmPort: ep.vmPort,
                                  })
                                  .catch((e) =>
                                    onError(
                                      e instanceof Error ? e.message : String(e),
                                    ),
                                  )
                              }
                              className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                            >
                              <Link2 className="h-3 w-3" /> 本地转发
                            </button>
                          ) : (
                            <a
                              href={ep.localUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                            >
                              <ExternalLink className="h-3 w-3" /> 打开
                            </a>
                          )}
                          {!ep.publicUrl && (
                            <button
                              onClick={() =>
                                void api
                                  .openPublicTunnel({
                                    sessionName: activeRun.sessionName,
                                    vmPort: ep.vmPort,
                                  })
                                  .catch((e) =>
                                    onError(
                                      e instanceof Error ? e.message : String(e),
                                    ),
                                  )
                              }
                              className="inline-flex items-center gap-1 rounded bg-sky-500/20 px-2 py-1 text-[11px] text-sky-300 hover:bg-sky-500/30"
                            >
                              <Globe className="h-3 w-3" /> 开公网 URL
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {activeRun.endpoints.some((e) => e.kind === "openai") && (
                      <button
                        onClick={() => onNavigatePlayground(activeRun.runId)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
                      >
                        <Play className="h-3.5 w-3.5" /> 在 Playground 测试
                      </button>
                    )}
                    <button
                      onClick={() => setSnippetRun(activeRun)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-amber-400" /> 客户端接入代码
                    </button>
                  </div>
                </div>
              )}

              {/* Live Log Terminal */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
                  <Terminal className="h-3.5 w-3.5" /> VM 执行日志 (run.log)
                </div>
                <div className="max-h-56 overflow-y-auto font-mono text-[11px] leading-relaxed text-zinc-300">
                  {activeRun.logs.length === 0 ? (
                    <span className="text-zinc-600">等待 VM 日志输出...</span>
                  ) : (
                    activeRun.logs.map((line, i) => <div key={i}>{line}</div>)
                  )}
                  <div ref={logEndRef} />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {snippetRun && (
        <ClientSnippets
          run={snippetRun}
          localMcpUrl={localMcpUrl}
          onClose={() => setSnippetRun(null)}
        />
      )}
    </div>
  );
}
