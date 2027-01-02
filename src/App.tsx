import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  Config,
  Detection,
  Diagnostics,
  FullReport,
  FullRepairProgress,
  FullRepairSummary,
  InstallReport,
  LaunchResult,
  LogEntry,
  ModReport,
  ProfileMod,
  ProfileMods,
  RestoreProfileResult,
  RuntimeStatus,
  UpdateProgress,
  UpdateSummary,
  VerifyProgress,
  errorToParts,
  formatBytes,
} from "./types";
import { whatsNewFor, WhatsNewEntry } from "./whatsNew";

const WHATS_NEW_SEEN_KEY = "daybreak.whatsNew.seen";
const WHATS_NEW_PENDING_KEY = "daybreak.whatsNew.pending";

const LAUNCH_ERROR_CODES = new Set([
  "launch_not_ready",
  "launch_failed",
  "game_exited_early",
  "game_already_running",
  "steam_not_running",
  "close_failed",
]);

type BusyKind = "init" | "detect" | "save" | "verify" | "update" | "launch" | "full-check" | "full-repair" | null;
type LauncherUpdateStatus = "idle" | "checking" | "available" | "up-to-date" | "downloading" | "installing" | "error";

interface Banner {
  kind: "error" | "success" | "warn";
  message: string;
  detail?: string;
  code?: string;
}

function nowTime(): string {
  return new Date().toLocaleTimeString("es-AR", { hour12: false });
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function formatPublishedDate(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 s";
  if (seconds < 60) return `${Math.ceil(seconds)} s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) return `${mins} min ${secs.toString().padStart(2, "0")} s`;
  const hours = Math.floor(mins / 60);
  return `${hours} h ${(mins % 60).toString().padStart(2, "0")} min`;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback para WebViews sin permiso de clipboard.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function diagnosticsToText(d: Diagnostics | null): string {
  if (!d) return "Sin diagnóstico disponible.";
  return [
    `Daybreak Launcher v${d.launcher_version}`,
    `Juego en ejecución: ${d.game_running ? "sí" : "no"}`,
    `Steam abierto: ${d.steam_running ? "sí" : "no"}`,
    `Juego: ${d.game_dir ?? "—"}`,
    `DAYBREAK: ${d.daybreak_dir ?? "—"}`,
    `me3: ${d.me3_path ?? "—"}`,
    `Perfil: ${d.profile_path ?? "—"}`,
    `Modo seguro: ${d.safe_mode ? "sí" : "no"}`,
    `Mods desactivados: ${d.disabled_natives.length > 0 ? d.disabled_natives.join(", ") : "ninguno"}`,
    `Snapshot completo: ${d.full_snapshot_version ?? "sin revisar"}${
      d.full_snapshot_version
        ? ` (${d.full_missing_count ?? 0} faltantes, ${d.full_mismatched_count ?? 0} distintos)`
        : ""
    }`,
    ...(d.full_sample.length > 0
      ? [`Instalación completa — faltantes/distintos (muestra): ${d.full_sample.join(", ")}`]
      : []),
    `Log del launcher: ${d.launcher_log ?? "—"}`,
    `Salida de me3: ${d.me3_output_log}`,
    `Último log de me3: ${d.latest_me3_log ?? "—"}`,
    `Último crash dump: ${d.latest_crash_dump ?? "—"}`,
  ].join("\n");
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
  Search: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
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
  Stop: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="2.2" />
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
  Activity: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12h4l2.5-7 4.5 14 2.5-7H21" />
    </svg>
  ),
  Sliders: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  ),
  Copy: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </svg>
  ),
  Steam: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <circle cx="15.3" cy="8.7" r="2.1" />
      <circle cx="8.2" cy="15.4" r="1.5" />
      <path d="m9.5 14.5 4.2-4.2" />
    </svg>
  ),
  Layers: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m12 3 9 4.8-9 4.8-9-4.8L12 3Z" />
      <path d="m3 12.4 9 4.8 9-4.8" />
      <path d="m3 16.6 9 4.8 9-4.8" />
    </svg>
  ),
};

const BG_STARS = Array.from({ length: 110 }, (_, i) => ({
  x: (i * 97 + 53) % 1200,
  y: (i * 57 + 29) % 430,
  r: i % 11 === 0 ? 1.9 : i % 5 === 0 ? 1.4 : 0.9,
  o: 0.25 + ((i * 37) % 60) / 100,
}));

const BG_EMBERS = Array.from({ length: 46 }, (_, i) => ({
  x: 80 + ((i * 83) % 1060),
  y: 300 + ((i * 71) % 330),
  r: 1 + (i % 3),
  o: 0.25 + ((i * 29) % 55) / 100,
}));

/**
 * Fondo atmosférico estilo Nightreign dibujado en SVG (árbol gigante, luna,
 * montañas y siluetas). Vive detrás de la interfaz con un velo oscuro para
 * que el texto siempre se lea bien.
 */
function BackgroundArt() {
  return (
    <svg className="bg-art" viewBox="0 0 1200 675" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="bgSky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0a1024" />
          <stop offset="0.45" stopColor="#141b36" />
          <stop offset="0.78" stopColor="#2a2440" />
          <stop offset="1" stopColor="#3d2b3d" />
        </linearGradient>
        <radialGradient id="bgTreeGlow" cx="0.5" cy="0.42" r="0.55">
          <stop offset="0" stopColor="#ffd98f" stopOpacity="0.5" />
          <stop offset="0.55" stopColor="#f2a94e" stopOpacity="0.18" />
          <stop offset="1" stopColor="#f2a94e" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="bgFade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#05070d" stopOpacity="0.25" />
          <stop offset="0.55" stopColor="#05070d" stopOpacity="0.45" />
          <stop offset="1" stopColor="#05070d" stopOpacity="0.82" />
        </linearGradient>
        <filter id="bgSoft" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
      </defs>

      <rect width="1200" height="675" fill="url(#bgSky)" />
      {BG_STARS.map((s, i) => (
        <circle key={`star-${i}`} cx={s.x} cy={s.y} r={s.r} fill="#ffffff" opacity={s.o} />
      ))}
      <circle cx="1015" cy="92" r="86" fill="#f4ecd2" opacity="0.14" filter="url(#bgSoft)" />
      <circle cx="1015" cy="92" r="40" fill="#efe7cd" opacity="0.9" />
      <circle cx="1000" cy="82" r="7" fill="#ddd2b2" opacity="0.7" />
      <circle cx="1029" cy="104" r="5" fill="#ddd2b2" opacity="0.6" />

      <polygon points="0,470 160,355 330,452 520,322 700,448 900,338 1200,470 1200,675 0,675" fill="#131b31" opacity="0.75" />
      <polygon points="0,540 220,438 430,525 640,415 860,520 1060,442 1200,520 1200,675 0,675" fill="#0b1120" opacity="0.92" />

      {/* Árbol gigante */}
      <g>
        <ellipse cx="905" cy="225" rx="355" ry="215" fill="url(#bgTreeGlow)" />
        <ellipse cx="905" cy="205" rx="205" ry="105" fill="#f6b45c" opacity="0.22" filter="url(#bgSoft)" />
        <ellipse cx="815" cy="178" rx="120" ry="58" fill="#ffd98f" opacity="0.3" filter="url(#bgSoft)" />
        <ellipse cx="1005" cy="165" rx="130" ry="62" fill="#f2a94e" opacity="0.26" filter="url(#bgSoft)" />
        <path d="M892 675 C900 540 905 430 912 330 C916 280 920 235 928 185" fill="none" stroke="#0a0d17" strokeWidth="34" strokeLinecap="round" />
        <path d="M918 360 C860 320 790 300 720 305 M922 310 C985 265 1055 250 1128 262 M926 250 C870 205 800 190 735 205 M930 232 C995 195 1070 185 1140 205" fill="none" stroke="#0a0d17" strokeWidth="13" strokeLinecap="round" />
        <path d="M918 380 C880 420 835 445 790 455 M924 350 C965 395 1010 420 1060 432" fill="none" stroke="#0a0d17" strokeWidth="10" strokeLinecap="round" />
      </g>

      <polygon points="0,600 260,528 520,596 760,520 980,588 1200,545 1200,675 0,675" fill="#070a12" />
      <polygon points="0,638 360,572 720,632 1200,592 1200,675 0,675" fill="#04060b" />

      {/* Siluetas de héroes */}
      <g fill="#020308">
        <path d="M505 618 L522 548 L530 540 L538 548 L552 618 L538 626 L528 600 L518 626 Z" />
        <circle cx="531" cy="532" r="9" />
        <path d="M552 604 L566 552 L575 560 L584 604 Z" />
        <circle cx="575" cy="545" r="7" />
        <path d="M470 610 L482 562 L490 570 L498 610 Z" />
        <circle cx="490" cy="555" r="6.5" />
      </g>
      {BG_EMBERS.map((e, i) => (
        <circle key={`ember-${i}`} cx={e.x} cy={e.y} r={e.r} fill="#ffb95e" opacity={e.o} />
      ))}
      <rect width="1200" height="675" fill="url(#bgFade)" />
    </svg>
  );
}

function StatusBadge({ ok, label, warn }: { ok: boolean; label?: string; warn?: boolean }) {
  return (
    <span className={`badge ${ok ? "badge-ok" : warn ? "badge-warn" : "badge-bad"}`}>
      <span className="badge-icon">{ok ? <Icon.Check /> : <Icon.Alert />}</span>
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
  copyKey,
  onCopy,
  copiedKey,
}: {
  value: string | null | undefined;
  placeholder: string;
  onBrowse?: () => void;
  onOpen?: () => void;
  disabled?: boolean;
  copyKey?: string;
  onCopy?: (text: string, key: string) => void;
  copiedKey?: string | null;
}) {
  const hasValue = !!value && value.trim().length > 0;
  return (
    <div className="path-row">
      <code className={`path-value ${hasValue ? "" : "empty"}`} title={value ?? ""}>
        {hasValue ? value : placeholder}
      </code>
      <div className="path-actions">
        {hasValue && onCopy && copyKey && (
          <button className="link-btn" onClick={() => onCopy(value!, copyKey)} disabled={disabled} type="button">
            {copiedKey === copyKey ? "¡Copiado!" : "Copiar"}
          </button>
        )}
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

function ToggleSwitch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <label className={`switch ${disabled ? "is-disabled" : ""}`} aria-label={label}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
      />
      <span className="switch-track">
        <span className="switch-thumb" />
      </span>
    </label>
  );
}

export default function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [report, setReport] = useState<InstallReport | null>(null);
  const [modReport, setModReport] = useState<ModReport | null>(null);
  const [modError, setModError] = useState<string | null>(null);
  const [fullReport, setFullReport] = useState<FullReport | null>(null);
  const [fullError, setFullError] = useState<string | null>(null);
  const [fullProgress, setFullProgress] = useState<FullRepairProgress | null>(null);
  const [confirmFullRepair, setConfirmFullRepair] = useState(false);
  const [profileMods, setProfileMods] = useState<ProfileMods | null>(null);
  const [modsError, setModsError] = useState<string | null>(null);
  const [modsBusy, setModsBusy] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<RuntimeStatus>({ game_running: false, game_pid: null, steam_running: false });
  const [steamBusy, setSteamBusy] = useState(false);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<BusyKind>("init");
  const [verifyProgress, setVerifyProgress] = useState<VerifyProgress | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [updateSpeed, setUpdateSpeed] = useState(0);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [manifestDraft, setManifestDraft] = useState("");
  const [fullManifestDraft, setFullManifestDraft] = useState("");
  const [logPath, setLogPath] = useState<string | null>(null);
  const [launcherVersion, setLauncherVersion] = useState<string>("");
  const [launcherUpdate, setLauncherUpdate] = useState<Update | null>(null);
  const [launcherUpdateStatus, setLauncherUpdateStatus] = useState<LauncherUpdateStatus>("idle");
  const [launcherUpdateProgress, setLauncherUpdateProgress] = useState({ downloaded: 0, total: 0 });
  const [launcherUpdateError, setLauncherUpdateError] = useState<string | null>(null);
  const [launcherUpdateDismissed, setLauncherUpdateDismissed] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [whatsNewEntry, setWhatsNewEntry] = useState<WhatsNewEntry | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closingGame, setClosingGame] = useState(false);
  const [confirmRestoreProfile, setConfirmRestoreProfile] = useState(false);
  const [profileRestoring, setProfileRestoring] = useState(false);
  const consoleLogRef = useRef<HTMLDivElement | null>(null);
  const mainColRef = useRef<HTMLDivElement | null>(null);
  const initStarted = useRef(false);
  const launcherCheckRef = useRef(false);
  const copiedTimer = useRef<number | null>(null);
  const confirmTimer = useRef<number | null>(null);
  const restoreConfirmTimer = useRef<number | null>(null);
  const fullConfirmTimer = useRef<number | null>(null);
  const prevGameRunning = useRef(false);
  const updateMeter = useRef({ lastBytes: 0, lastTime: 0, speed: 0 });

  const addLog = useCallback((level: LogEntry["level"], message: string) => {
    setLogs((prev) => [...prev.slice(-299), { time: nowTime(), level, message }]);
  }, []);

  const flashCopied = useCallback((key: string) => {
    setCopiedKey(key);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopiedKey(null), 1800);
  }, []);

  const showError = useCallback(
    (title: string, err: unknown, log = true) => {
      const parts = errorToParts(err);
      setBanner({
        kind: "error",
        message: title,
        detail: parts.detail ? `${parts.message} — ${parts.detail}` : parts.message,
        code: parts.code,
      });
      if (log) addLog("error", `${title}: ${parts.message}${parts.detail ? ` (${parts.detail})` : ""}`);
    },
    [addLog]
  );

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
      listen<UpdateProgress>("update-progress", (event) => {
        const payload = event.payload;
        setUpdateProgress(payload);
        const now = performance.now();
        const meter = updateMeter.current;
        if (payload.phase === "done") {
          updateMeter.current = { lastBytes: payload.bytes_done, lastTime: now, speed: 0 };
          setUpdateSpeed(0);
          return;
        }
        if (meter.lastTime === 0) {
          updateMeter.current = { lastBytes: payload.bytes_done, lastTime: now, speed: 0 };
          return;
        }
        const dt = (now - meter.lastTime) / 1000;
        if (dt >= 0.15) {
          const delta = payload.bytes_done - meter.lastBytes;
          if (delta >= 0) {
            const instant = delta / dt;
            const smoothed = meter.speed > 0 ? meter.speed * 0.7 + instant * 0.3 : instant;
            updateMeter.current = { lastBytes: payload.bytes_done, lastTime: now, speed: smoothed };
            setUpdateSpeed(smoothed);
          } else {
            updateMeter.current = { lastBytes: payload.bytes_done, lastTime: now, speed: 0 };
            setUpdateSpeed(0);
          }
        }
      }),
      listen<VerifyProgress>("verify-progress", (event) => setVerifyProgress(event.payload)),
      listen<FullRepairProgress>("full-repair-progress", (event) => setFullProgress(event.payload)),
    ];
    return () => {
      unlisteners.forEach((p) => {
        p.then((unlisten) => unlisten()).catch(() => {});
      });
    };
  }, []);

  const refreshInstall = useCallback(async () => {
    const rep = await invoke<InstallReport>("check_install");
    setReport(rep);
    return rep;
  }, []);

  const refreshProfileMods = useCallback(async () => {
    try {
      const pm = await invoke<ProfileMods>("get_profile_mods");
      setProfileMods(pm);
      setModsError(null);
      return pm;
    } catch (err) {
      const parts = errorToParts(err);
      setProfileMods(null);
      setModsError(parts.message);
      return null;
    }
  }, []);

  const refreshRuntime = useCallback(async () => {
    try {
      const st = await invoke<RuntimeStatus>("get_runtime_status");
      setRuntime(st);
      return st;
    } catch {
      return null;
    }
  }, []);

  const refreshDiagnostics = useCallback(async () => {
    try {
      const diag = await invoke<Diagnostics>("get_diagnostics");
      setDiagnostics(diag);
      return diag;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const st = await invoke<RuntimeStatus>("get_runtime_status");
        if (alive) setRuntime(st);
      } catch {
        // ignorar
      }
    };
    tick();
    const id = window.setInterval(tick, 3000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const was = prevGameRunning.current;
    if (was && !runtime.game_running) {
      addLog("info", "El juego se cerró.");
      void refreshDiagnostics();
    }
    prevGameRunning.current = runtime.game_running;
  }, [runtime.game_running, addLog, refreshDiagnostics]);

  useEffect(() => {
    return () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      if (restoreConfirmTimer.current) window.clearTimeout(restoreConfirmTimer.current);
      if (fullConfirmTimer.current) window.clearTimeout(fullConfirmTimer.current);
    };
  }, []);

  const checkModFor = useCallback(
    async (cfg: Config, force = false) => {
      if (!cfg.daybreak_dir) {
        setModReport(null);
        setModError("Seleccioná la carpeta de DAYBREAK");
        return;
      }
      if (!cfg.manifest_url.trim()) {
        setModReport(null);
        setModError("Configurá la URL del manifiesto en Configuración");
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
              ? `Verificación rápida: ${result.files_total} archivos sin cambios (versión ${result.version}). Usá «Verificar mod» para recalcular SHA-256.`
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

  const checkFullFor = useCallback(
    async (cfg: Config, opts?: { forceHash?: boolean; silent?: boolean }) => {
      if (!cfg.daybreak_dir) {
        setFullReport(null);
        setFullError("Seleccioná la carpeta de DAYBREAK");
        return null;
      }
      if (!cfg.full_manifest_url.trim()) {
        setFullReport(null);
        setFullError("Configurá la URL del snapshot completo en Configuración");
        return null;
      }
      setBusy("full-check");
      setFullError(null);
      try {
        const result = await invoke<FullReport>("check_full_install", {
          forceHash: opts?.forceHash ?? false,
        });
        setFullReport(result);
        if (result.up_to_date) {
          addLog(
            "ok",
            `Instalación completa verificada${result.checked_hashes ? " (SHA-256)" : ""}: ${result.files_total} archivos OK (snapshot ${result.version})`
          );
        } else {
          addLog(
            "warn",
            `Instalación completa: ${result.files_ok}/${result.files_total} archivos OK, ${result.missing_count} faltantes, ${result.mismatched_count} distintos. Se descargarán ${formatBytes(result.part_bytes_to_download)} en ${result.parts_needed.length} parte(s).`
          );
        }
        return result;
      } catch (err) {
        setFullReport(null);
        const parts = errorToParts(err);
        const msg = parts.detail ? `${parts.message} — ${parts.detail}` : parts.message;
        setFullError(msg);
        if (opts?.silent) {
          addLog("warn", `No se pudo revisar la instalación completa: ${parts.message}`);
        } else {
          showError("No se pudo revisar la instalación completa", err);
        }
        return null;
      } finally {
        setBusy(null);
      }
    },
    [addLog, showError]
  );

  const runFullRepair = useCallback(
    async (forceHash = false): Promise<boolean> => {
      if (!config) return false;
      setBanner(null);
      setConfirmFullRepair(false);
      setBusy("full-repair");
      setFullProgress({
        phase: "downloading",
        bytes_done: 0,
        bytes_total: fullReport?.part_bytes_to_download ?? 0,
        files_done: 0,
        files_total: fullReport?.bytes_to_repair ? (fullReport.missing_count + fullReport.mismatched_count) : 0,
        parts_done: 0,
        parts_total: fullReport?.parts_needed.length ?? 0,
        current_file: "",
      });
      addLog("info", "Reparando la instalación completa de DAYBREAK…");
      try {
        const summary = await invoke<FullRepairSummary>("repair_full_install", { forceHash });
        addLog(
          "ok",
          `Reparación completa: ${summary.repaired_files} archivos restaurados (${formatBytes(summary.downloaded_bytes)} en ${summary.parts_downloaded} parte(s), snapshot ${summary.version})`
        );
        setBanner({
          kind: "success",
          message: "Instalación completa reparada",
          detail: summary.backup_path
            ? `Se restauraron ${summary.repaired_files} archivos. Los anteriores quedaron respaldados en ${summary.backup_path}.`
            : `Se restauraron ${summary.repaired_files} archivos desde el snapshot ${summary.version}.`,
        });
        setFullProgress(null);
        await refreshInstall();
        await refreshProfileMods();
        void refreshDiagnostics();
        const checked = await checkFullFor(config, { silent: true });
        if (checked?.up_to_date) {
          await checkModFor(config, false);
        }
        return true;
      } catch (err) {
        const parts = errorToParts(err);
        setFullProgress(null);
        setBanner({
          kind: "error",
          message: "No se pudo reparar la instalación completa",
          detail: parts.detail ?? parts.message,
          code: parts.code,
        });
        addLog("error", `Reparación completa: ${parts.message}${parts.detail ? ` — ${parts.detail}` : ""}`);
        setBusy(null);
        return false;
      }
    },
    [addLog, checkFullFor, checkModFor, config, fullReport, refreshDiagnostics, refreshInstall, refreshProfileMods]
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
        setFullManifestDraft(saved.full_manifest_url);
        setBanner(null);
        if (logMessage) addLog("info", logMessage);
        await refreshInstall();
        await refreshProfileMods();
        void refreshDiagnostics();
        setModReport((prev) => (prev ? null : prev));
        setModError(null);
        setFullReport(null);
        setFullError(null);
        setBusy(null);
        if (saved.daybreak_dir && saved.manifest_url) {
          await checkModFor(saved);
        }
        if (saved.daybreak_dir && saved.full_manifest_url) {
          await checkFullFor(saved, { silent: true });
        }
        return saved;
      } catch (err) {
        setBusy(null);
        showError("No se pudo guardar la configuración", err);
        return null;
      }
    },
    [addLog, checkFullFor, checkModFor, refreshDiagnostics, refreshInstall, refreshProfileMods, showError]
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
        setFullManifestDraft(cfg.full_manifest_url);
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
        void refreshProfileMods();
        void refreshRuntime();
        void refreshDiagnostics();
        if (current.daybreak_dir && current.manifest_url) {
          await checkModFor(current);
        } else if (!current.daybreak_dir) {
          setModError("Seleccioná la carpeta de DAYBREAK");
        }
        if (current.daybreak_dir && current.full_manifest_url) {
          await checkFullFor(current, { silent: true });
        }
      } catch (err) {
        showError("Error al iniciar el launcher", err);
      } finally {
        setBusy(null);
      }
    })();
  }, [
    addLog,
    checkFullFor,
    checkLauncherUpdate,
    checkModFor,
    checkWhatsNew,
    refreshDiagnostics,
    refreshProfileMods,
    refreshRuntime,
    showError,
  ]);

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

  const handleToggleMinimize = async (enabled: boolean) => {
    if (!config) return;
    try {
      const saved = await invoke<Config>("save_config", {
        config: { ...config, minimize_on_launch: enabled },
      });
      setConfig(saved);
      addLog("info", `Minimizar el launcher al jugar: ${enabled ? "activado" : "desactivado"}`);
    } catch (err) {
      showError("No se pudo guardar la preferencia", err);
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
      await refreshProfileMods();
      void refreshDiagnostics();
      addLog("ok", "Detección automática completada");
      setBusy(null);
      if (saved.daybreak_dir && saved.manifest_url) {
        await checkModFor(saved);
      } else {
        await refreshInstall();
      }
      if (saved.daybreak_dir && saved.full_manifest_url) {
        await checkFullFor(saved, { silent: true });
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
        title: field === "game_dir" ? "Seleccioná ELDEN RING NIGHTREIGN" : "Seleccioná la carpeta de DAYBREAK",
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
        title: "Seleccioná me3.exe",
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

  const handleSaveFullManifest = async () => {
    if (!config) return;
    const next = { ...config, full_manifest_url: fullManifestDraft.trim() };
    await saveConfigAndRefresh(next, "URL del snapshot completo guardada");
  };

  const handleVerifyFull = async () => {
    if (!config) return;
    setBanner(null);
    await checkFullFor(config, { forceHash: true });
  };

  const handleFullRepair = async () => {
    if (!fullReport || fullReport.up_to_date || busy !== null) return;
    if (!confirmFullRepair) {
      setConfirmFullRepair(true);
      addLog(
        "warn",
        `La reparación completa descargará ${formatBytes(fullReport.part_bytes_to_download)} en ${fullReport.parts_needed.length} parte(s). Tocá de nuevo para confirmar.`
      );
      if (fullConfirmTimer.current) window.clearTimeout(fullConfirmTimer.current);
      fullConfirmTimer.current = window.setTimeout(() => setConfirmFullRepair(false), 6000);
      return;
    }
    if (fullConfirmTimer.current) window.clearTimeout(fullConfirmTimer.current);
    await runFullRepair(false);
  };

  const handleVerify = async () => {
    if (!config) return;
    setBanner(null);
    await refreshInstall().catch((err) => showError("No se pudo comprobar la instalación", err));
    // El botón siempre hace verificación completa (recalcula SHA-256 de todos los archivos).
    await checkModFor(config, true);
  };

  const runApplyUpdate = async (): Promise<boolean> => {
    if (!config) return false;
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
    updateMeter.current = { lastBytes: 0, lastTime: 0, speed: 0 };
    setUpdateSpeed(0);
    try {
      const summary = await invoke<UpdateSummary>("apply_updates");
      addLog(
        "ok",
        `Actualización completada: ${summary.updated_files} archivos (${formatBytes(summary.downloaded_bytes)})`
      );
      setBanner({
        kind: "success",
        message: "Mod actualizado correctamente",
        detail: `Versión ${summary.version}: ${summary.updated_files} archivos actualizados (${formatBytes(summary.downloaded_bytes)}).`,
      });
      setUpdateProgress(null);
      setUpdateSpeed(0);
      await checkModFor(config);
      return true;
    } catch (err) {
      const parts = errorToParts(err);
      setUpdateProgress(null);
      setUpdateSpeed(0);
      setBanner({
        kind: "error",
        message: "La actualización no se completó",
        detail: parts.detail ?? parts.message,
        code: parts.code,
      });
      addLog("error", `Actualización: ${parts.message}`);
      setBusy(null);
      return false;
    }
  };

  const handleUpdate = async () => {
    await runApplyUpdate();
  };

  const launchGameNow = async () => {
    if (!config) return;
    setBanner(null);
    setBusy("launch");
    addLog("info", "Iniciando juego con DAYBREAK...");
    try {
      const res = await invoke<LaunchResult>("launch_game");
      addLog("ok", res.message);
      await refreshRuntime();
      setBanner({
        kind: "success",
        message: res.message,
        detail:
          res.warning ??
          (config.minimize_on_launch
            ? "El launcher se minimizó para que juegues tranquilo. Volvé desde la barra de tareas cuando quieras."
            : "Daybreak Launcher puede quedarse en segundo plano."),
      });
      void refreshDiagnostics();
      if (config.minimize_on_launch) {
        window.setTimeout(() => {
          getCurrentWindow().minimize().catch(() => {});
        }, 350);
      }
    } catch (err) {
      const parts = errorToParts(err);
      await refreshDiagnostics();
      await refreshRuntime();
      setBanner({
        kind: "error",
        message: parts.message,
        detail: parts.detail,
        code: parts.code,
      });
      addLog(
        "error",
        `No se pudo iniciar el juego: ${parts.message}${parts.detail ? ` — ${parts.detail}` : ""}`
      );
    } finally {
      setBusy(null);
    }
  };

  const handleLaunch = async () => {
    if (!config || busy !== null || runtime.game_running) return;
    if (fullPending) {
      const ok = await runFullRepair(false);
      if (!ok) return;
    }
    if (modPending) {
      const ok = await runApplyUpdate();
      if (!ok) return;
    }
    await launchGameNow();
  };

  const handleCloseGame = async () => {
    if (closingGame) return;
    if (!confirmClose) {
      setConfirmClose(true);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmClose(false), 4000);
      return;
    }
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    setConfirmClose(false);
    setClosingGame(true);
    try {
      await invoke("close_game");
      addLog("info", "Juego cerrado.");
      window.setTimeout(() => {
        void refreshRuntime();
        void refreshDiagnostics();
      }, 700);
    } catch (err) {
      showError("No se pudo cerrar el juego", err);
    } finally {
      setClosingGame(false);
    }
  };

  const handleStartSteam = async () => {
    if (steamBusy) return;
    setSteamBusy(true);
    try {
      await invoke("start_steam");
      addLog("info", "Iniciando Steam…");
      for (let i = 0; i < 25; i++) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        const st = await refreshRuntime();
        if (st?.steam_running) {
          addLog("ok", "Steam está abierto.");
          break;
        }
      }
    } catch (err) {
      showError("No se pudo iniciar Steam", err);
    } finally {
      setSteamBusy(false);
    }
  };

  const handleToggleMod = async (mod: ProfileMod, enabled: boolean) => {
    if (!config || modsBusy) return;
    setModsBusy(mod.path);
    try {
      const saved = await invoke<Config>("set_mod_enabled", { path: mod.path, enabled });
      setConfig(saved);
      addLog("info", `${mod.name}: ${enabled ? "activado" : "desactivado"}`);
      await refreshProfileMods();
      void refreshDiagnostics();
    } catch (err) {
      showError(`No se pudo ${enabled ? "activar" : "desactivar"} ${mod.name}`, err);
    } finally {
      setModsBusy(null);
    }
  };

  const handleSafeMode = async (enabled: boolean) => {
    if (!config || modsBusy) return;
    setModsBusy("safe");
    try {
      const saved = await invoke<Config>("set_safe_mode", { enabled });
      setConfig(saved);
      addLog(
        enabled ? "warn" : "info",
        enabled
          ? "Modo seguro activado: Seamless Coop y mods opcionales desactivados."
          : "Modo seguro desactivado: mods opcionales restaurados."
      );
      await refreshProfileMods();
      void refreshDiagnostics();
    } catch (err) {
      showError("No se pudo cambiar el modo seguro", err);
    } finally {
      setModsBusy(null);
    }
  };

  const handleRestoreProfile = async () => {
    if (!config || profileRestoring || modsBusy) return;
    if (!confirmRestoreProfile) {
      setConfirmRestoreProfile(true);
      if (restoreConfirmTimer.current) window.clearTimeout(restoreConfirmTimer.current);
      restoreConfirmTimer.current = window.setTimeout(() => setConfirmRestoreProfile(false), 4500);
      return;
    }
    if (restoreConfirmTimer.current) window.clearTimeout(restoreConfirmTimer.current);
    setConfirmRestoreProfile(false);
    setProfileRestoring(true);
    try {
      const res = await invoke<RestoreProfileResult>("restore_official_profile");
      setConfig(res.config);
      addLog("ok", "Perfil .me3 restaurado desde el repositorio.");
      setBanner({
        kind: "success",
        message: "Perfil oficial restaurado",
        detail: res.backup_path
          ? `Se guardó una copia del perfil anterior en ${res.backup_path}.`
          : "Se instaló el perfil oficial de Daybreak.",
      });
      await refreshProfileMods();
      void refreshDiagnostics();
    } catch (err) {
      showError("No se pudo restaurar el perfil oficial", err);
    } finally {
      setProfileRestoring(false);
    }
  };

  const handleOpenDiagnostics = async () => {
    await refreshDiagnostics();
    await refreshRuntime();
    setDiagnosticsOpen(true);
  };

  const handleCopyText = async (text: string, key: string) => {
    const ok = await copyToClipboard(text);
    if (ok) flashCopied(key);
    else addLog("warn", "No se pudo copiar al portapapeles.");
  };

  const handleCopyDiagnostics = async () => {
    const diag = await refreshDiagnostics();
    const ok = await copyToClipboard(diagnosticsToText(diag));
    if (ok) {
      flashCopied("diag");
      addLog("ok", "Diagnóstico copiado al portapapeles.");
    } else {
      addLog("warn", "No se pudo copiar el diagnóstico.");
    }
  };

  const handleOpenFile = async (path: string) => {
    try {
      await invoke("open_file", { path });
    } catch (err) {
      showError("No se pudo abrir el archivo", err);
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

  // Atajos de teclado: Enter para jugar / cerrar juego y Escape para cerrar modales.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (whatsNewOpen) {
          setWhatsNewOpen(false);
          e.preventDefault();
        } else if (diagnosticsOpen) {
          setDiagnosticsOpen(false);
          e.preventDefault();
        } else if (settingsOpen) {
          setSettingsOpen(false);
          e.preventDefault();
        }
        return;
      }
      if (e.key !== "Enter") return;
      if (whatsNewOpen || diagnosticsOpen || settingsOpen) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const active = document.activeElement;
      const tag = active?.tagName?.toLowerCase() ?? "";
      if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "a") {
        return;
      }
      e.preventDefault();
      if (runtime.game_running) {
        void handleCloseGame();
      } else if (installOk) {
        void handleLaunch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const installOk = !!report && report.game.valid && report.daybreak.valid && report.me3.valid;
  const modPending = !!modReport && (!modReport.up_to_date || !modReport.base_ok);
  const modVerified = !!modReport && modReport.up_to_date && modReport.base_ok;
  const fullPending = !!fullReport && !fullReport.up_to_date;
  const fullVerified = !!fullReport && fullReport.up_to_date;
  const isBusy = busy !== null;
  const gameRunning = runtime.game_running;
  const safeMode = !!profileMods?.safe_mode;
  const toggleableMods = useMemo(
    () => (profileMods ? profileMods.mods.filter((m) => m.toggleable) : []),
    [profileMods]
  );

  const hero = useMemo(() => {
    if (busy === "init") return { tone: "neutral", title: "Iniciando launcher…", subtitle: "Cargando configuración y detectando la instalación." };
    if (busy === "detect") return { tone: "neutral", title: "Buscando la instalación…", subtitle: "Localizando el juego, DAYBREAK y me3." };
    if (busy === "verify") return { tone: "info", title: "Verificando archivos…", subtitle: verifyProgress?.current ? `Comprobando ${baseName(verifyProgress.current)}` : "Calculando SHA-256 de los archivos del mod." };
    if (busy === "update") return { tone: "info", title: "Actualizando el mod…", subtitle: updateProgress?.current_file ? `Descargando ${baseName(updateProgress.current_file)}` : "Descargando solo lo que cambió." };
    if (busy === "full-check") return { tone: "info", title: "Revisando la instalación completa…", subtitle: verifyProgress?.current ? `Comprobando ${baseName(verifyProgress.current)}` : "Comparando el snapshot completo con tus archivos." };
    if (busy === "full-repair") return { tone: "info", title: "Reparando la instalación completa…", subtitle: fullProgress?.current_file ? `Restaurando ${baseName(fullProgress.current_file)}` : "Descargando solo las partes que faltan." };
    if (busy === "launch") return { tone: "info", title: "Lanzando el juego…", subtitle: "Esperando a que nightreign.exe aparezca y se mantenga abierto." };
    if (!report) return { tone: "neutral", title: "Comprobando la instalación…", subtitle: "Un momento." };
    if (gameRunning) return { tone: "ok", title: "Juego en ejecución", subtitle: "Que la noche sea larga, Nocturno." };
    if (fullPending) return { tone: "warn", title: "La instalación está incompleta", subtitle: `Faltan ${fullReport?.missing_count ?? 0} archivos y hay ${fullReport?.mismatched_count ?? 0} distintos. Usá «Reparar y jugar» para restaurarlos desde el snapshot.` };
    if (!installOk) return { tone: "bad", title: "Falta completar la instalación", subtitle: "Revisá las rutas del juego, DAYBREAK y me3 más abajo." };
    if (modPending) return { tone: "warn", title: "Hay una actualización del mod", subtitle: "Usá «Actualizar y jugar» y el launcher descarga solo lo necesario." };
    if (modVerified) return { tone: "ok", title: "Todo listo para jugar", subtitle: `Juego, DAYBREAK y mod ${modReport?.version} verificados correctamente.` };
    return { tone: "ok", title: "Instalación lista", subtitle: modError ? "No se pudo verificar el mod contra el servidor; podés reintentar." : "Podés iniciar el juego." };
  }, [busy, fullPending, fullProgress, fullReport?.mismatched_count, fullReport?.missing_count, gameRunning, installOk, modError, modPending, modReport?.version, modVerified, report, updateProgress, verifyProgress]);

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
  const showDiagActions = banner?.kind === "error" && !!banner.code && LAUNCH_ERROR_CODES.has(banner.code);
  const fullPercent =
    fullProgress && fullProgress.bytes_total > 0
      ? Math.min(100, (fullProgress.bytes_done / fullProgress.bytes_total) * 100)
      : 0;
  const playBusy = busy === "launch" || busy === "update" || busy === "full-repair";
  const playLabel =
    busy === "launch"
      ? "Iniciando…"
      : busy === "update"
        ? "Actualizando…"
        : busy === "full-repair"
          ? "Reparando…"
          : fullPending
            ? `Reparar y jugar${fullReport ? ` · ${formatBytes(fullReport.part_bytes_to_download)}` : ""}`
            : modPending
              ? `Actualizar y jugar${modReport ? ` · ${formatBytes(modReport.bytes_to_update)}` : ""}`
              : "Jugar";
  const launchBlocked = !installOk && !fullPending;
  const modNotes = modReport?.notes?.trim() ?? "";
  const modDate = formatPublishedDate(modReport?.published_at);
  const whatsNewForSettings = launcherVersion ? whatsNewFor(launcherVersion) : null;

  return (
    <div className="app-shell">
      <BackgroundArt />
      <div className="ambient ambient-a" aria-hidden="true" />
      <div className="ambient ambient-b" aria-hidden="true" />

      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <svg viewBox="0 0 48 48" fill="none">
              <defs>
                <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#ffe2a8" />
                  <stop offset="0.55" stopColor="#f6a23f" />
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
          <button
            className={`status-chip ${runtime.steam_running ? "is-ok" : "is-warn"} ${!runtime.steam_running && !steamBusy ? "is-clickable" : ""}`}
            onClick={runtime.steam_running ? undefined : handleStartSteam}
            disabled={runtime.steam_running || steamBusy}
            title={runtime.steam_running ? "Steam está abierto" : "Steam está cerrado. Hacé clic para abrirlo."}
            type="button"
          >
            <span className="status-dot" />
            <Icon.Steam />
            {runtime.steam_running ? "Steam abierto" : steamBusy ? "Abriendo Steam…" : "Steam cerrado"}
          </button>
          <span className={`status-chip ${gameRunning ? "is-live" : "is-idle"}`} title={runtime.game_pid ? `PID ${runtime.game_pid}` : "El juego no está corriendo"}>
            <span className="status-dot" />
            {gameRunning ? "Juego en ejecución" : "Juego cerrado"}
          </span>
          {modReport && (
            <span className={`version-pill ${modVerified ? "has" : ""}`}>Mod {modReport.version}</span>
          )}
          <button className="icon-btn" title="Diagnóstico" type="button" onClick={handleOpenDiagnostics}>
            <Icon.Activity />
          </button>
          <button
            className="icon-btn"
            title="Configuración"
            type="button"
            onClick={() => {
              setManifestDraft(config?.manifest_url ?? "");
              setFullManifestDraft(config?.full_manifest_url ?? "");
              setSettingsOpen(true);
            }}
          >
            <Icon.Settings />
          </button>
        </div>
      </header>

      <main className="content">
        <section className={`hero tone-${hero.tone}`}>
          <div className="hero-badge" aria-hidden="true">
            {hero.tone === "ok" ? <Icon.Check /> : hero.tone === "bad" || hero.tone === "warn" ? <Icon.Alert /> : hero.tone === "info" ? <Icon.Download /> : <Icon.Refresh />}
          </div>
          <div className="hero-copy">
            <h1>{hero.title}</h1>
            <p>{hero.subtitle}</p>
            <div className="hero-summary" aria-label="Resumen de estado">
              <span className={`summary-chip ${!report ? "is-pending" : report.game.valid ? "is-ok" : "is-bad"}`}>
                <span className="summary-dot" /> Juego: {!report ? "…" : report.game.valid ? "Instalado" : "Revisar"}
              </span>
              <span className={`summary-chip ${!report ? "is-pending" : report.daybreak.valid && report.me3.valid ? "is-ok" : "is-bad"}`}>
                <span className="summary-dot" /> DAYBREAK + me3: {!report ? "…" : report.daybreak.valid && report.me3.valid ? "OK" : "Revisar"}
              </span>
              <span className={`summary-chip ${modReport ? (modVerified ? "is-ok" : "is-warn") : "is-pending"}`}>
                <span className="summary-dot" /> Mod: {modReport ? (modVerified ? `Al día · ${modReport.version}` : "Actualizar") : busy === "verify" ? "Verificando…" : "Sin verificar"}
              </span>
              <span className={`summary-chip ${fullReport ? (fullVerified ? "is-ok" : "is-warn") : "is-pending"}`}>
                <span className="summary-dot" /> Completa: {fullReport ? (fullVerified ? "OK" : "Reparar") : busy === "full-check" ? "Revisando…" : "Sin revisar"}
              </span>
            </div>
          </div>
          <div className="hero-actions">
            <button className="btn btn-ghost" onClick={handleDetect} disabled={isBusy} type="button">
              <Icon.Search />
              Buscar instalación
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
                    <div className="progress-fill progress-fill-info" style={{ width: `${launcherUpdatePercent}%` }} />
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
                <button className="btn btn-primary" onClick={() => installLauncherUpdate(launcherUpdate)} disabled={isBusy} type="button">
                  <Icon.Download />
                  Actualizar y reiniciar
                </button>
                <button className="btn btn-ghost" onClick={() => setLauncherUpdateDismissed(true)} type="button">
                  Más tarde
                </button>
              </div>
            )}
            {launcherUpdateStatus === "error" && (
              <div className="update-actions">
                <button className="btn btn-primary" onClick={() => installLauncherUpdate(launcherUpdate)} disabled={launcherUpdating} type="button">
                  Reintentar actualización
                </button>
              </div>
            )}
          </div>
        )}

        {banner && (
          <div className={`banner banner-${banner.kind}`}>
            <div className="banner-icon">
              {banner.kind === "error" ? <Icon.Alert /> : banner.kind === "success" ? <Icon.Check /> : <Icon.Alert />}
            </div>
            <div className="banner-copy">
              <strong>{banner.message}</strong>
              {banner.detail && <span>{banner.detail}</span>}
              {showDiagActions && (
                <div className="banner-actions">
                  <button className="btn btn-ghost btn-sm" onClick={handleOpenDiagnostics} type="button">
                    <Icon.Activity />
                    Abrir diagnóstico
                  </button>
                  {diagnostics?.latest_me3_log && (
                    <button className="btn btn-ghost btn-sm" onClick={() => handleOpenFile(diagnostics.latest_me3_log!)} type="button">
                      <Icon.Copy />
                      Abrir log de me3
                    </button>
                  )}
                  {!safeMode && toggleableMods.length > 0 && (
                    <button className="btn btn-ghost btn-sm" onClick={() => handleSafeMode(true)} disabled={modsBusy !== null} type="button">
                      <Icon.Shield />
                      Probar modo seguro
                    </button>
                  )}
                  <button className="btn btn-ghost btn-sm" onClick={handleCopyDiagnostics} type="button">
                    <Icon.Copy />
                    {copiedKey === "diag" ? "¡Copiado!" : "Copiar diagnóstico"}
                  </button>
                </div>
              )}
            </div>
            <button className="banner-close" onClick={() => setBanner(null)} type="button" aria-label="Cerrar">
              <Icon.X />
            </button>
          </div>
        )}

        <div className="layout">
          <div className="main-col" ref={mainColRef}>
            {/* Juego */}
            <section className="card section-card">
              <div className="section-head">
                <div className="section-title">
                  <span className="section-icon"><Icon.Game /></span>
                  <div className="section-title-text">
                    <h2>ELDEN RING NIGHTREIGN</h2>
                    <p>Juego base de Steam</p>
                  </div>
                </div>
                <StatusBadge ok={!!report?.game.valid} label={report?.game.valid ? "Instalado" : report ? "Revisar" : "…"} warn={!report} />
              </div>
              <PathRow
                value={report?.game.path || config?.game_dir}
                placeholder="No se encontró la carpeta del juego"
                onBrowse={() => handleBrowseDir("game_dir")}
                onOpen={() => report?.game.path && handleOpenPath(report.game.path)}
                disabled={isBusy}
                copyKey="game-path"
                onCopy={handleCopyText}
                copiedKey={copiedKey}
              />
              {report?.game.issues.map((issue, i) => (
                <div className="issue" key={i}><span className="issue-dot" />{issue}</div>
              ))}
            </section>

            {/* Daybreak + me3 */}
            <section className="card section-card">
              <div className="section-head">
                <div className="section-title">
                  <span className="section-icon"><Icon.Package /></span>
                  <div className="section-title-text">
                    <h2>DAYBREAK + Mod Engine 3</h2>
                    <p>{report?.daybreak.profile_name ? `Perfil: ${report.daybreak.profile_name}` : "Instalación del mod loader"}</p>
                  </div>
                </div>
                <StatusBadge
                  ok={!!report?.daybreak.valid && !!report?.me3.valid}
                  label={report ? (report.daybreak.valid && report.me3.valid ? "OK" : "Revisar") : "…"}
                  warn={!report}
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
                  copyKey="daybreak-path"
                  onCopy={handleCopyText}
                  copiedKey={copiedKey}
                />
              </div>
              <div className="path-block">
                <span className="path-label">
                  me3.exe
                  {diagnostics?.me3_version && <span className="inline-version">v{diagnostics.me3_version}</span>}
                </span>
                <PathRow
                  value={report?.me3.path || config?.me3_path}
                  placeholder="No se encontró me3.exe"
                  onBrowse={handleBrowseMe3}
                  onOpen={() => report?.me3.path && handleOpenPath(report.me3.path)}
                  disabled={isBusy}
                  copyKey="me3-path"
                  onCopy={handleCopyText}
                  copiedKey={copiedKey}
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
                  <span>Si borraste un archivo base por accidente, la tarjeta «Instalación completa» lo restaura desde el snapshot.</span>
                </div>
              )}
            </section>

            {/* Mod */}
            <section className="card section-card mod-card">
              <div className="section-head">
                <div className="section-title">
                  <span className="section-icon"><Icon.Shield /></span>
                  <div className="section-title-text">
                    <h2>Mod · Skin Overhaul</h2>
                    <p>
                      {modReport
                        ? `${modReport.name} · versión ${modReport.version}${modDate ? ` · ${modDate}` : ""}`
                        : "Parche de skins y textos"}
                    </p>
                  </div>
                </div>
                {modReport ? (
                  <StatusBadge ok={modVerified} label={modVerified ? "Al día" : modPending ? "Actualización" : "Revisar"} warn={modPending} />
                ) : (
                  <span className="badge badge-neutral">{busy === "verify" ? "Verificando…" : "Sin verificar"}</span>
                )}
              </div>

              {modNotes && (
                <p className="mod-notes"><strong>Novedades del mod:</strong> {modNotes}</p>
              )}

              {modReport && (
                <>
                  <div className="metrics-row">
                    <div className="metric">
                      <span className="metric-label">Archivos OK</span>
                      <strong>{modReport.files_ok}<em>/{modReport.files_total}</em></strong>
                    </div>
                    <div className="metric">
                      <span className="metric-label">Faltantes</span>
                      <strong className={modReport.missing_count > 0 ? "warn-text" : ""}>{modReport.missing_count}</strong>
                    </div>
                    <div className="metric">
                      <span className="metric-label">Distintos</span>
                      <strong className={modReport.mismatched_count > 0 ? "warn-text" : ""}>{modReport.mismatched_count}</strong>
                    </div>
                    <div className="metric">
                      <span className="metric-label">Tamaño total</span>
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
                      <span>Usá «Reparar instalación completa» en la tarjeta de abajo para restaurarlos desde el snapshot.</span>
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
                    {updateSpeed > 0 && updateProgress.bytes_total > 0
                      ? ` · ${formatBytes(updateSpeed)}/s${
                          updateProgress.bytes_total > updateProgress.bytes_done
                            ? ` · faltan ${formatEta((updateProgress.bytes_total - updateProgress.bytes_done) / updateSpeed)}`
                            : ""
                        }`
                      : ""}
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
            </section>

            {/* Instalación completa (snapshot DAYBREAK) */}
            <section className="card section-card full-card">
              <div className="section-head">
                <div className="section-title">
                  <span className="section-icon"><Icon.Layers /></span>
                  <div className="section-title-text">
                    <h2>Instalación completa</h2>
                    <p>
                      {fullReport
                        ? `${fullReport.name} · snapshot ${fullReport.version}`
                        : "Snapshot completo de DAYBREAK para reparar archivos borrados"}
                    </p>
                  </div>
                </div>
                {fullReport ? (
                  <StatusBadge ok={fullVerified} label={fullVerified ? "Completa" : "Reparar"} warn={fullPending} />
                ) : (
                  <span className="badge badge-neutral">{busy === "full-check" ? "Revisando…" : "Sin revisar"}</span>
                )}
              </div>

              <p className="full-explain">
                Restaura dlls, tools, Seamless Coop y todo mod/ desde una copia conocida. Si solo cambió el
                parche de skins, alcanza con «Actualizar mod»; esto es para cuando falta algo base (por ejemplo
                UnlockTheFps.dll) o la instalación quedó a medias.
              </p>

              {fullReport && (
                <>
                  <div className="metrics-row">
                    <div className="metric">
                      <span className="metric-label">Archivos OK</span>
                      <strong>{fullReport.files_ok}<em>/{fullReport.files_total}</em></strong>
                    </div>
                    <div className="metric">
                      <span className="metric-label">Faltantes</span>
                      <strong className={fullReport.missing_count > 0 ? "warn-text" : ""}>{fullReport.missing_count}</strong>
                    </div>
                    <div className="metric">
                      <span className="metric-label">Distintos</span>
                      <strong className={fullReport.mismatched_count > 0 ? "warn-text" : ""}>{fullReport.mismatched_count}</strong>
                    </div>
                    <div className="metric">
                      <span className="metric-label">A descargar</span>
                      <strong>{fullPending ? formatBytes(fullReport.part_bytes_to_download) : formatBytes(fullReport.bytes_total)}</strong>
                    </div>
                  </div>

                  {fullPending && fullReport.sample_files.length > 0 && (
                    <div className="pending-box">
                      <div className="pending-head">
                        <span>
                          Se restaurarán <strong>{fullReport.missing_count + fullReport.mismatched_count} archivos</strong> desde{" "}
                          {fullReport.parts_needed.length} parte(s) ({formatBytes(fullReport.part_bytes_to_download)}).
                        </span>
                      </div>
                      <div className="pending-list">
                        {fullReport.sample_files.slice(0, 5).map((f) => (
                          <div className="pending-item" key={f.path}>
                            <code>{f.path}</code>
                            <span className="reason-tag">
                              {f.reason === "missing" ? "Falta" : f.reason === "size" ? "Tamaño" : "SHA-256"}
                            </span>
                            <span className="pending-size">{formatBytes(f.size)}</span>
                          </div>
                        ))}
                        {fullReport.missing_count + fullReport.mismatched_count > 5 && (
                          <div className="pending-more">
                            … y {fullReport.missing_count + fullReport.mismatched_count - 5} archivos más. El detalle completo está en Diagnóstico.
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {fullVerified && (
                    <div className="ok-note">
                      <span className="ok-dot" /> La instalación completa coincide con el snapshot{fullReport.checked_hashes ? " (SHA-256 verificado)" : ""}.
                    </div>
                  )}
                </>
              )}

              {fullError && !fullReport && (
                <div className="mod-error">
                  <Icon.Alert />
                  <span>{fullError}</span>
                </div>
              )}

              {busy === "full-repair" && fullProgress && (
                <div className="progress-block">
                  <div className="progress-head">
                    <span>{fullProgress.current_file ? `${fullProgress.phase === "extracting" ? "Restaurando" : "Descargando"} ${baseName(fullProgress.current_file)}` : "Preparando reparación…"}</span>
                    <span>{formatBytes(fullProgress.bytes_done)} / {formatBytes(fullProgress.bytes_total)}</span>
                  </div>
                  <div className="progress-track progress-track-lg">
                    <div className="progress-fill progress-fill-info" style={{ width: `${fullPercent}%` }} />
                  </div>
                  <div className="progress-sub">
                    {fullProgress.files_done}/{fullProgress.files_total} archivos · parte {fullProgress.parts_done}/{fullProgress.parts_total} · {fullPercent.toFixed(0)}%
                  </div>
                </div>
              )}

              <div className="card-actions">
                <button
                  className="btn btn-ghost"
                  onClick={async () => { if (config) await checkFullFor(config); }}
                  disabled={isBusy || !config?.daybreak_dir}
                  type="button"
                >
                  <Icon.Refresh />
                  Revisar instalación
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={handleVerifyFull}
                  disabled={isBusy || !config?.daybreak_dir}
                  type="button"
                  title="Recalcula el SHA-256 de toda la instalación (puede tardar varios minutos)"
                >
                  <Icon.Shield />
                  SHA-256 completo
                </button>
                {fullPending && fullReport && (
                  <button
                    className={`btn ${confirmFullRepair ? "btn-primary" : "btn-ghost"}`}
                    onClick={handleFullRepair}
                    disabled={isBusy}
                    type="button"
                  >
                    <Icon.Download />
                    {confirmFullRepair
                      ? `¿Seguro? Reparar (${formatBytes(fullReport.part_bytes_to_download)})`
                      : `Reparar instalación (${formatBytes(fullReport.part_bytes_to_download)})`}
                  </button>
                )}
              </div>

              <div className="base-note">
                <span className="dot-sep" />
                <span>Conserva tus archivos .ini y el perfil .me3 si ya existen. Los archivos reemplazados quedan en la carpeta .daybreak-backup/.</span>
              </div>
            </section>

            {/* Mods opcionales del perfil .me3 */}
            <section className="card section-card mods-card">
              <div className="section-head">
                <div className="section-title">
                  <span className="section-icon"><Icon.Sliders /></span>
                  <div className="section-title-text">
                    <h2>Mods opcionales</h2>
                    <p>Prendé o apagá complementos del perfil .me3 sin tocar archivos.</p>
                  </div>
                </div>
                {profileMods && profileMods.toggleable_count > 0 && (
                  <span className={`badge ${safeMode ? "badge-warn" : "badge-neutral"}`}>
                    {safeMode ? "Modo seguro" : `${profileMods.enabled_count}/${profileMods.toggleable_count} activos`}
                  </span>
                )}
              </div>

              {modsError && !profileMods && (
                <div className="inline-note">{modsError}</div>
              )}
              {!profileMods && !modsError && (
                <div className="inline-note">Cargando mods del perfil…</div>
              )}

              {profileMods && (
                <>
                  {profileMods.toggleable_count > 0 && (
                    <div className={`safe-mode-box ${safeMode ? "is-active" : ""}`}>
                      <div className="safe-mode-copy">
                        <strong>Modo seguro</strong>
                        <span>Desactiva Seamless Coop y los demás mods opcionales para probar si el juego inicia. El núcleo de DAYBREAK sigue activo.</span>
                      </div>
                      <button
                        className={`btn btn-sm ${safeMode ? "btn-primary" : "btn-ghost"}`}
                        onClick={() => handleSafeMode(!safeMode)}
                        disabled={modsBusy !== null}
                        type="button"
                      >
                        <Icon.Shield />
                        {modsBusy === "safe" ? "Aplicando…" : safeMode ? "Desactivar" : "Activar"}
                      </button>
                    </div>
                  )}

                  {toggleableMods.length > 0 ? (
                    <div className="mod-toggle-list">
                      {toggleableMods.map((m) => (
                        <div className={`mod-toggle-row ${m.category === "seamless" ? "is-seamless" : ""} ${!m.available ? "is-missing" : ""}`} key={m.path}>
                          <ToggleSwitch
                            checked={m.enabled}
                            onChange={(next) => handleToggleMod(m, next)}
                            disabled={!m.available || modsBusy !== null}
                            label={`${m.name}: ${m.enabled ? "activado" : "desactivado"}`}
                          />
                          <div className="mod-toggle-info">
                            <div className="mod-toggle-name">
                              <span>{m.name}</span>
                              {m.category === "seamless" && <span className="tag tag-gold">Importante</span>}
                              {!m.available && <span className="tag tag-muted">No encontrado</span>}
                            </div>
                            <p>{m.description}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="inline-note">Este perfil no tiene mods opcionales para activar o desactivar.</div>
                  )}

                  <div className="profile-tools">
                    <div className="profile-tools-copy">
                      <strong>¿Problemas con el perfil .me3?</strong>
                      <span>Restaurá el perfil oficial que funciona desde el repositorio. Se guarda una copia .bak del actual.</span>
                    </div>
                    <button
                      className={`btn btn-sm ${confirmRestoreProfile ? "btn-primary" : "btn-ghost"}`}
                      onClick={handleRestoreProfile}
                      disabled={profileRestoring || modsBusy !== null || busy !== null}
                      type="button"
                    >
                      <Icon.Download />
                      {profileRestoring ? "Restaurando…" : confirmRestoreProfile ? "¿Seguro? Reemplazar" : "Restaurar perfil"}
                    </button>
                  </div>

                  <div className="base-note">
                    <span className="dot-sep" />
                    <span>Los componentes base de DAYBREAK siempre quedan activos.</span>
                  </div>
                </>
              )}
            </section>
          </div>

          {/* Columna derecha: lanzar + consola */}
          <aside className="side-col">
            <section className={`launch-card ${gameRunning ? "is-running" : launchBlocked ? "is-blocked" : fullPending ? "is-update" : modPending ? "is-update" : "is-ready"}`}>
              <div className="launch-top">
                <div className={`launch-orb ${gameRunning ? "is-running" : launchBlocked ? "is-blocked" : fullPending || modPending ? "is-update" : "is-ready"}`}>
                  {gameRunning ? <Icon.Game /> : launchBlocked ? <Icon.Alert /> : fullPending || modPending ? <Icon.Download /> : <Icon.Play />}
                </div>
                <div className="launch-copy">
                  <h2>
                    {gameRunning
                      ? "Juego abierto"
                      : launchBlocked
                        ? "Completá la instalación"
                        : fullPending
                          ? "Instalación incompleta"
                          : modPending
                            ? "Actualización del mod"
                            : "Todo listo, Nocturno"}
                  </h2>
                  <p>
                    {gameRunning
                      ? "ELDEN RING NIGHTREIGN está corriendo."
                      : launchBlocked
                        ? "Revisá las rutas de juego, DAYBREAK y me3."
                        : fullPending
                          ? `Faltan ${fullReport?.missing_count ?? 0} archivos. Se restaurarán ${formatBytes(fullReport?.part_bytes_to_download ?? 0)} antes de jugar.`
                          : modPending
                            ? `Se descargarán ${formatBytes(modReport?.bytes_to_update ?? 0)} antes de jugar.`
                            : modVerified
                              ? `Mod ${modReport?.version} verificado.`
                              : "Instalación verificada."}
                  </p>
                </div>
              </div>

              {gameRunning ? (
                <button
                  className={`btn btn-play btn-stop ${confirmClose ? "is-confirming" : ""}`}
                  onClick={handleCloseGame}
                  disabled={closingGame}
                  type="button"
                >
                  {closingGame ? <span className="spinner" /> : <Icon.Stop />}
                  {closingGame ? "Cerrando…" : confirmClose ? "¿Seguro? Clic para cerrar" : "Cerrar juego"}
                </button>
              ) : (
                <button
                  className="btn btn-play"
                  onClick={handleLaunch}
                  disabled={playBusy || launchBlocked || gameRunning}
                  type="button"
                >
                  {playBusy ? <span className="spinner" /> : modPending ? <Icon.Download /> : <Icon.Play />}
                  {playLabel}
                </button>
              )}

              <div className="launch-meta">
                <div className="launch-meta-row">
                  <span className="launch-meta-label">Steam</span>
                  {runtime.steam_running ? (
                    <span className="launch-meta-value is-ok">Abierto</span>
                  ) : (
                    <span className="launch-meta-value is-warn">
                      Cerrado
                      <button className="link-btn" onClick={handleStartSteam} disabled={steamBusy} type="button">
                        {steamBusy ? "Abriendo…" : "Abrir Steam"}
                      </button>
                    </span>
                  )}
                </div>
                <div className="launch-meta-row">
                  <span className="launch-meta-label">Al jugar</span>
                  <span className="launch-meta-value">{config?.minimize_on_launch ? "El launcher se minimiza" : "El launcher queda abierto"}</span>
                </div>
                <div className="launch-meta-row">
                  <span className="launch-meta-label">Mods</span>
                  <span className="launch-meta-value">{safeMode ? "Modo seguro activado" : "Perfil normal"}</span>
                </div>
              </div>
            </section>

            <section className="console-card">
              <div className="console-head">
                <h3>Actividad</h3>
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
          </aside>
        </div>
      </main>

      {/* Modal de novedades */}
      {whatsNewOpen && whatsNewEntry && (
        <div className="modal-backdrop" onClick={() => setWhatsNewOpen(false)}>
          <div className="modal whats-new-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>{whatsNewEntry.title}</h2>
                <p className="modal-sub">Daybreak Launcher v{whatsNewEntry.version}</p>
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

      {/* Modal de diagnóstico */}
      {diagnosticsOpen && (
        <div className="modal-backdrop" onClick={() => setDiagnosticsOpen(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>Diagnóstico</h2>
                <p className="modal-sub">Estado actual y archivos útiles para resolver problemas.</p>
              </div>
              <button className="icon-btn" onClick={() => setDiagnosticsOpen(false)} type="button" aria-label="Cerrar">
                <Icon.X />
              </button>
            </div>

            <div className="diag-grid">
              <div className="diag-card">
                <span className="diag-label">Launcher</span>
                <strong>v{launcherVersion || diagnostics?.launcher_version || "?"}</strong>
                <small>{diagnostics?.safe_mode ? "Modo seguro activado" : "Modo normal"}</small>
              </div>
              <div className={`diag-card ${runtime.game_running ? "is-live" : ""}`}>
                <span className="diag-label">Juego</span>
                <strong>{runtime.game_running ? "En ejecución" : "Cerrado"}</strong>
                <small>{runtime.game_pid ? `PID ${runtime.game_pid}` : "nightreign.exe"}</small>
              </div>
              <div className={`diag-card ${runtime.steam_running ? "is-ok" : "is-warn"}`}>
                <span className="diag-label">Steam</span>
                <strong>{runtime.steam_running ? "Abierto" : "Cerrado"}</strong>
                <small>{runtime.steam_running ? "Listo para online" : "El launcher lo abre al jugar"}</small>
              </div>
            </div>

            <div className="diag-section">
              <h3>Instalación completa</h3>
              {fullReport ? (
                <div className="diag-full">
                  <div><span>Snapshot</span><code>{fullReport.version}</code></div>
                  <div><span>Estado</span><code>{fullReport.up_to_date ? `${fullReport.files_ok}/${fullReport.files_total} archivos OK` : `${fullReport.missing_count} faltantes · ${fullReport.mismatched_count} distintos`}</code></div>
                  {fullReport.sample_files.length > 0 && (
                    <div><span>Faltantes / distintos</span><code>{fullReport.sample_files.slice(0, 10).map((f) => f.path).join(", ")}</code></div>
                  )}
                </div>
              ) : diagnostics?.full_snapshot_version ? (
                <div className="diag-full">
                  <div><span>Snapshot</span><code>{diagnostics.full_snapshot_version}</code></div>
                  <div><span>Estado</span><code>{diagnostics.full_missing_count ?? 0} faltantes · {diagnostics.full_mismatched_count ?? 0} distintos</code></div>
                  {diagnostics.full_sample.length > 0 && (
                    <div><span>Faltantes / distintos</span><code>{diagnostics.full_sample.join(", ")}</code></div>
                  )}
                </div>
              ) : (
                <div className="inline-note">Todavía no se revisó la instalación completa en esta sesión. Usá «Revisar instalación» en la tarjeta «Instalación completa».</div>
              )}
            </div>

            <div className="diag-section">
              <h3>Archivos útiles</h3>
              {!diagnostics && <div className="inline-note">Cargando diagnóstico…</div>}
              {diagnostics && (
                <div className="diag-files">
                  {[
                    { label: "Log del launcher", path: diagnostics.launcher_log, kind: "file" as const, key: "launcher-log" },
                    { label: "Salida de me3", path: diagnostics.me3_output_log, kind: "file" as const, key: "me3-out" },
                    { label: "Último log de me3", path: diagnostics.latest_me3_log, kind: "file" as const, key: "me3-latest" },
                    { label: "Último crash dump (Seamless Coop)", path: diagnostics.latest_crash_dump, kind: "file" as const, key: "crash" },
                    { label: "Carpeta de crash dumps", path: diagnostics.crash_dumps_dir, kind: "folder" as const, key: "crash-dir" },
                    { label: "Logs de DAYBREAK", path: diagnostics.daybreak_logs_dir, kind: "folder" as const, key: "daybreak-logs" },
                  ].map((row) => (
                    <div className={`diag-file ${row.path ? "" : "is-empty"}`} key={row.key}>
                      <div className="diag-file-copy">
                        <span>{row.label}</span>
                        <code title={row.path ?? ""}>{row.path ?? (row.key === "crash" ? "No se detectaron crash dumps." : "Todavía no hay archivo.")}</code>
                      </div>
                      {row.path && (
                        <div className="diag-file-actions">
                          <button className="link-btn" onClick={() => handleCopyText(row.path!, row.key)} type="button">
                            {copiedKey === row.key ? "¡Copiado!" : "Copiar"}
                          </button>
                          <button
                            className="link-btn"
                            onClick={() => (row.kind === "folder" ? handleOpenPath(row.path!) : handleOpenFile(row.path!))}
                            type="button"
                          >
                            Abrir
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {diagnostics && (
                <div className="diag-paths">
                  <div><span>Perfil</span><code>{diagnostics.profile_path ?? "—"}</code></div>
                  <div>
                    <span>me3</span>
                    <code>
                      {diagnostics.me3_path ?? "—"}
                      {diagnostics.me3_version ? ` · me3 ${diagnostics.me3_version}` : ""}
                    </code>
                  </div>
                  <div>
                    <span>Mods desactivados</span>
                    <code>{diagnostics.disabled_natives.length > 0 ? diagnostics.disabled_natives.join(", ") : "ninguno"}</code>
                  </div>
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button
                className="btn btn-ghost"
                onClick={async () => {
                  await refreshDiagnostics();
                  await refreshRuntime();
                  addLog("info", "Diagnóstico actualizado.");
                }}
                type="button"
              >
                <Icon.Refresh />
                Actualizar
              </button>
              <div className="modal-footer-actions">
                <button className="btn btn-ghost" onClick={handleCopyDiagnostics} type="button">
                  <Icon.Copy />
                  {copiedKey === "diag" ? "¡Copiado!" : "Copiar diagnóstico"}
                </button>
                <button className="btn btn-primary" onClick={() => setDiagnosticsOpen(false)} type="button">
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de configuración */}
      {settingsOpen && config && (
        <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>Opciones del launcher</h2>
                <p className="modal-sub">Actualizaciones, arranque y rutas de la instalación.</p>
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
                      <div className="progress-fill progress-fill-info" style={{ width: `${launcherUpdatePercent}%` }} />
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
                  {whatsNewForSettings && (
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        setWhatsNewEntry(whatsNewForSettings);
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
              <label className="toggle-row">
                <input
                  type="checkbox"
                  checked={config.minimize_on_launch}
                  onChange={(e) => handleToggleMinimize(e.target.checked)}
                />
                <span>
                  Minimizar el launcher al iniciar el juego
                  <small>El juego arranca despejado; podés volver al launcher desde la barra de tareas.</small>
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
              <label htmlFor="full-manifest-url">URL del snapshot completo</label>
              <div className="input-row">
                <input
                  id="full-manifest-url"
                  className="text-input"
                  value={fullManifestDraft}
                  onChange={(e) => setFullManifestDraft(e.target.value)}
                  placeholder="https://raw.githubusercontent.com/…/full-manifest.json"
                  spellCheck={false}
                />
                <button className="btn btn-primary" onClick={handleSaveFullManifest} disabled={isBusy || fullManifestDraft.trim() === config.full_manifest_url} type="button">
                  Guardar
                </button>
              </div>
              <small className="field-hint">
                Snapshot completo de DAYBREAK (dlls, herramientas y `mod/`) para reparar archivos base borrados. Se revisa al iniciar.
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
                <button className="btn btn-ghost" onClick={() => { setSettingsOpen(false); void handleOpenDiagnostics(); }} type="button">
                  <Icon.Activity />
                  Diagnóstico
                </button>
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
