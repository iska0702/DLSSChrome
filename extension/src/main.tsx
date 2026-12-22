import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  Cpu,
  Activity,
  Settings,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  Monitor,
  Layers,
  Zap,
  Info,
  Video,
  SlidersHorizontal,
  ChevronRight,
  Hexagon,
} from "lucide-react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "./style.css";
import { ProfileEditor, defaults, type Profile } from "./profiles";
type Feature = {
  name: string;
  status: string;
  reason: string;
  maxMultiplier?: number;
  selfTest?: {
    status: string;
    inputWidth?: number;
    outputWidth?: number;
    reason?: string;
  };
  optimalSettings?: {
    mode: string;
    result: string;
    width?: number;
    height?: number;
  }[];
};
type Library = {
  name: string;
  version: string;
  path: string;
  signature: string;
  status: string;
  architecture?: string;
  reason?: string;
};
type Gpu = {
  name: string;
  vramBytes: number;
  processVramBytes: number;
  budgetBytes: number;
  d3d12: boolean;
  driverVersion?: string;
  architecture?: string;
  hardwareScheduling?: boolean;
  usedVramBytes?: number;
  gpuUsage?: number;
  temperature?: number;
};
type Report = {
  gpu?: Gpu;
  features?: Feature[];
  libraries?: Library[];
  sdkResult?: string;
  runtimePath?: string;
  error?: string;
  initialized?: boolean;
  path?: string;
};
const initial = "";
const pages = [
  ["Dashboard", Activity],
  ["Super Resolution", Layers],
  ["Frame Generation", Zap],
  ["Neural Rendering", Hexagon],
  ["RTX Video", Video],
  ["Performance", Monitor],
  ["Streamline SDK", FolderOpen],
  ["Application Profiles", SlidersHorizontal],
  ["Diagnostics", ShieldCheck],
  ["Settings", Settings],
  ["About", Info],
] as const;
function request(command: string, path?: string): Promise<Report> {
  return new Promise((resolve, reject) => {
    if (!globalThis.chrome?.runtime?.connectNative) {
      reject(new Error("Native Messaging requires Chrome extension"));
      return;
    }
    const port = chrome.runtime.connectNative("com.neuralchrome.host");
    let completed = false;
    port.onMessage.addListener((message) => {
      completed = true;
      resolve(message);
      port.disconnect();
    });
    port.onDisconnect.addListener(() => {
      if (!completed)
        reject(
          new Error(
            chrome.runtime.lastError?.message || "Native host disconnected",
          ),
        );
    });
    port.postMessage({ command, path });
  });
}
function App() {
  const advanced = location.search.includes("advanced");
  const [page, setPage] = useState("Dashboard"),
    [path, setPath] = useState(initial),
    [report, setReport] = useState<Report>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [connected, setConnected] = useState(false),
    [language, setLanguage] = useState("en");
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [videoSettings, setVideoSettings] = useState({
    inputHeight: 720,
    outputHeight: 1440,
    sharpness: 0.3,
    interpolation: 0,
  });
  const saveVideoSettings = (next: typeof videoSettings) => {
    setVideoSettings(next);
    chrome.storage.local.set({ videoSettings: next });
  };
  const [capture, setCapture] = useState<{
    state?: string;
    frames?: number;
    presentedFps?: number;
    renderFps?: number;
    originalFps?: number;
    generatedFps?: number;
    videoRegion?: boolean;
    inline?: boolean;
    generatedFrames?: number;
    processVramBytes?: number;
    gpuMs?: number;
    error?: string;
  }>({});
  const [profiles, setProfiles] = useState<Profile[]>(defaults),
    [selected, setSelected] = useState("balanced");
  const saveProfiles = (next: Profile[], id: string) => {
    setProfiles(next);
    setSelected(id);
    chrome.storage.local.set({ profiles: next, selectedProfile: id });
  };
  const t = (en: string, ru: string) => (language === "ru" ? ru : en);
  async function scan(value = path) {
    setBusy(true);
    setError("");
    try {
      const r = await request("probe", value);
      setReport(r);
      setConnected(true);
      if (r.error) setError(r.error);
      else if (r.initialized)
        await chrome.storage.local.set({ sdkPath: value, sdkReport: r });
      else setError(r.sdkResult || "SDK initialization failed");
    } catch (e) {
      setError(String(e));
      setConnected(false);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (globalThis.chrome?.storage)
      chrome.storage.local
        .get([
          "sdkPath",
          "language",
          "sdkReport",
          "profiles",
          "selectedProfile",
          "videoSettings",
        ])
        .then((s) => {
          if (s.profiles?.length) setProfiles(s.profiles);
          else
            chrome.storage.local.set({
              profiles: defaults,
              selectedProfile: "balanced",
            });
          if (s.selectedProfile) setSelected(s.selectedProfile);
          if (s.videoSettings)
            setVideoSettings((previous) => ({
              ...previous,
              ...s.videoSettings,
            }));
          if (s.sdkReport) setReport(s.sdkReport);
          setPath(s.sdkPath || initial);
          setLanguage(s.language || "en");
          setSettingsLoaded(true);
          if (s.sdkReport?.initialized) {
            request("ping")
              .then(() => setConnected(true))
              .catch((e) => setError(String(e)));
          } else {
            request("autoDetect", s.sdkPath || initial)
              .then((detected) => {
                const sdkPath = detected.path || s.sdkPath || initial;
                setPath(sdkPath);
                return scan(sdkPath);
              })
              .catch(() =>
                request("ping")
                  .then(() => setConnected(true))
                  .catch(() => {}),
              );
          }
        });
  }, []);
  useEffect(() => {
    if (!globalThis.chrome?.storage?.session) return;
    chrome.storage.session
      .get("capture")
      .then((r) => setCapture(r.capture || {}));
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === "session" && changes.capture)
        setCapture(changes.capture.newValue || {});
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  const [sceneStatus, setSceneStatus] = useState<{
    state?: string;
    reflex?: boolean;
    fgStatus?: string;
    renderFps?: number;
    generatedFps?: number;
    presentedFps?: number;
    gpuMs?: number;
    processVramBytes?: number;
    frames?: number;
  }>({});
  useEffect(() => {
    if (!globalThis.chrome?.storage?.session) return;
    chrome.storage.session
      .get("sceneState")
      .then((r) => setSceneStatus(r.sceneState || {}));
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === "session" && changes.sceneState)
        setSceneStatus(changes.sceneState.newValue || {});
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  const capturing = ["Starting", "Capturing", "Active"].includes(
    capture.state || "",
  );
  async function toggleCapture() {
    try {
      setError("");
      const result = await chrome.runtime.sendMessage({
        target: "background",
        command: capturing ? "stop" : "start",
        path,
      });
      if (result?.error) setError(result.error);
    } catch (e) {
      setError(String(e));
    }
  }
  const [live, setLive] = useState<Gpu>();
  const [history, setHistory] = useState<Gpu[]>([]);
  const [fpsHistory, setFpsHistory] = useState<number[]>([]);
  useEffect(() => {
    if (!advanced) return;
    let disposed = false;
    let timer: number;
    async function update() {
      try {
        const data = await request("telemetry");
        if (data.gpu && !disposed) {
          setLive(data.gpu);
          setHistory((old) => [...old.slice(-39), data.gpu!]);
        }
      } catch {
      } finally {
        if (!disposed) timer = window.setTimeout(update, 3000);
      }
    }
    update();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [advanced]);
  useEffect(() => {
    if (capture.presentedFps)
      setFpsHistory((old) => [...old.slice(-39), capture.presentedFps!]);
  }, [capture.presentedFps]);
  const gpu = report?.gpu ? { ...report.gpu, ...live } : live;
  const feature = (name: string) => {
    const value = report?.features?.find((x) => x.name === name);
    if (!value) return undefined;
    if (
      name === "NVIDIA Image Scaling" &&
      capture.state === "Active" &&
      !capture.inline
    )
      return { ...value, status: "Active", reason: "Processing captured tab" };
    if (name === "DLSS Super Resolution" && sceneStatus.state === "Active")
      return {
        ...value,
        status: "Active",
        reason: "Compatible WebGL2 renderer",
      };
    if (
      name === "Reflex" &&
      sceneStatus.state === "Active" &&
      sceneStatus.reflex
    )
      return {
        ...value,
        status: "Active",
        reason: "Native rendering pipeline",
      };
    if (
      name === "Frame Generation" &&
      sceneStatus.fgStatus === "Active" &&
      sceneStatus.state === "Active"
    )
      return {
        ...value,
        status: "Active",
        reason: "Generated frames reported by SDK",
      };
    return value;
  };
  function status(f?: Feature) {
    return (
      <span
        className={
          "badge " +
          (["Supported", "Active"].includes(f?.status || "") ? "good" : "")
        }
      >
        {f?.status || "Unavailable"}
      </span>
    );
  }
  function card(f: Feature) {
    return (
      <div className="feature" key={f.name}>
        <div>
          <b>{f.name}</b>
          <small>{f.reason}</small>
          {f.selfTest && (
            <small>
              GPU self-test: {f.selfTest.status}{" "}
              {f.selfTest.inputWidth && f.selfTest.outputWidth
                ? f.selfTest.inputWidth + " → " + f.selfTest.outputWidth
                : ""}{" "}
              {f.selfTest.reason}
            </small>
          )}
        </div>
        {status(f)}
      </div>
    );
  }
  const system = (
    <section className="panel">
      <div className="label">
        <Cpu size={16} />
        {t("Graphics adapter", "Видеокарта")}
      </div>
      <h2>
        {gpu?.name || t("Awaiting hardware report", "Ожидание данных GPU")}
      </h2>
      <div className="line">
        <span>{t("Dedicated VRAM", "Видеопамять")}</span>
        <strong>
          {gpu ? (gpu.vramBytes / 1073741824).toFixed(1) + " GB" : "—"}
        </strong>
      </div>
      {gpu?.driverVersion && (
        <div className="line">
          <span>Driver · {gpu.architecture || "GPU"}</span>
          <strong>{gpu.driverVersion}</strong>
        </div>
      )}
      {gpu?.hardwareScheduling !== undefined && advanced && (
        <div className="line">
          <span>Hardware GPU scheduling</span>
          <strong>{gpu.hardwareScheduling ? "Enabled" : "Disabled"}</strong>
        </div>
      )}
      <div className="line">
        <span>
          {gpu?.usedVramBytes !== undefined
            ? t("VRAM used", "Использовано VRAM")
            : t("Host GPU memory", "Память процесса")}
        </span>
        <strong>
          {gpu && (gpu.usedVramBytes ?? gpu.processVramBytes) !== undefined
            ? ((gpu.usedVramBytes ?? gpu.processVramBytes) / 1048576).toFixed(
                0,
              ) + " MB"
            : "—"}
        </strong>
      </div>
      <div className="meter">
        <div
          style={{
            width: gpu
              ? Math.min(
                  100,
                  ((gpu.usedVramBytes ?? gpu.processVramBytes) /
                    gpu.vramBytes) *
                    100,
                ) + "%"
              : "0%",
          }}
        />
      </div>
      <section className="video-settings">
        <label>
          {t("Video input", "Вход видео")}
          <select
            disabled={capturing}
            value={videoSettings.inputHeight}
            onChange={(e) =>
              saveVideoSettings({
                ...videoSettings,
                inputHeight: Number(e.target.value),
              })
            }
          >
            {[360, 540, 720, 1080].map((h) => (
              <option key={h} value={h}>
                {h}p
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Video output", "Выход видео")}
          <select
            disabled={capturing}
            value={videoSettings.outputHeight}
            onChange={(e) =>
              saveVideoSettings({
                ...videoSettings,
                outputHeight: Number(e.target.value),
              })
            }
          >
            {[1080, 1440, 2160].map((h) => (
              <option key={h} value={h}>
                {h === 2160 ? "4K · 2160p" : `${h}p`}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Sharpness", "Резкость")}{" "}
          {Math.round(videoSettings.sharpness * 100)}%
          <input
            disabled={capturing}
            type="range"
            min="0"
            max="1"
            step=".01"
            value={videoSettings.sharpness}
            onChange={(e) =>
              saveVideoSettings({
                ...videoSettings,
                sharpness: Number(e.target.value),
              })
            }
          />
        </label>
        <label>
          {t("Motion interpolation", "Интерполяция кадров")}
          <select
            disabled={capturing}
            value={videoSettings.interpolation || 0}
            onChange={(e) =>
              saveVideoSettings({
                ...videoSettings,
                interpolation: Number(e.target.value),
              })
            }
          >
            <option value={0}>{t("Off", "Выкл.")}</option>
            <option value={60}>2× · 30→60 FPS</option>
            <option value={120}>2× · 60→120 FPS</option>
          </select>
        </label>
        <small>
          {t(
            "Experimental motion compensation. Generated FPS",
            "Экспериментальная компенсация движения. Созданные кадры/с",
          )}{" "}
          {capture.generatedFps?.toFixed(1) ?? "—"}
        </small>
        <small>
          {capture.videoRegion
            ? t("Video player region", "Область видеоплеера")
            : t("Tab capture", "Захват вкладки")}{" "}
          ·{" "}
          {capture.inline
            ? t("In-player GPU processing", "Обработка в плеере")
            : t(
                "In-player when video is available",
                "В плеере при наличии видео",
              )}
        </small>
        <small>
          {t(
            "Video: WebGL2 spatial upscale and motion compensation. Settings apply on start.",
            "Видео: апскейлинг и компенсация движения WebGL2. Настройки применяются при запуске.",
          )}
        </small>
      </section>
      {!advanced && (
        <select
          className="profile-select"
          value={selected}
          onChange={(e) => saveProfiles(profiles, e.target.value)}
          aria-label="Active profile"
        >
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
    </section>
  );
  return (
    <div className={advanced ? "shell" : "popup"}>
      {advanced && (
        <aside>
          <Brand />
          <div className="nav">
            {pages.map(([p, Icon]) => (
              <button
                className={p === page ? "selected" : ""}
                onClick={() => setPage(p)}
                title={p}
                key={p}
              >
                <Icon size={19} />
                {language === "ru"
                  ? (
                      {
                        Dashboard: "Главная",
                        "Super Resolution": "Суперразрешение",
                        "Frame Generation": "Генерация кадров",
                        "Neural Rendering": "Нейрорендеринг",
                        "RTX Video": "RTX Видео",
                        Performance: "Производительность",
                        "Streamline SDK": "Streamline SDK",
                        "Application Profiles": "Профили",
                        Diagnostics: "Диагностика",
                        Settings: "Настройки",
                        About: "О программе",
                      } as Record<string, string>
                    )[p]
                  : p}
              </button>
            ))}
          </div>
          <div className="foot">NEURALCHROME · 0.2.0</div>
        </aside>
      )}
      <main>
        <header>
          {advanced ? (
            <div>
              <div className="eyebrow">NEURALCHROME / {page.toUpperCase()}</div>
              <h1>{page}</h1>
            </div>
          ) : (
            <Brand />
          )}
          <span
            className={"connection " + (connected && !busy ? "online" : "")}
          >
            <i />
            {busy
              ? t("Connecting", "Подключение")
              : connected
                ? t("Host online", "Хост подключён")
                : t("Host offline", "Хост недоступен")}
          </span>
        </header>
        {error && <div className="warning">{error}</div>}
        {(!advanced || page === "Dashboard") && (
          <>
            {system}
            {advanced && (
              <div className="charts">
                <Chart
                  title="Present calls / s"
                  unit="FPS"
                  values={fpsHistory}
                />
                <Chart
                  title="GPU usage"
                  unit="%"
                  values={history
                    .map((g) => g.gpuUsage)
                    .filter((v): v is number => v !== undefined)}
                />
                <Chart
                  title="VRAM usage"
                  unit="GB"
                  values={history
                    .map((g) =>
                      g.usedVramBytes === undefined
                        ? undefined
                        : g.usedVramBytes / 1073741824,
                    )
                    .filter((v): v is number => v !== undefined)}
                />
                <Chart
                  title="GPU temperature"
                  unit="°C"
                  values={history
                    .map((g) => g.temperature)
                    .filter((v): v is number => v !== undefined)}
                />
                <Chart
                  title="Mean render interval"
                  unit="ms"
                  values={fpsHistory.map((f) => 1000 / f)}
                />
                <Chart title="Latency" unit="ms" values={[]} />
              </div>
            )}
            <section className="panel">
              <div className="label">
                <Layers size={16} />
                {t("Rendering capabilities", "Возможности рендеринга")}
              </div>
              {[
                "DLSS Super Resolution",
                "Frame Generation",
                "Neural Rendering",
                "NVIDIA Image Scaling",
              ].map((name) =>
                card(
                  feature(name) || {
                    name,
                    status: "Unavailable",
                    reason: "Awaiting SDK status",
                  },
                ),
              )}
            </section>
            <section className="panel">
              <div className="label">
                <Activity size={16} />
                {t("Rendering statistics", "Статистика")}
              </div>
              <div className="empty">
                <strong>
                  {capture.presentedFps ? capture.presentedFps.toFixed(1) : "—"}{" "}
                  FPS{" "}
                  <small>
                    {capture.inline ? "Canvas frames/s" : "Present calls/s"}
                  </small>
                </strong>
                <small>
                  {(capture.state === "Active" && capture.gpuMs !== undefined
                    ? "GPU " + capture.gpuMs.toFixed(2) + " ms"
                    : capture.state) ||
                    t(
                      "No active rendering session",
                      "Нет активной сессии рендеринга",
                    )}
                </small>
              </div>
            </section>
          </>
        )}
        {advanced && page === "Streamline SDK" && (
          <>
            <section className="panel">
              <h2>{t("SDK configuration", "Настройка SDK")}</h2>
              <label>
                {t("SDK root or binary directory", "Путь к SDK или bin")}
              </label>
              <input value={path} onChange={(e) => setPath(e.target.value)} />
              <div className="actions">
                <button
                  onClick={async () => {
                    try {
                      const r = await request("browse");
                      if (r.path) setPath(r.path);
                    } catch (e) {
                      setError(String(e));
                    }
                  }}
                >
                  <FolderOpen size={16} /> Browse Folder
                </button>
                <button
                  onClick={async () => {
                    const r = await request("autoDetect", path);
                    if (r.path) {
                      setPath(r.path);
                      scan(r.path);
                    } else setError(r.error || "SDK Missing");
                  }}
                >
                  Auto Detect
                </button>
                <button disabled={busy} onClick={() => scan()}>
                  <RefreshCw size={16} /> Validate SDK
                </button>
                <button disabled={busy} onClick={() => scan()}>
                  Apply
                </button>
                <button onClick={() => setPath(initial)}>Reset</button>
              </div>
              <p>{report?.sdkResult || "No validation result"}</p>
              <small>{report?.runtimePath}</small>
            </section>
            <section className="panel table">
              <h2>Runtime libraries</h2>
              {report?.libraries?.map((l) => (
                <div key={l.path} className="feature">
                  <div>
                    <b>
                      {l.name} · {l.version}
                    </b>
                    <small>{l.path}</small>
                    <small>
                      {l.architecture} · {l.signature} {l.reason}
                    </small>
                  </div>
                  <span className="badge">{l.status}</span>
                </div>
              ))}
            </section>
          </>
        )}
        {advanced &&
          [
            "Super Resolution",
            "Frame Generation",
            "Neural Rendering",
            "RTX Video",
            "Diagnostics",
          ].includes(page) && (
            <section className="panel">
              {(report?.features || [])
                .filter(
                  (f) =>
                    page === "Diagnostics" ||
                    (page === "Super Resolution"
                      ? f.name.includes("DLSS") || f.name.includes("Scaling")
                      : page === "RTX Video"
                        ? f.name.includes("RTX Video")
                        : f.name.includes(page)),
                )
                .map(card)}
              {page === "Super Resolution" && (
                <div>
                  <h2>Optimal resolution · 1920 × 1080</h2>
                  <button
                    onClick={() =>
                      chrome.tabs.create({
                        url: chrome.runtime.getURL("scene.html"),
                      })
                    }
                  >
                    <Monitor size={16} /> Open compatible WebGL2 scene
                  </button>
                  {feature("DLSS Super Resolution")
                    ?.optimalSettings?.filter((r) => r.width && r.height)
                    .map((r) => (
                      <div className="line" key={r.mode}>
                        <span>{r.mode}</span>
                        <strong>
                          {r.width} × {r.height}
                        </strong>
                      </div>
                    ))}
                </div>
              )}
              {page === "Frame Generation" && (
                <button
                  onClick={() =>
                    chrome.tabs.create({
                      url: chrome.runtime.getURL("scene.html"),
                    })
                  }
                >
                  Open compatible WebGL2 scene
                </button>
              )}
              <p>
                {t(
                  "Rendering controls are unavailable until a compatible renderer provides the required resources.",
                  "Управление доступно после подключения совместимого рендерера с необходимыми ресурсами.",
                )}
              </p>
            </section>
          )}
        {advanced && page === "Performance" && (
          <>
            {system}
            <section className="panel">
              <h2>Frame telemetry</h2>
              <div className="line">
                <span>Original FPS</span>
                <strong>{capture.originalFps?.toFixed(1) ?? "—"}</strong>
              </div>
              <div className="line">
                <span>Render FPS</span>
                <strong>
                  {(sceneStatus.renderFps ?? capture.renderFps)?.toFixed(1) ??
                    "—"}
                </strong>
              </div>
              <div className="line">
                <span>Generated FPS (DLSS SDK)</span>
                <strong>{sceneStatus.generatedFps?.toFixed(1) ?? "—"}</strong>
              </div>
              <div className="line">
                <span>Presented FPS (FG SDK)</span>
                <strong>{sceneStatus.presentedFps?.toFixed(1) ?? "—"}</strong>
              </div>
              <div className="line">
                <span>
                  {capture.inline
                    ? "Canvas frames / s (WebGL2)"
                    : "Present calls / s (NIS)"}
                </span>
                <strong>{capture.presentedFps?.toFixed(1) ?? "—"}</strong>
              </div>
              <div className="line">
                <span>GPU time</span>
                <strong>
                  {(sceneStatus.gpuMs ?? capture.gpuMs)?.toFixed(3) ?? "—"} ms
                </strong>
              </div>
              <div className="line">
                <span>Renderer process VRAM</span>
                <strong>
                  {(sceneStatus.processVramBytes ?? capture.processVramBytes)
                    ? (
                        (sceneStatus.processVramBytes ??
                          capture.processVramBytes)! / 1048576
                      ).toFixed(1)
                    : "—"}{" "}
                  MB
                </strong>
              </div>
              <div className="line">
                <span>End-to-end latency</span>
                <strong>—</strong>
              </div>
            </section>
          </>
        )}
        {advanced && page === "Application Profiles" && (
          <ProfileEditor
            profiles={profiles}
            selected={selected}
            save={saveProfiles}
          />
        )}
        {advanced && page === "Settings" && (
          <section className="panel">
            <h2>Language / Язык</h2>
            <button
              onClick={() =>
                chrome.tabs.create({ url: "chrome://extensions/shortcuts" })
              }
            >
              Configure Chrome keyboard shortcuts
            </button>
            <select
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value);
                chrome.storage.local.set({ language: e.target.value });
              }}
            >
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </section>
        )}
        {advanced && page === "About" && (
          <section className="panel">
            <h2>NeuralChrome 0.2.0</h2>
            <p>Streamline 2.14.16 · DirectX 12 · Native Messaging</p>
          </section>
        )}
        {capture.error && <div className="warning">{capture.error}</div>}
        <div className="actions">
          <button
            className="primary"
            disabled={!settingsLoaded}
            onClick={toggleCapture}
          >
            {capturing
              ? t("Stop Processing", "Остановить обработку")
              : t("Start Video Processing", "Запустить обработку видео")}
          </button>
          <button disabled={busy} onClick={() => scan()}>
            <RefreshCw size={16} /> {t("Refresh status", "Обновить статус")}
          </button>

          {!advanced && (
            <button
              className="primary"
              onClick={() => chrome.runtime.openOptionsPage()}
            >
              {t("Advanced settings", "Настройки")}
              <ChevronRight size={16} />
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
function Chart({
  title,
  unit,
  values,
}: {
  title: string;
  unit: string;
  values: number[];
}) {
  const max = Math.max(1, ...values) * 1.1,
    points = values
      .map(
        (v, i) =>
          (i / Math.max(1, values.length - 1)) * 200 +
          "," +
          (68 - (v / max) * 64),
      )
      .join(" ");
  return (
    <section className="panel chart">
      <div className="label">{title}</div>
      <h2>
        {values.length ? values.at(-1)!.toFixed(unit === "GB" ? 2 : 1) : "—"}{" "}
        <small>{unit}</small>
      </h2>
      <svg viewBox="0 0 200 72" aria-label={title}>
        <path
          d="M0 68H200 M0 35H200 M0 2H200"
          stroke="#303944"
          strokeWidth=".7"
        />
        {values.length > 1 && (
          <polyline
            points={points}
            fill="none"
            stroke="#94d82d"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {values.length === 1 && (
          <circle
            cx="2"
            cy={68 - (values[0] / max) * 64}
            r="2"
            fill="#94d82d"
          />
        )}
      </svg>
    </section>
  );
}
function Brand() {
  return (
    <div className="brand">
      <div className="mark">
        <Hexagon size={29} />
        <Zap size={15} />
      </div>
      <div>
        <strong>
          Neural<span>Chrome</span>
        </strong>
        <small>GPU CONTROL CENTER</small>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
