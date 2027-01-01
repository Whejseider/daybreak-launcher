import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-dialog";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  Config,
  Detection,
  InstallReport,
  LaunchResult,
  LogEntry,
  ModReport,
  UpdateProgress,
  UpdateSummary,
  VerifyProgress,
  errorToParts,
  formatBytes,
} from "./types";
import { whatsNewFor, WhatsNewEntry } from "./whatsNew";

const WHATS_NEW_SEEN_KEY = "daybreak.whatsNew.seen";
const WHATS_NEW_PENDING_KEY = "daybreak.whatsNew.pending";

type BusyKind = "init" | "detect" | "save" | "verify" | "update" | "launch" | null;
type LauncherUpdateStatus = "idle" | "checking" | "available" | "up-to-date" | "downloading" | "installing" | "error";

interface Banner {
  kind: "error" | "success" | "warn";
  message: string;
  detail?: string;
}

function nowTime(): string {
  return new Date().toLocaleTimeString("es-AR", { hour12: false });
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/* ---------- Iconos SVG ---------- */
const Icon = {
  Check: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ),
  X: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  ),
  Folder: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
  ),
  Refresh: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  ),
  Settings: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.54a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.46 9c.14.6.7 1.04 1.32 1.04H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z" />
    </svg>
  ),
  Play: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path d="M8 5.5v13a1 1 0 0 0 1.52.85l10.2-6.5a1 1 0 0 0 0-1.7l-10.2-6.5A1 1 0 0 0 8 5.5Z" />
    </svg>
  ),
  Download: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16" />
    </svg>
  ),
  Sparkle: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
      <path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" />
    </svg>
  ),
  Shield: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3 4.5 6v6c0 4.6 3.2 7.8 7.5 9 4.3-1.2 7.5-4.4 7.5-9V6L12 3Z" />
      <path d="m8.7 12 2.2 2.2 4.4-4.4" />
    </svg>
  ),
  Alert: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3 2.8 19.5A1.2 1.2 0 0 0 3.85 21h16.3a1.2 1.2 0 0 0 1.05-1.5L12 3Z" />
      <path d="M12 9v5m0 3.2v.1" />
    </svg>
  ),
  Game: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7.5 7h9a4.5 4.5 0 0 1 4.4 3.6l1 5.2a3 3 0 0 1-5.4 2.2l-1.2-1.5H8.7l-1.2 1.5A3 3 0 0 1 2.1 15.8l1-5.2A4.5 4.5 0 0 1 7.5 7Z" />
      <path d="M8 10v4M6 12h4M15.5 11h.01M18 13.5h.01" />
    </svg>
  ),
  Package: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
    </svg>
  ),
  Globe: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3Z" />
    </svg>
  ),
};

function StatusBadge({ ok, label }: { ok: boolean; label?: string }) {
  return (
    <span className={`badge ${ok ? "badge-ok" : "badge-bad"}`}>
      <span className="badge-icon">{ok ? <Icon.Check /> : <Icon.X />}</span>
      {label ?? (ok ? "OK" : "Revisar")}
    </span>
  );
}

function PathRow({
  value,
  placeholder,
  onBrowse,
  onOpen,
  disabled,
}: {
  value: string | null | undefined;
  placeholder: string;
  onBrowse?: () => void;
  onOpen?: () => void;
  disabled?: boolean;
}) {
  const hasValue = !!value && value.trim().length > 0;
  return (
    <div className="path-row">
      <code className={`path-value ${hasValue ? "" : "empty"}`} title={value ?? ""}>
        {hasValue ? value : placeholder}
      </code>
      <div className="path-actions">
        {hasValue && onOpen && (
          <button className="link-btn" onClick={onOpen} disabled={disabled} type="button">
            Abrir
          </button>
        )}
        {onBrowse && (
          <button className="link-btn" onClick={onBrowse} disabled={disabled} type="button">
            Cambiar
          </button>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [report, setReport] = useState<InstallReport | null>(null);
  const [modReport, setModReport] = useState<ModReport | null>(null);
  const [modError, setModError] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<BusyKind>("init");
  const [verifyProgress, setVerifyProgress] = useState<VerifyProgress | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [manifestDraft, setManifestDraft] = useState("");
  const [logPath, setLogPath] = useState<string | null>(null);
  const [launcherVersion, setLauncherVersion] = useState<string>("");
  const [launcherUpdate, setLauncherUpdate] = useState<Update | null>(null);
  const [launcherUpdateStatus, setLauncherUpdateStatus] = useState<LauncherUpdateStatus>("idle");
  const [launcherUpdateProgress, setLauncherUpdateProgress] = useState({ downloaded: 0, total: 0 });
  const [launcherUpdateError, setLauncherUpdateError] = useState<string | null>(null);
  const [launcherUpdateDismissed, setLauncherUpdateDismissed] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [whatsNewEntry, setWhatsNewEntry] = useState<WhatsNewEntry | null>(null);
  const consoleLogRef = useRef<HTMLDivElement | null>(null);
  const mainColRef = useRef<HTMLDivElement | null>(null);
  const initStarted = useRef(false);
  const launcherCheckRef = useRef(false);

  const addLog = useCallback((level: LogEntry["level"], message: string) => {
    setLogs((prev) => [...prev.slice(-199), { time: nowTime(), level, message }]);
  }, []);

  useEffect(() => {
    if (consoleLogRef.current) {
      consoleLogRef.current.scrollTop = consoleLogRef.current.scrollHeight;
    }
  }, [logs]);

  useEffect(() => {
    if (busy === null) {
      mainColRef.current?.scrollTo({ top: 0 });
    }
  }, [busy]);

  useEffect(() => {
    const unlisteners = [
      listen<UpdateProgress>("update-progress", (event) => setUpdateProgress(event.payload)),
      listen<VerifyProgress>("verify-progress", (event) => setVerifyProgress(event.payload)),
    ];
    return () => {
      unlisteners.forEach((p) => {
        p.then((unlisten) => unlisten()).catch(() => {});
      });
    };
  }, []);

  const showError = useCallback(
    (title: string, err: unknown, log = true) => {
      const parts = errorToParts(err);
      setBanner({ kind: "error", message: title, detail: parts.detail ? `${parts.message} — ${parts.detail}` : parts.message });
      if (log) addLog("error", `${title}: ${parts.message}${parts.detail ? ` (${parts.detail})` : ""}`);
    },
    [addLog]
  );

  const refreshInstall = useCallback(async () => {
    const rep = await invoke<InstallReport>("check_install");
    setReport(rep);
    return rep;
  }, []);

  const checkModFor = useCallback(
    async (cfg: Config, force = false) => {
      if (!cfg.daybreak_dir) {
        setModReport(null);
        setModError("Selecciona la carpeta de DAYBREAK");
        return;
      }
      if (!cfg.manifest_url.trim()) {
        setModReport(null);
        setModError("Configura la URL del manifiesto en Configuración");
        return;
      }
      setBusy("verify");
      setModError(null);
      setVerifyProgress({ done: 0, total: 0, current: "" });
      try {
        const result = await invoke<ModReport>("check_mod", { force });
        setModReport(result);
        if (result.up_to_date && result.base_ok) {
          addLog(
            "ok",
            result.from_cache
              ? `Verificación rápida: ${result.files_total} archivos sin cambios (versión ${result.version}). Usa «Verificar mod» para recalcular SHA-256.`
              : `Verificación completa: ${result.files_total} archivos OK (versión ${result.version})`
          );
        } else {
          addLog(
            "warn",
            `Mod: ${result.files_ok}/${result.files_total} archivos OK, ${result.missing_count} faltantes, ${result.mismatched_count} distintos` +
              (result.base_ok ? "" : `, ${result.base_missing.length} requisitos base faltantes`)
          );
        }
      } catch (err) {
        setModReport(null);
        const parts = errorToParts(err);
        const msg = parts.detail ? `${parts.message} — ${parts.detail}` : parts.message;
        setModError(msg);
        showError("No se pudo verificar el mod", err);
      } finally {
        setVerifyProgress(null);
        setBusy(null);
      }
    },
    [addLog, showError]
  );

  const checkWhatsNew = useCallback(
    (version: string) => {
      const clean = version.trim();
      if (!clean) return;
      const entry = whatsNewFor(clean);
      let seen: string | null = null;
      let pending: { version?: string; notes?: string } | null = null;
      try {
        seen = localStorage.getItem(WHATS_NEW_SEEN_KEY);
        const raw = localStorage.getItem(WHATS_NEW_PENDING_KEY);
        if (raw) pending = JSON.parse(raw);
      } catch {
        pending = null;
      }
      const pendingMatches = !!pending && pending.version === clean;
      if (pendingMatches) {
        try {
          localStorage.removeItem(WHATS_NEW_PENDING_KEY);
        } catch {
          // ignorar
        }
      }
      let toShow: WhatsNewEntry | null = null;
      if (entry && (pendingMatches || seen !== clean)) {
        toShow = entry;
      } else if (pendingMatches && !entry && pending?.notes?.trim()) {
        const items = pending.notes
          .split(/\r?\n/)
          .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
          .filter(Boolean);
        if (items.length > 0) {
          toShow = { version: clean, title: `Novedades de la v${clean}`, items };
        }
      }
      try {
        if (toShow || seen !== clean) {
          localStorage.setItem(WHATS_NEW_SEEN_KEY, clean);
        }
      } catch {
        // ignorar
      }
      if (toShow) {
        setWhatsNewEntry(toShow);
        setWhatsNewOpen(true);
        addLog("info", `Mostrando novedades de la v${clean}`);
      }
    },
    [addLog]
  );

  const installLauncherUpdate = useCallback(
    async (update: Update) => {
      setLauncherUpdateStatus("downloading");
      setLauncherUpdateError(null);
      setBanner(null);
      setLauncherUpdateProgress({ downloaded: 0, total: 0 });
      addLog("info", `Descargando actualización del launcher v${update.version}...`);
      try {
        // Recordamos que venimos de una actualización para mostrar las novedades al reiniciar.
        try {
          localStorage.setItem(
            WHATS_NEW_PENDING_KEY,
            JSON.stringify({ version: update.version, notes: update.body?.trim() || "" })
          );
        } catch {
          // ignorar
        }
        let downloaded = 0;
        let total = 0;
        await update.downloadAndInstall(
          (event) => {
            if (event.event === "Started") {
              total = event.data.contentLength ?? 0;
              setLauncherUpdateProgress({ downloaded: 0, total });
            } else if (event.event === "Progress") {
              downloaded += event.data.chunkLength;
              setLauncherUpdateProgress({ downloaded, total });
            } else if (event.event === "Finished") {
              setLauncherUpdateStatus("installing");
              addLog("info", "Descarga lista. Instalando actualización del launcher...");
            }
          },
          { restartAfterInstall: true }
        );
        addLog("ok", "Actualización del launcher instalada. Reiniciando...");
        setLauncherUpdateStatus("installing");
        await relaunch();
      } catch (err) {
        const parts = errorToParts(err);
        const msg = parts.detail ? `${parts.message} — ${parts.detail}` : parts.message;
        setLauncherUpdateStatus("error");
        setLauncherUpdateError(msg);
        addLog("error", `No se pudo actualizar el launcher: ${parts.message}`);
        setBanner({
          kind: "error",
          message: "No se pudo actualizar el launcher",
          detail: msg,
        });
      }
    },
    [addLog]
  );

  const checkLauncherUpdate = useCallback(
    async (opts?: { silent?: boolean; autoInstall?: boolean }) => {
      if (launcherCheckRef.current) return;
      launcherCheckRef.current = true;
      setLauncherUpdateStatus("checking");
      setLauncherUpdateError(null);
      try {
        const update = await check();
        if (update) {
          setLauncherUpdate(update);
          setLauncherUpdateDismissed(false);
          setLauncherUpdateStatus("available");
          addLog("info", `Nueva versión del launcher disponible: v${update.version}`);
          if (opts?.autoInstall) {
            launcherCheckRef.current = false;
            await installLauncherUpdate(update);
            return;
          }
        } else {
          setLauncherUpdate(null);
          setLauncherUpdateStatus("up-to-date");
          if (!opts?.silent) {
            addLog("ok", "El launcher ya está en la última versión");
            setBanner({ kind: "success", message: "El launcher ya está actualizado" });
          }
        }
      } catch (err) {
        const parts = errorToParts(err);
        const msg = parts.detail ? `${parts.message} — ${parts.detail}` : parts.message;
        setLauncherUpdateStatus("error");
        setLauncherUpdateError(msg);
        if (!opts?.silent) {
          addLog("error", `Buscar actualización del launcher: ${parts.message}`);
          setBanner({
            kind: "error",
            message: "No se pudo buscar actualización del launcher",
            detail: msg,
          });
        } else {
          addLog("warn", `No se pudo comprobar la actualización del launcher: ${parts.message}`);
        }
      } finally {
        launcherCheckRef.current = false;
      }
    },
    [addLog, installLauncherUpdate]
  );

  const saveConfigAndRefresh = useCallback(
    async (next: Config, logMessage?: string) => {
      setBusy("save");
      try {
        const saved = await invoke<Config>("save_config", { config: next });
        setConfig(saved);
        setManifestDraft(saved.manifest_url);
        setBanner(null);
        if (logMessage) addLog("info", logMessage);
        await refreshInstall();
        setModReport((prev) => (prev ? null : prev));
        setModError(null);
        setBusy(null);
        if (saved.daybreak_dir && saved.manifest_url) {
          await checkModFor(saved);
        }
        return saved;
      } catch (err) {
        setBusy(null);
        showError("No se pudo guardar la configuración", err);
        return null;
      }
    },
    [addLog, checkModFor, refreshInstall, showError]
  );

  // Inicialización
  useEffect(() => {
    if (initStarted.current) return;
    initStarted.current = true;
    (async () => {
      setBusy("init");
      try {
        const cfg = await invoke<Config>("get_config");
        setManifestDraft(cfg.manifest_url);
        const lp = await invoke<string | null>("get_log_path");
        setLogPath(lp);
        setConfig(cfg);
        setBusy(null);
        try {
          const v = await getVersion();
          setLauncherVersion(v);
          checkWhatsNew(v);
        } catch {
          // sin versión no podemos comparar novedades
        }
        // Buscar actualizacion del launcher en segundo plano (o instalarla si esta activado).
        void checkLauncherUpdate({ silent: true, autoInstall: cfg.auto_update });
        let current = cfg;
        try {
          const det = await invoke<Detection>("detect_paths", { ignoreSaved: false });
          const next = { ...cfg };
          let changed = false;
          if (!next.game_dir && det.game_dir) {
            next.game_dir = det.game_dir;
            changed = true;
          }
          if (!next.daybreak_dir && det.daybreak_dir) {
            next.daybreak_dir = det.daybreak_dir;
            changed = true;
          }
          if (!next.me3_path && det.me3_path) {
            next.me3_path = det.me3_path;
            changed = true;
          }
          if (changed) {
            current = await invoke<Config>("save_config", { config: next });
            setConfig(current);
            addLog("info", "Rutas detectadas y guardadas automáticamente");
          }
        } catch (err) {
          addLog("warn", `Detección automática: ${errorToParts(err).message}`);
        }
        const rep = await invoke<InstallReport>("check_install");
        setReport(rep);
        if (current.daybreak_dir && current.manifest_url) {
          await checkModFor(current);
        } else if (!current.daybreak_dir) {
          setModError("Selecciona la carpeta de DAYBREAK");
        }
      } catch (err) {
        showError("Error al iniciar el launcher", err);
      } finally {
        setBusy(null);
      }
    })();
  }, [addLog, checkLauncherUpdate, checkModFor, checkWhatsNew, showError]);

  const handleToggleAutoUpdate = async (enabled: boolean) => {
    if (!config) return;
    try {
      const saved = await invoke<Config>("save_config", {
        config: { ...config, auto_update: enabled },
      });
      setConfig(saved);
      addLog("info", `Actualización automática del launcher ${enabled ? "activada" : "desactivada"}`);
    } catch (err) {
      showError("No se pudo guardar la preferencia de actualización", err);
    }
  };

  const handleDetect = async () => {
    if (!config) return;
    setBusy("detect");
    setBanner(null);
    try {
      const det = await invoke<Detection>("detect_paths", { ignoreSaved: true });
      const next: Config = {
        ...config,
        game_dir: det.game_dir ?? config.game_dir,
        daybreak_dir: det.daybreak_dir ?? config.daybreak_dir,
        me3_path: det.me3_path ?? config.me3_path,
      };
      const saved = await invoke<Config>("save_config", { config: next });
      setConfig(saved);
      setReport(det.report);
      addLog("ok", "Detección automática completada");
      setBusy(null);
      if (saved.daybreak_dir && saved.manifest_url) {
        await checkModFor(saved);
      } else {
        await refreshInstall();
      }
    } catch (err) {
      setBusy(null);
      showError("Error en la detección automática", err);
    }
  };

  const handleBrowseDir = async (field: "game_dir" | "daybreak_dir") => {
    if (!config) return;
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: field === "game_dir" ? "Selecciona ELDEN RING NIGHTREIGN" : "Selecciona la carpeta de DAYBREAK",
        defaultPath: config[field] ?? undefined,
      });
      if (typeof selected === "string" && selected) {
        await saveConfigAndRefresh({ ...config, [field]: selected }, `Ruta actualizada: ${baseName(selected)}`);
      }
    } catch (err) {
      showError("No se pudo seleccionar la carpeta", err);
    }
  };

  const handleBrowseMe3 = async () => {
    if (!config) return;
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: "Selecciona me3.exe",
        defaultPath: config.me3_path ?? undefined,
        filters: [{ name: "Mod Engine 3", extensions: ["exe"] }],
      });
      if (typeof selected === "string" && selected) {
        await saveConfigAndRefresh({ ...config, me3_path: selected }, "Ruta de me3 actualizada");
      }
    } catch (err) {
      showError("No se pudo seleccionar me3.exe", err);
    }
  };

  const handleSaveManifest = async () => {
    if (!config) return;
    const next = { ...config, manifest_url: manifestDraft.trim() };
    await saveConfigAndRefresh(next, "URL del manifiesto guardada");
  };

  const handleVerify = async () => {
    if (!config) return;
    setBanner(null);
    await refreshInstall().catch((err) => showError("No se pudo comprobar la instalación", err));
    // El botón siempre hace verificación completa (recalcula SHA-256 de todos los archivos).
    await checkModFor(config, true);
  };

  const handleUpdate = async () => {
    if (!config) return;
    setBanner(null);
    setBusy("update");
    setUpdateProgress({
      phase: "downloading",
      bytes_done: 0,
      bytes_total: modReport?.bytes_to_update ?? 0,
      files_done: 0,
      files_total: modReport?.files_to_update.length ?? 0,
      current_file: "",
    });
    addLog("info", "Iniciando actualización del mod...");
    try {
      const summary = await invoke<UpdateSummary>("apply_updates");
      addLog("ok", `Actualización completada: ${summary.updated_files} archivos (${formatBytes(summary.downloaded_bytes)})`);
      setBanner({
        kind: "success",
        message: "Mod actualizado correctamente",
        detail: `Versión ${summary.version}: ${summary.updated_files} archivos actualizados (${formatBytes(summary.downloaded_bytes)}).`,
      });
      setBusy(null);
      setUpdateProgress(null);
      await checkModFor(config);
    } catch (err) {
      setUpdateProgress(null);
      setBusy(null);
      setBanner({ kind: "error", message: "La actualización no se completó", detail: errorToParts(err).detail ?? errorToParts(err).message });
      addLog("error", `Actualización: ${errorToParts(err).message}`);
    }
  };

  const handleLaunch = async () => {
    if (!config) return;
    setBanner(null);
    setBusy("launch");
    addLog("info", "Iniciando juego con DAYBREAK...");
    try {
      const res = await invoke<LaunchResult>("launch_game");
      addLog("ok", res.message);
      setBanner({ kind: "success", message: res.message, detail: res.warning ?? "Daybreak Launcher puede cerrarse o quedarse en segundo plano." });
    } catch (err) {
      const parts = errorToParts(err);
      setBanner({ kind: "error", message: parts.message, detail: parts.detail });
      addLog("error", `No se pudo iniciar el juego: ${parts.message}${parts.detail ? ` — ${parts.detail}` : ""}`);
    } finally {
      setBusy(null);
    }
  };

  const handleOpenLogs = async () => {
    try {
      await invoke("open_logs");
    } catch (err) {
      showError("No se pudo abrir la carpeta de logs", err);
    }
  };

  const handleOpenPath = async (path: string) => {
    try {
      await invoke("open_path", { path });
    } catch (err) {
      showError("No se pudo abrir la carpeta", err);
    }
  };

  const installOk = !!report && report.game.valid && report.daybreak.valid && report.me3.valid;
  const modPending = !!modReport && (!modReport.up_to_date || !modReport.base_ok);
  const modVerified = !!modReport && modReport.up_to_date && modReport.base_ok;
  const isBusy = busy !== null;
  const canLaunch = !!config && installOk && !isBusy && !modPending;

  const hero = useMemo(() => {
    if (busy === "init") return { tone: "neutral", title: "Iniciando launcher…", subtitle: "Cargando configuración y detectando instalación." };
    if (busy === "detect") return { tone: "neutral", title: "Buscando instalación…", subtitle: "Localizando el juego, DAYBREAK y me3." };
    if (busy === "verify") return { tone: "neutral", title: "Verificando archivos…", subtitle: verifyProgress?.current ? `Comprobando ${baseName(verifyProgress.current)}` : "Calculando SHA-256 de los archivos del mod." };
    if (busy === "update") return { tone: "info", title: "Actualizando mod…", subtitle: updateProgress?.current_file ? `Descargando ${baseName(updateProgress.current_file)}` : "Descargando archivos nuevos." };
    if (busy === "launch") return { tone: "info", title: "Lanzando el juego…", subtitle: "Esperando a que aparezca nightreign.exe." };
    if (!report) return { tone: "neutral", title: "Comprobando instalación…", subtitle: "Un momento." };
    if (!installOk) return { tone: "bad", title: "Faltan requisitos para jugar", subtitle: "Revisa las rutas del juego, DAYBREAK y me3 más abajo." };
    if (modPending) return { tone: "warn", title: "Hay una actualización del mod disponible", subtitle: "Pulsa «Actualizar mod» para descargar solo lo necesario." };
    if (modVerified) return { tone: "ok", title: "Todo listo para jugar", subtitle: `Juego, DAYBREAK y mod ${modReport?.version} verificados correctamente.` };
    return { tone: "ok", title: "Instalación lista", subtitle: modError ? "No se pudo verificar el mod contra el servidor; puedes reintentar." : "Puedes iniciar el juego." };
  }, [busy, installOk, modError, modPending, modReport?.version, modVerified, report, updateProgress, verifyProgress]);

  const updatePercent = updateProgress && updateProgress.bytes_total > 0 ? Math.min(100, (updateProgress.bytes_done / updateProgress.bytes_total) * 100) : 0;
  const verifyPercent = verifyProgress && verifyProgress.total > 0 ? Math.min(100, (verifyProgress.done / verifyProgress.total) * 100) : 0;
  const launcherUpdatePercent =
    launcherUpdateProgress.total > 0
      ? Math.min(100, (launcherUpdateProgress.downloaded / launcherUpdateProgress.total) * 100)
      : 0;
  const launcherUpdating = launcherUpdateStatus === "downloading" || launcherUpdateStatus === "installing";
  const showLauncherUpdateBanner =
    !!launcherUpdate &&
    launcherUpdateStatus !== "up-to-date" &&
    launcherUpdateStatus !== "checking" &&
    !(launcherUpdateDismissed && launcherUpdateStatus === "available");

  return (
    <div className="app-shell">
      <div className="bg-glow bg-glow-a" />
      <div className="bg-glow bg-glow-b" />

      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <svg viewBox="0 0 48 48" fill="none">
              <defs>
                <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#ffd58a" />
                  <stop offset="0.55" stopColor="#f59e2f" />
                  <stop offset="1" stopColor="#b64a16" />
                </linearGradient>
              </defs>
              <circle cx="24" cy="24" r="20" stroke="url(#g1)" strokeWidth="2.4" opacity="0.9" />
              <path d="M24 9v8M24 31v8M9 24h8M31 24h8M13.4 13.4l5.7 5.7M28.9 28.9l5.7 5.7M34.6 13.4l-5.7 5.7M19.1 28.9l-5.7 5.7" stroke="url(#g1)" strokeWidth="2.2" strokeLinecap="round" />
              <circle cx="24" cy="24" r="5.2" fill="url(#g1)" />
            </svg>
          </div>
          <div>
            <div className="brand-name">DAYBREAK</div>
            <div className="brand-sub">LAUNCHER · NIGHTREIGN</div>
          </div>
        </div>
        <div className="topbar-right">
          <span className={`version-pill ${modReport ? "has" : ""}`}>
            {modReport ? `Mod ${modReport.version}` : "Mod sin verificar"}
          </span>
          <button
            className="icon-btn"
            title="Configuración"
            type="button"
            onClick={() => {
              setManifestDraft(config?.manifest_url ?? "");
              setSettingsOpen(true);
            }}
          >
            <Icon.Settings />
          </button>
        </div>
      </header>

      <main className="content">
        <section className={`hero tone-${hero.tone}`}>
          <div className="hero-copy">
            <span className="eyebrow">ESTADO GENERAL</span>
            <h1>{hero.title}</h1>
            <p>{hero.subtitle}</p>
          </div>
          <div className="hero-actions">
            <button className="btn btn-ghost" onClick={handleDetect} disabled={isBusy} type="button">
              <Icon.Refresh />
              Detectar rutas
            </button>
          </div>
        </section>

        {showLauncherUpdateBanner && launcherUpdate && (
          <div className={`update-banner update-state-${launcherUpdateStatus}`}>
            <div className="update-icon">
              {launcherUpdating ? <span className="spinner spinner-light" /> : <Icon.Download />}
            </div>
            <div className="update-copy">
              {launcherUpdateStatus === "downloading" && (
                <>
                  <strong>Descargando launcher v{launcherUpdate.version}…</strong>
                  <div className="progress-track update-progress-track">
                    <div
                      className="progress-fill progress-fill-info"
                      style={{ width: `${launcherUpdatePercent}%` }}
                    />
                  </div>
                  <span className="update-sub">
                    {launcherUpdateProgress.total > 0
                      ? `${formatBytes(launcherUpdateProgress.downloaded)} / ${formatBytes(launcherUpdateProgress.total)} · ${launcherUpdatePercent.toFixed(0)}%`
                      : "Iniciando descarga…"}
                  </span>
                </>
              )}
              {launcherUpdateStatus === "installing" && (
                <>
                  <strong>Instalando launcher v{launcherUpdate.version}…</strong>
                  <span className="update-sub">El launcher se reiniciará automáticamente.</span>
                </>
              )}
              {launcherUpdateStatus === "error" && (
                <>
                  <strong>No se pudo actualizar el launcher a v{launcherUpdate.version}</strong>
                  <span className="update-sub">{launcherUpdateError ?? "Error desconocido"}</span>
                </>
              )}
              {launcherUpdateStatus === "available" && (
                <>
                  <strong>Nueva versión del launcher disponible: v{launcherUpdate.version}</strong>
                  <span className="update-sub">{launcherUpdate.body?.trim() || "Incluye mejoras y correcciones."}</span>
                </>
              )}
            </div>
            {launcherUpdateStatus === "available" && (
              <div className="update-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => installLauncherUpdate(launcherUpdate)}
                  disabled={isBusy}
                  type="button"
                >
                  <Icon.Download />
                  Actualizar y reiniciar
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={() => setLauncherUpdateDismissed(true)}
                  type="button"
                >
                  Más tarde
                </button>
              </div>
            )}
            {launcherUpdateStatus === "error" && (
              <div className="update-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => installLauncherUpdate(launcherUpdate)}
                  disabled={launcherUpdating}
                  type="button"
                >
                  Reintentar actualización
                </button>
              </div>
            )}
          </div>
        )}

        {banner && (
          <div className={`banner banner-${banner.kind}`}>
            <div className="banner-icon">{banner.kind === "error" ? <Icon.Alert /> : banner.kind === "success" ? <Icon.Check /> : <Icon.Alert />}</div>
            <div className="banner-copy">
              <strong>{banner.message}</strong>
              {banner.detail && <span>{banner.detail}</span>}
            </div>
            <button className="banner-close" onClick={() => setBanner(null)} type="button" aria-label="Cerrar">
              <Icon.X />
            </button>
          </div>
        )}

        <div className="layout">
          <div className="main-col" ref={mainColRef}>
            {/* Juego */}
            <section className="card step-card">
              <div className="step-number">01</div>
              <div className="step-body">
                <div className="step-head">
                  <div className="step-title">
                    <span className="step-icon"><Icon.Game /></span>
                    <div>
                      <h2>ELDEN RING NIGHTREIGN</h2>
                      <small>Juego base de Steam</small>
                    </div>
                  </div>
                  <StatusBadge ok={!!report?.game.valid} label={report?.game.valid ? "Instalado" : report ? "Revisar" : "…"} />
                </div>
                <PathRow
                  value={report?.game.path || config?.game_dir}
                  placeholder="No se encontró la carpeta del juego"
                  onBrowse={() => handleBrowseDir("game_dir")}
                  onOpen={() => report?.game.path && handleOpenPath(report.game.path)}
                  disabled={isBusy}
                />
                {report?.game.issues.map((issue, i) => (
                  <div className="issue" key={i}><span className="issue-dot" />{issue}</div>
                ))}
              </div>
            </section>

            {/* Daybreak + me3 */}
            <section className="card step-card">
              <div className="step-number">02</div>
              <div className="step-body">
                <div className="step-head">
                  <div className="step-title">
                    <span className="step-icon"><Icon.Package /></span>
                    <div>
                      <h2>DAYBREAK + Mod Engine 3</h2>
                      <small>{report?.daybreak.profile_name ? `Perfil: ${report.daybreak.profile_name}` : "Instalación del mod loader"}</small>
                    </div>
                  </div>
                  <StatusBadge
                    ok={!!report?.daybreak.valid && !!report?.me3.valid}
                    label={report ? (report.daybreak.valid && report.me3.valid ? "OK" : "Revisar") : "…"}
                  />
                </div>
                <div className="path-block">
                  <span className="path-label">Carpeta DAYBREAK</span>
                  <PathRow
                    value={report?.daybreak.path || config?.daybreak_dir}
                    placeholder="No se encontró la carpeta de DAYBREAK"
                    onBrowse={() => handleBrowseDir("daybreak_dir")}
                    onOpen={() => report?.daybreak.path && handleOpenPath(report.daybreak.path)}
                    disabled={isBusy}
                  />
                </div>
                <div className="path-block">
                  <span className="path-label">me3.exe</span>
                  <PathRow
                    value={report?.me3.path || config?.me3_path}
                    placeholder="No se encontró me3.exe"
                    onBrowse={handleBrowseMe3}
                    onOpen={() => report?.me3.path && handleOpenPath(report.me3.path)}
                    disabled={isBusy}
                  />
                </div>
                {report?.daybreak.issues.map((issue, i) => (
                  <div className="issue" key={`d-${i}`}><span className="issue-dot" />{issue}</div>
                ))}
                {report?.me3.issues.map((issue, i) => (
                  <div className="issue" key={`m-${i}`}><span className="issue-dot" />{issue}</div>
                ))}
                {config?.manifest_url && (
                  <div className="base-note">
                    <span className="dot-sep" />
                    <span>Requiere DAYBREAK 2.1.9 Hotfix-1 instalado. El launcher solo gestiona el parche del mod.</span>
                  </div>
                )}
              </div>
            </section>

            {/* Mod */}
            <section className="card step-card mod-card">
              <div className="step-number">03</div>
              <div className="step-body">
                <div className="step-head">
                  <div className="step-title">
                    <span className="step-icon"><Icon.Shield /></span>
                    <div>
                      <h2>Mod · Skin Overhaul</h2>
                      <small>{modReport ? `${modReport.name} · versión ${modReport.version}` : "Parche de skins y textos"}</small>
                    </div>
                  </div>
                  {modReport ? (
                    <StatusBadge ok={modVerified} label={modVerified ? "Al día" : modPending ? "Actualización" : "Revisar"} />
                  ) : (
                    <span className="badge badge-neutral">{busy === "verify" ? "Verificando…" : "Sin verificar"}</span>
                  )}
                </div>

                {modReport && (
                  <>
                    <div className="stats-grid">
                      <div className="stat">
                        <span className="stat-label">Archivos correctos</span>
                        <strong>{modReport.files_ok}<em>/{modReport.files_total}</em></strong>
                      </div>
                      <div className="stat">
                        <span className="stat-label">Faltantes</span>
                        <strong className={modReport.missing_count > 0 ? "warn-text" : ""}>{modReport.missing_count}</strong>
                      </div>
                      <div className="stat">
                        <span className="stat-label">Distintos / dañados</span>
                        <strong className={modReport.mismatched_count > 0 ? "warn-text" : ""}>{modReport.mismatched_count}</strong>
                      </div>
                      <div className="stat">
                        <span className="stat-label">Tamaño total</span>
                        <strong>{formatBytes(modReport.bytes_total)}</strong>
                      </div>
                    </div>

                    {!modReport.base_ok && (
                      <div className="base-warning">
                        <strong>Faltan archivos base de DAYBREAK ({modReport.base_missing.length}):</strong>
                        <ul>
                          {modReport.base_missing.slice(0, 5).map((m, i) => <li key={i}>{m}</li>)}
                          {modReport.base_missing.length > 5 && <li>… y {modReport.base_missing.length - 5} más</li>}
                        </ul>
                        <span>Instala DAYBREAK 2.1.9 Hotfix-1 completo en esa carpeta y vuelve a verificar.</span>
                      </div>
                    )}

                    {modPending && modReport.files_to_update.length > 0 && (
                      <div className="pending-box">
                        <div className="pending-head">
                          <span>Se descargarán <strong>{formatBytes(modReport.bytes_to_update)}</strong> en {modReport.files_to_update.length} archivo{modReport.files_to_update.length === 1 ? "" : "s"}.</span>
                        </div>
                        <div className="pending-list">
                          {modReport.files_to_update.slice(0, 4).map((f) => (
                            <div className="pending-item" key={f.path}>
                              <code>{f.path}</code>
                              <span className="reason-tag">
                                {f.reason === "missing" ? "Falta" : f.reason === "size" ? "Tamaño" : "SHA-256"}
                              </span>
                              <span className="pending-size">{formatBytes(f.size)}</span>
                            </div>
                          ))}
                          {modReport.files_to_update.length > 4 && (
                            <div className="pending-more">… y {modReport.files_to_update.length - 4} archivos más</div>
                          )}
                        </div>
                      </div>
                    )}

                    {modVerified && (
                      <div className="ok-note">
                        <span className="ok-dot" /> Todos los archivos del mod coinciden con el manifiesto.
                      </div>
                    )}
                  </>
                )}

                {modError && !modReport && (
                  <div className="mod-error">
                    <Icon.Alert />
                    <span>{modError}</span>
                  </div>
                )}

                {busy === "verify" && (
                  <div className="progress-block">
                    <div className="progress-head">
                      <span>{verifyProgress?.current ? `Comprobando ${baseName(verifyProgress.current)}` : "Verificando archivos…"}</span>
                      <span>{verifyProgress?.total ? `${verifyProgress.done}/${verifyProgress.total}` : "…"}</span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${verifyPercent}%` }} />
                    </div>
                  </div>
                )}

                {busy === "update" && updateProgress && (
                  <div className="progress-block">
                    <div className="progress-head">
                      <span>{updateProgress.current_file ? `Descargando ${baseName(updateProgress.current_file)}` : "Preparando descarga…"}</span>
                      <span>{formatBytes(updateProgress.bytes_done)} / {formatBytes(updateProgress.bytes_total)}</span>
                    </div>
                    <div className="progress-track progress-track-lg">
                      <div className="progress-fill progress-fill-info" style={{ width: `${updatePercent}%` }} />
                    </div>
                    <div className="progress-sub">
                      {updateProgress.files_done}/{updateProgress.files_total} archivos · {updatePercent.toFixed(0)}%
                    </div>
                  </div>
                )}

                <div className="card-actions">
                  <button
                    className="btn btn-ghost"
                    onClick={handleVerify}
                    disabled={isBusy || !config?.daybreak_dir}
                    type="button"
                    title="Recalcula el SHA-256 de todos los archivos del mod (verificación completa)"
                  >
                    <Icon.Refresh />
                    Verificar mod (completo)
                  </button>
                  {modPending && modReport.files_to_update.length > 0 && (
                    <button className="btn btn-primary" onClick={handleUpdate} disabled={isBusy} type="button">
                      <Icon.Download />
                      Actualizar mod ({formatBytes(modReport.bytes_to_update)})
                    </button>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Columna derecha: consola */}
          <aside className="side-col">
            <section className="console-card">
              <div className="console-head">
                <div>
                  <span className="eyebrow">ACTIVIDAD</span>
                  <h3>Registro</h3>
                </div>
                {logPath && (
                  <button className="link-btn" onClick={handleOpenLogs} type="button" title={logPath}>
                    Abrir logs
                  </button>
                )}
              </div>
              <div className="console-log" ref={consoleLogRef}>
                {logs.length === 0 && <div className="log-empty">Sin actividad todavía.</div>}
                {logs.map((entry, i) => (
                  <div className={`log-line log-${entry.level}`} key={i}>
                    <span className="log-time">{entry.time}</span>
                    <span className="log-msg">{entry.message}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="launch-card">
              <div className="launch-info">
                <span className="eyebrow">LISTO PARA JUGAR</span>
                <p>
                  {!installOk
                    ? "Completa los pasos 01 y 02."
                    : modPending
                      ? "Actualiza el mod antes de iniciar."
                      : modVerified
                        ? "Todo verificado. Buen viaje, Nocturno."
                        : "Instalación verificada. Puedes iniciar."}
                </p>
              </div>
              <button className="btn btn-play" onClick={handleLaunch} disabled={!canLaunch} type="button">
                {busy === "launch" ? <span className="spinner" /> : <Icon.Play />}
                {busy === "launch" ? "Iniciando…" : "Jugar"}
              </button>
            </section>
          </aside>
        </div>
      </main>

      {whatsNewOpen && whatsNewEntry && (
        <div className="modal-backdrop" onClick={() => setWhatsNewOpen(false)}>
          <div className="modal whats-new-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="eyebrow">NOVEDADES · v{whatsNewEntry.version}</span>
                <h2>{whatsNewEntry.title}</h2>
              </div>
              <button className="icon-btn" onClick={() => setWhatsNewOpen(false)} type="button" aria-label="Cerrar">
                <Icon.X />
              </button>
            </div>
            <p className="whats-new-lead">El launcher se actualizó. Esto es lo nuevo:</p>
            <ul className="whats-new-list">
              {whatsNewEntry.items.map((item, i) => (
                <li key={i}>
                  <span className="whats-new-bullet"><Icon.Check /></span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <div className="modal-footer whats-new-footer">
              <span className="whats-new-note">¡Gracias por usar Daybreak Launcher!</span>
              <div className="modal-footer-actions">
                <button className="btn btn-primary" onClick={() => setWhatsNewOpen(false)} type="button">
                  ¡A jugar!
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {settingsOpen && config && (
        <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="eyebrow">CONFIGURACIÓN</span>
                <h2>Opciones del launcher</h2>
              </div>
              <button className="icon-btn" onClick={() => setSettingsOpen(false)} type="button" aria-label="Cerrar">
                <Icon.X />
              </button>
            </div>

            <div className="form-group">
              <label>Launcher</label>
              <div className="updater-box">
                <div className="updater-info">
                  <div className="updater-title">
                    <strong>Daybreak Launcher</strong>
                    <span className="updater-version">v{launcherVersion || "?"}</span>
                    {launcherUpdateStatus === "available" && (
                      <span className="updater-new">nueva v{launcherUpdate?.version}</span>
                    )}
                  </div>
                  <small className="updater-status">
                    {launcherUpdateStatus === "checking" && "Buscando actualizaciones…"}
                    {launcherUpdateStatus === "available" &&
                      (launcherUpdate?.body?.trim() || "Hay una actualización disponible.")}
                    {launcherUpdateStatus === "up-to-date" && "Estás en la última versión."}
                    {launcherUpdateStatus === "downloading" &&
                      `Descargando v${launcherUpdate?.version}… ${launcherUpdatePercent.toFixed(0)}%`}
                    {launcherUpdateStatus === "installing" && "Instalando actualización…"}
                    {launcherUpdateStatus === "error" && (launcherUpdateError ?? "No se pudo comprobar la actualización.")}
                    {launcherUpdateStatus === "idle" && "Se comprueba automáticamente al iniciar."}
                  </small>
                  {launcherUpdateStatus === "downloading" && (
                    <div className="progress-track update-progress-track">
                      <div
                        className="progress-fill progress-fill-info"
                        style={{ width: `${launcherUpdatePercent}%` }}
                      />
                    </div>
                  )}
                </div>
                <div className="updater-actions">
                  {launcherUpdate && (launcherUpdateStatus === "available" || launcherUpdateStatus === "error") && (
                    <button
                      className="btn btn-primary"
                      onClick={() => installLauncherUpdate(launcherUpdate)}
                      disabled={launcherUpdating}
                      type="button"
                    >
                      <Icon.Download />
                      Actualizar y reiniciar
                    </button>
                  )}
                  {whatsNewFor(launcherVersion) && (
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        setWhatsNewEntry(whatsNewFor(launcherVersion));
                        setWhatsNewOpen(true);
                      }}
                      type="button"
                    >
                      <Icon.Sparkle />
                      Novedades
                    </button>
                  )}
                  <button
                    className="btn btn-ghost"
                    onClick={() => checkLauncherUpdate({ silent: false })}
                    disabled={
                      launcherUpdateStatus === "checking" ||
                      launcherUpdateStatus === "downloading" ||
                      launcherUpdateStatus === "installing"
                    }
                    type="button"
                  >
                    <Icon.Refresh />
                    {launcherUpdateStatus === "checking" ? "Buscando…" : "Buscar actualización"}
                  </button>
                </div>
              </div>
              <label className="toggle-row">
                <input
                  type="checkbox"
                  checked={config.auto_update}
                  onChange={(e) => handleToggleAutoUpdate(e.target.checked)}
                />
                <span>
                  Instalar automáticamente actualizaciones del launcher al iniciar
                  <small>Si está desactivado, solo se muestra la notificación con el botón para actualizar.</small>
                </span>
              </label>
            </div>

            <div className="form-group">
              <label htmlFor="manifest-url">URL del manifiesto</label>
              <div className="input-row">
                <input
                  id="manifest-url"
                  className="text-input"
                  value={manifestDraft}
                  onChange={(e) => setManifestDraft(e.target.value)}
                  placeholder="https://raw.githubusercontent.com/…/manifest.json"
                  spellCheck={false}
                />
                <button className="btn btn-primary" onClick={handleSaveManifest} disabled={isBusy || manifestDraft.trim() === config.manifest_url} type="button">
                  Guardar
                </button>
              </div>
              <small className="field-hint">
                El manifiesto indica qué archivos debe tener el mod y desde dónde descargarlos. Se verifica en cada inicio.
              </small>
            </div>

            <div className="form-group">
              <label>Rutas detectadas</label>
              <div className="settings-paths">
                <div><span>Juego</span><code>{config.game_dir ?? "—"}</code></div>
                <div><span>DAYBREAK</span><code>{config.daybreak_dir ?? "—"}</code></div>
                <div><span>me3</span><code>{config.me3_path ?? "—"}</code></div>
              </div>
            </div>

            <div className="modal-footer">
              {logPath && <code className="log-path">{logPath}</code>}
              <div className="modal-footer-actions">
                <button className="btn btn-ghost" onClick={handleOpenLogs} type="button">
                  Abrir carpeta de logs
                </button>
                <button className="btn btn-ghost" onClick={() => setSettingsOpen(false)} type="button">
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
