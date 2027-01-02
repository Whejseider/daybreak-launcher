import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  Config,
  Detection,
  Diagnostics,
  FullReport,
  FullRepairProgress,
  FullRepairSummary,
  InstallReport,
  PackReport,
  LaunchResult,
  LogEntry,
  ModEngineInstallProgress,
  ModEngineInstallResult,
  ModReport,
  PingResult,
  ProfileMod,
  ProfileMods,
  RestoreProfileResult,
  RestoreSaveSummary,
  RuntimeStatus,
  UpdateProgress,
  UpdateSummary,
  VerifyProgress,
  errorToParts,
  formatBytes,
} from "./types";
import { whatsNewFor, WhatsNewEntry } from "./whatsNew";
import wall01 from "./assets/walls/wall-01.webp";
import wall02 from "./assets/walls/wall-02.webp";
import wall03 from "./assets/walls/wall-03.webp";
import wall04 from "./assets/walls/wall-04.webp";
import wall05 from "./assets/walls/wall-05.webp";
import wall06 from "./assets/walls/wall-06.webp";

const WALLPAPERS = [wall01, wall02, wall03, wall04, wall05, wall06];
const WALLPAPER_STORAGE_KEY = "daybreak.wallpaper.index";

function wallpaperForToday(): number {
  const now = new Date();
  const seed = now.getFullYear() * 372 + (now.getMonth() + 1) * 31 + now.getDate();
  return ((seed % WALLPAPERS.length) + WALLPAPERS.length) % WALLPAPERS.length;
}

function initialWallpaperIndex(): number {
  try {
    const saved = localStorage.getItem(WALLPAPER_STORAGE_KEY);
    if (saved !== null) {
      const n = parseInt(saved, 10);
      if (Number.isFinite(n)) return ((n % WALLPAPERS.length) + WALLPAPERS.length) % WALLPAPERS.length;
    }
  } catch {
    // sin storage: usar la del día
  }
  return wallpaperForToday();
}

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

type BusyKind =
  | "init"
  | "detect"
  | "save"
  | "verify"
  | "update"
  | "launch"
  | "full-check"
  | "full-repair"
  | "me3-install"
  | "save-restore"
  | null;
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
    `ModEngine3: ${d.me3_path ?? "—"}`,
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
    `Salida de ModEngine3: ${d.me3_output_log}`,
    `Último log de ModEngine3: ${d.latest_me3_log ?? "—"}`,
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
  ChevronDown: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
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
        <circle
          key={`ember-${i}`}
          className="bg-ember"
          style={{ animationDelay: `${(i % 7) * 0.9}s` }}
          cx={e.x}
          cy={e.y}
          r={e.r}
          fill="#ffb95e"
          opacity={e.o}
        />
      ))}
      <rect width="1200" height="675" fill="url(#bgFade)" />
    </svg>
  );
}

function StatusBadgeLite({ ok, label, warn }: { ok: boolean; label: string; warn?: boolean }) {
  return (
    <span className={`badge ${ok ? "badge-ok" : warn ? "badge-warn" : "badge-bad"}`}>
      <span className="badge-icon">{ok ? <Icon.Check /> : <Icon.Alert />}</span>
      {label}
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
  const [packReport, setPackReport] = useState<PackReport | null>(null);
  const [wallIndex, setWallIndex] = useState<number>(() => initialWallpaperIndex());
  const [drawerTab, setDrawerTab] = useState<"general" | "reparar" | "soporte">("general");
  const [notesOpen, setNotesOpen] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);
  const [fullProgress, setFullProgress] = useState<FullRepairProgress | null>(null);
  const [confirmFullRepair, setConfirmFullRepair] = useState(false);
  const [confirmMe3Install, setConfirmMe3Install] = useState(false);
  const [confirmRestoreSave, setConfirmRestoreSave] = useState(false);
  const [me3Progress, setMe3Progress] = useState<ModEngineInstallProgress | null>(null);
  const [profileMods, setProfileMods] = useState<ProfileMods | null>(null);
  const [modsError, setModsError] = useState<string | null>(null);
  const [modsBusy, setModsBusy] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<RuntimeStatus>({ game_running: false, game_pid: null, steam_running: false });
  const [steamBusy, setSteamBusy] = useState(false);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<BusyKind>("init");
  const [verifyProgress, setVerifyProgress] = useState<VerifyProgress | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [updateSpeed, setUpdateSpeed] = useState(0);
  const [banner, setBanner] = useState<Banner | null>(null);

  const [manifestDraft, setManifestDraft] = useState("");
  const [fullManifestDraft, setFullManifestDraft] = useState("");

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
  const me3ConfirmTimer = useRef<number | null>(null);
  const saveConfirmTimer = useRef<number | null>(null);
  const prevGameRunning = useRef(false);
  const updateMeter = useRef({ lastBytes: 0, lastTime: 0, speed: 0 });

  const addLog = useCallback((level: LogEntry["level"], message: string) => {
    setLogs((prev) => [...prev.slice(-299), { time: nowTime(), level, message }]);
  }, []);

  const notifyReady = useCallback(async () => {
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        const permission = await requestPermission();
        granted = permission === "granted";
      }
      if (granted) {
        sendNotification({ title: "DAYBREAK", body: "DAYBREAK está listo para jugar" });
      }
    } catch {
      // Sin notificaciones disponibles: no molestar.
    }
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
      listen<ModEngineInstallProgress>("modengine-install-progress", (event) => setMe3Progress(event.payload)),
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
      if (me3ConfirmTimer.current) window.clearTimeout(me3ConfirmTimer.current);
      if (saveConfirmTimer.current) window.clearTimeout(saveConfirmTimer.current);
    };
  }, []);

  const checkModFor = useCallback(
    async (cfg: Config, force = false) => {
      if (!cfg.daybreak_dir) {
        setModReport(null);
        setModError("Seleccioná la carpeta de DAYBREAK");
        return null;
      }
      if (!cfg.manifest_url.trim()) {
        setModReport(null);
        setModError("Configurá la URL del manifiesto en Configuración");
        return null;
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
        return result;
      } catch (err) {
        setModReport(null);
        const parts = errorToParts(err);
        const msg = parts.detail ? `${parts.message} — ${parts.detail}` : parts.message;
        setModError(msg);
        showError("No se pudo verificar el mod", err);
        return null;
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
        setPackReport(null);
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

  const cycleWallpaper = useCallback(() => {
    setWallIndex((prev) => {
      const next = (prev + 1) % WALLPAPERS.length;
      try {
        localStorage.setItem(WALLPAPER_STORAGE_KEY, String(next));
      } catch {
        // sin storage: solo dura la sesión
      }
      return next;
    });
    addLog("info", "Fondo cambiado.");
  }, [addLog]);

  const handleVerifyPackQuick = async () => {
    if (!config) return;
    setBanner(null);
    await checkModFor(config, false);
    await checkFullFor(config, { silent: true });
    setPackReport(null);
  };

  const handleVerifyPackDeep = async () => {
    if (!config) return;
    setBanner(null);
    setBusy("verify");
    setVerifyProgress({ done: 0, total: 0, current: "" });
    try {
      const result = await invoke<PackReport>("verify_pack", { forceHash: true });
      setPackReport(result);
      if (result.up_to_date) {
        addLog("ok", `Verificación profunda: ${result.files_total} archivos OK (DAYBREAK v${result.version})`);
      } else {
        addLog(
          "warn",
          `Verificación profunda: ${result.files_ok}/${result.files_total} OK, ${result.missing_count} faltantes, ${result.mismatched_count} distintos.`
        );
      }
    } catch (err) {
      showError("No se pudo verificar DAYBREAK", err);
    } finally {
      setVerifyProgress(null);
      setBusy(null);
    }
  };

  const handleInstallModEngine = async (): Promise<boolean> => {
    if (busy !== null) return false;
    setBanner(null);
    setQuickOpen(false);
    setConfirmMe3Install(false);
    setBusy("me3-install");
    setMe3Progress({ phase: "downloading", bytes_done: 0, bytes_total: 0, current_file: "" });
    addLog("info", "Descargando e instalando ModEngine3…");
    try {
      const res = await invoke<ModEngineInstallResult>("install_modengine");
      setConfig(res.config);
      setMe3Progress(null);
      addLog("ok", `ModEngine3 v${res.version} instalado en ${res.path}`);
      setBanner({
        kind: "success",
        message: "ModEngine3 instalado",
        detail: `Versión ${res.version} lista en ${res.path}.`,
      });
      await refreshInstall();
      await refreshProfileMods();
      void refreshDiagnostics();
      if (res.config.daybreak_dir) {
        await checkModFor(res.config, false);
        await checkFullFor(res.config, { silent: true });
      }
      return true;
    } catch (err) {
      setMe3Progress(null);
      showError("No se pudo instalar ModEngine3", err);
      setBusy(null);
      return false;
    }
  };

  const handleReinstallModEngine = async () => {
    if (busy !== null) return;
    if (!confirmMe3Install) {
      setConfirmMe3Install(true);
      addLog("warn", "Se va a reinstalar ModEngine3. Tocá de nuevo para confirmar.");
      if (me3ConfirmTimer.current) window.clearTimeout(me3ConfirmTimer.current);
      me3ConfirmTimer.current = window.setTimeout(() => setConfirmMe3Install(false), 6000);
      return;
    }
    if (me3ConfirmTimer.current) window.clearTimeout(me3ConfirmTimer.current);
    await handleInstallModEngine();
  };

  const handleRestoreSave = async () => {
    if (busy !== null || runtime.game_running) return;
    if (!confirmRestoreSave) {
      setConfirmRestoreSave(true);
      addLog("warn", "Se va a restaurar el último save respaldado. Tocá de nuevo para confirmar.");
      if (saveConfirmTimer.current) window.clearTimeout(saveConfirmTimer.current);
      saveConfirmTimer.current = window.setTimeout(() => setConfirmRestoreSave(false), 6000);
      return;
    }
    if (saveConfirmTimer.current) window.clearTimeout(saveConfirmTimer.current);
    setConfirmRestoreSave(false);
    setBanner(null);
    setBusy("save-restore");
    try {
      const res = await invoke<RestoreSaveSummary>("restore_latest_save");
      addLog("ok", `Save restaurado: ${res.restored_files} archivos desde ${res.backup_dir}`);
      setBanner({
        kind: "success",
        message: "Save restaurado",
        detail: res.pre_restore_dir
          ? `Se restauraron ${res.restored_files} archivos. Tu partida anterior quedó respaldada en ${res.pre_restore_dir}.`
          : `Se restauraron ${res.restored_files} archivos del último respaldo.`,
      });
    } catch (err) {
      showError("No se pudo restaurar el save", err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveFullManifest = async () => {
    if (!config) return;
    const next = { ...config, full_manifest_url: fullManifestDraft.trim() };
    await saveConfigAndRefresh(next, "URL del snapshot completo guardada");
  };

  const handleFullRepair = async () => {
    const packNeedsFull = !!packReport && !packReport.up_to_date && packReport.needs_full;
    if (busy !== null || (!packNeedsFull && (!fullReport || fullReport.up_to_date))) return;
    const bytes = packNeedsFull && packReport ? packReport.full_part_bytes_to_download : fullReport?.part_bytes_to_download ?? 0;
    const parts = packNeedsFull && packReport ? packReport.parts_needed.length : fullReport?.parts_needed.length ?? 0;
    if (!confirmFullRepair) {
      setConfirmFullRepair(true);
      addLog(
        "warn",
        `La reparación completa descargará ${formatBytes(bytes)} en ${parts} parte(s). Tocá de nuevo para confirmar.`
      );
      if (fullConfirmTimer.current) window.clearTimeout(fullConfirmTimer.current);
      fullConfirmTimer.current = window.setTimeout(() => setConfirmFullRepair(false), 6000);
      return;
    }
    if (fullConfirmTimer.current) window.clearTimeout(fullConfirmTimer.current);
    const ok = await runFullRepair(packNeedsFull && !fullPending);
    if (ok) void notifyReady();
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
      setPackReport(null);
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

  // Acción principal unificada: si hay algo para reparar/actualizar, lo hace y vuelve a
  // "listo" sin abrir el juego. Recién en estado listo, el botón pasa a lanzar.
  const handlePrimary = async () => {
    if (!config || busy !== null || runtime.game_running) return;
    setQuickOpen(false);
    if (me3Missing) {
      await handleInstallModEngine();
      return;
    }
    const packNeedsFull = !!packReport && !packReport.up_to_date && packReport.needs_full;
    const packNeedsPatch = !!packReport && !packReport.up_to_date && packReport.needs_patch;
    if (fullPending || packNeedsFull) {
      const ok = await runFullRepair(packNeedsFull && !fullPending);
      if (!ok) return;
      const fresh = await checkModFor(config, false);
      if (fresh && (!fresh.up_to_date || !fresh.base_ok)) {
        const ok2 = await runApplyUpdate();
        if (!ok2) return;
      }
      void notifyReady();
      return;
    }
    if (modPending || packNeedsPatch) {
      const ok = await runApplyUpdate();
      if (ok) void notifyReady();
      return;
    }
    // Ping liviano de versión antes de jugar: si el pack cambió mientras el launcher
    // estaba abierto, frenamos y pasamos el CTA a Actualizar. Sin conexión, se juega igual.
    if (modReport) {
      try {
        const ping = await invoke<PingResult>("ping_pack_version");
        if (ping.version !== modReport.version) {
          addLog("warn", `Hay una versión nueva del pack (${ping.version}). Actualizá antes de jugar.`);
          await checkModFor(config, false);
          await checkFullFor(config, { silent: true });
          return;
        }
      } catch {
        addLog("warn", "No se pudo confirmar la versión online; se inicia el juego igual.");
      }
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
    setAdvancedOpen(true);
  };

  const handleCopyLogs = async () => {
    const diag = await refreshDiagnostics();
    const logText =
      logs.length > 0
        ? logs.map((l) => `[${l.time}] [${l.level.toUpperCase()}] ${l.message}`).join("\n")
        : "Sin actividad registrada.";
    const ok = await copyToClipboard(`${diagnosticsToText(diag)}\n\nActividad reciente:\n${logText}`);
    if (ok) {
      flashCopied("logs-copy");
      addLog("ok", "Logs copiados al portapapeles.");
    } else {
      addLog("warn", "No se pudieron copiar los logs.");
    }
  };

  const handleMinimizeWindow = () => {
    getCurrentWindow().minimize().catch(() => {});
  };

  const handleCloseWindow = () => {
    getCurrentWindow().close().catch(() => {});
  };

  const handleCopyText = async (text: string, key: string) => {
    const ok = await copyToClipboard(text);
    if (ok) flashCopied(key);
    else addLog("warn", "No se pudo copiar al portapapeles.");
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

  // Atajos de teclado: Enter para la acción principal y Escape para cerrar capas.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (whatsNewOpen) {
          setWhatsNewOpen(false);
          e.preventDefault();
        } else if (notesOpen) {
          setNotesOpen(false);
          e.preventDefault();
        } else if (quickOpen) {
          setQuickOpen(false);
          e.preventDefault();
        } else if (advancedOpen) {
          setAdvancedOpen(false);
          e.preventDefault();
        }
        return;
      }
      if (e.key !== "Enter") return;
      if (whatsNewOpen || notesOpen || advancedOpen || quickOpen) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const active = document.activeElement;
      const tag = active?.tagName?.toLowerCase() ?? "";
      if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "a") {
        return;
      }
      e.preventDefault();
      if (!runtime.game_running && (installOk || fullPending || modPending || packPending)) {
        void handlePrimary();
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
  const packPending = !!packReport && !packReport.up_to_date;
  const me3Missing = !!report && !report.me3.valid;
  const isBusy = busy !== null;
  const gameRunning = runtime.game_running;
  const safeMode = !!profileMods?.safe_mode;
  const toggleableMods = useMemo(
    () => (profileMods ? profileMods.mods.filter((m) => m.toggleable) : []),
    [profileMods]
  );
  const fpsMod = useMemo(
    () =>
      profileMods?.mods.find((m) =>
        m.path.replace(/\\/g, "/").toLowerCase().endsWith("dll/unlockthefps.dll")
      ),
    [profileMods]
  );
  const advancedToggleMods = useMemo(
    () =>
      toggleableMods.filter(
        (m) =>
          m.available &&
          !m.path.replace(/\\/g, "/").toLowerCase().endsWith("dll/unlockthefps.dll")
      ),
    [toggleableMods]
  );

  const hero = useMemo(() => {
    if (busy === "init") return { tone: "neutral", title: "Iniciando launcher…", subtitle: "Cargando configuración y detectando la instalación." };
    if (busy === "detect") return { tone: "neutral", title: "Buscando la instalación…", subtitle: "Localizando el juego, DAYBREAK y ModEngine3." };
    if (busy === "verify") return { tone: "info", title: "Verificando archivos…", subtitle: verifyProgress?.current ? `Comprobando ${baseName(verifyProgress.current)}` : "Calculando SHA-256 de los archivos del mod." };
    if (busy === "update") return { tone: "info", title: "Actualizando el mod…", subtitle: updateProgress?.current_file ? `Descargando ${baseName(updateProgress.current_file)}` : "Descargando solo lo que cambió." };
    if (busy === "full-check") return { tone: "info", title: "Revisando la instalación completa…", subtitle: verifyProgress?.current ? `Comprobando ${baseName(verifyProgress.current)}` : "Comparando el snapshot completo con tus archivos." };
    if (busy === "full-repair") return { tone: "info", title: "Reparando la instalación completa…", subtitle: fullProgress?.current_file ? `Restaurando ${baseName(fullProgress.current_file)}` : "Descargando solo las partes que faltan." };
    if (busy === "launch") return { tone: "info", title: "Lanzando el juego…", subtitle: "Esperando a que nightreign.exe aparezca y se mantenga abierto." };
    if (busy === "me3-install") return { tone: "info", title: "Instalando ModEngine3…", subtitle: "Descargando la versión fijada y verificando el paquete." };
    if (busy === "save-restore") return { tone: "info", title: "Restaurando tu save…", subtitle: "Copiando la última copia de seguridad." };
    if (!report) return { tone: "neutral", title: "Comprobando la instalación…", subtitle: "Un momento." };
    if (gameRunning) return { tone: "ok", title: "Estás jugando", subtitle: "Nightreign está abierto. Que la noche sea larga, Nocturno." };
    if (me3Missing) return { tone: "warn", title: "Falta ModEngine3", subtitle: "Podés instalarlo automáticamente con el botón principal." };
    if (fullPending) return { tone: "warn", title: "Hay una actualización lista", subtitle: "Falta restaurar parte de la instalación para jugar con tus amigos." };
    if (!installOk) return { tone: "bad", title: "Falta completar la instalación", subtitle: "Abrí Avanzado y revisá las rutas detectadas." };
    if (modPending) return { tone: "warn", title: "Hay una actualización lista", subtitle: "Descargá solo lo necesario y quedás al día con tus amigos." };
    if (packPending) return { tone: "warn", title: "Hay una actualización lista", subtitle: "La verificación profunda encontró archivos para restaurar. Actualizá para dejar todo al día." };
    if (modVerified) return { tone: "ok", title: "Todo listo para jugar", subtitle: "Tu juego y el modpack están al día. Entrá directo a jugar con tus amigos." };
    return { tone: "ok", title: "Instalación lista", subtitle: modError ? "No se pudo verificar el mod contra el servidor; podés reintentar." : "Podés iniciar el juego." };
  }, [busy, fullPending, fullProgress, fullReport?.mismatched_count, fullReport?.missing_count, gameRunning, installOk, me3Missing, modError, modPending, modReport?.version, modVerified, packPending, report, updateProgress, verifyProgress]);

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
  const needsUpdate = fullPending || modPending || packPending;
  const primaryBusy =
    busy === "launch" || busy === "update" || busy === "full-repair" || busy === "me3-install" || busy === "save-restore";
  const checkingBusy =
    busy === "init" || busy === "detect" || busy === "save" || busy === "verify" || busy === "full-check";
  const launchBlocked = !installOk && !needsUpdate;
  const primaryMode = gameRunning
    ? "running"
    : primaryBusy
      ? "busy"
      : checkingBusy || !report
        ? "checking"
        : me3Missing
          ? "install-me3"
          : needsUpdate
            ? "update"
            : launchBlocked
              ? "blocked"
              : "ready";
  const primaryLabel = gameRunning
    ? "Jugando…"
    : busy === "launch"
      ? "Iniciando…"
      : busy === "update"
        ? "Actualizando…"
        : busy === "full-repair"
          ? "Reparando…"
          : busy === "me3-install"
            ? "Instalando…"
            : busy === "save-restore"
              ? "Restaurando…"
              : checkingBusy || !report
                ? "Revisando…"
                : me3Missing
                  ? "Instalar ModEngine3"
                  : fullPending
              ? "Reparar y jugar"
              : modPending
                ? "Actualizar"
                : launchBlocked
                  ? "Ver soporte"
                  : "Jugar";
  const primaryDisabled =
    gameRunning || primaryBusy || checkingBusy || !report || (launchBlocked && !needsUpdate);
  const statusBadgeText = gameRunning
    ? "Jugando ahora"
    : primaryBusy
      ? busy === "full-repair"
        ? "Reparando instalación"
        : busy === "update"
          ? "Actualizando mod"
          : busy === "me3-install"
            ? "Instalando ModEngine3"
            : busy === "save-restore"
              ? "Restaurando save"
              : "Iniciando juego"
      : checkingBusy || !report
        ? "Revisando tu instalación"
        : me3Missing
          ? "Falta ModEngine3"
          : needsUpdate
          ? "Actualización disponible"
          : launchBlocked
            ? "Falta completar la instalación"
            : "Todo verificado";
  const statusPillText = gameRunning
    ? "Jugando ahora"
    : me3Missing && !primaryBusy && !checkingBusy
      ? "Falta ModEngine3"
      : needsUpdate
      ? `Actualización lista${modReport ? ` · v${modReport.version}` : ""}`
      : checkingBusy || !report
        ? "Revisando…"
        : launchBlocked
          ? "Revisar instalación"
          : modReport
            ? `✓ Todo al día · v${modReport.version}`
            : "✓ Todo al día";
  const progressPercent =
    busy === "update"
      ? updatePercent
      : busy === "full-repair"
        ? fullPercent
        : busy === "me3-install"
          ? me3Progress && me3Progress.bytes_total > 0
            ? Math.min(100, (me3Progress.bytes_done / me3Progress.bytes_total) * 100)
            : me3Progress?.phase === "extracting"
              ? 90
              : 10
          : busy === "verify" || busy === "full-check"
            ? verifyPercent
            : 0;
  const progressStage = gameRunning
    ? "Juego abierto"
    : busy === "full-repair"
      ? fullProgress?.phase === "extracting"
        ? "Restaurando archivos…"
        : "Descargando reparación…"
      : busy === "update"
        ? "Descargando actualización…"
        : busy === "launch"
          ? "Iniciando Nightreign…"
          : busy === "me3-install"
            ? me3Progress?.phase === "extracting"
              ? "Instalando ModEngine3…"
              : "Descargando ModEngine3…"
            : busy === "save-restore"
              ? "Restaurando tu save…"
              : "Verificando archivos…";
  const modNotes = modReport?.notes?.trim() ?? "";
  const whatsNewLine = modNotes
    ? modNotes
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)[0] ?? ""
    : "";
  const modDate = formatPublishedDate(modReport?.published_at);
  const whatsNewForSettings = launcherVersion ? whatsNewFor(launcherVersion) : null;

  return (
    <div className="app-shell">
      <BackgroundArt />
      <div
        key={wallIndex}
        className="bg-image"
        style={{ backgroundImage: `url(${WALLPAPERS[wallIndex]})` }}
        aria-hidden="true"
      />
      <div className="ambient ambient-a" aria-hidden="true" />
      <div className="ambient ambient-b" aria-hidden="true" />

      <header className="topbar-min" data-tauri-drag-region>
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
            <div className="brand-sub">NIGHTREIGN</div>
          </div>
        </div>
        <div className="window-controls">
          <button className="win-btn" type="button" aria-label="Minimizar" title="Minimizar" onClick={handleMinimizeWindow}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M5 12h14" />
            </svg>
          </button>
          <button className="win-btn win-btn-close" type="button" aria-label="Cerrar" title="Cerrar" onClick={handleCloseWindow}>
            <Icon.X />
          </button>
        </div>
      </header>

      {showLauncherUpdateBanner && launcherUpdate && (
        <div className={`update-strip update-state-${launcherUpdateStatus}`}>
          <div className="update-strip-icon">
            {launcherUpdating ? <span className="spinner spinner-light" /> : <Icon.Download />}
          </div>
          <div className="update-strip-copy">
            {launcherUpdateStatus === "downloading" && (
              <span>
                <strong>Descargando launcher v{launcherUpdate.version}…</strong>{" "}
                {launcherUpdateProgress.total > 0
                  ? `${formatBytes(launcherUpdateProgress.downloaded)} / ${formatBytes(launcherUpdateProgress.total)} · ${Math.round(launcherUpdatePercent)}%`
                  : ""}
              </span>
            )}
            {launcherUpdateStatus === "installing" && <span><strong>Instalando…</strong> El launcher se reinicia solo.</span>}
            {launcherUpdateStatus === "error" && (
              <span><strong>No se pudo actualizar el launcher.</strong> {launcherUpdateError ?? ""}</span>
            )}
            {launcherUpdateStatus === "available" && (
              <span><strong>Nueva versión del launcher: v{launcherUpdate.version}</strong></span>
            )}
          </div>
          {launcherUpdateStatus === "available" && (
            <div className="update-strip-actions">
              <button className="btn btn-primary btn-sm" onClick={() => installLauncherUpdate(launcherUpdate)} disabled={isBusy} type="button">
                Actualizar y reiniciar
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setLauncherUpdateDismissed(true)} type="button">
                Más tarde
              </button>
            </div>
          )}
          {launcherUpdateStatus === "error" && (
            <button className="btn btn-primary btn-sm" onClick={() => installLauncherUpdate(launcherUpdate)} disabled={launcherUpdating} type="button">
              Reintentar
            </button>
          )}
        </div>
      )}

      {banner && (
        <div className={`notice-strip notice-${banner.kind}`}>
          <div className="notice-icon">{banner.kind === "error" ? <Icon.Alert /> : <Icon.Check />}</div>
          <div className="notice-copy">
            <strong>{banner.message}</strong>
            {banner.detail && <span>{banner.detail}</span>}
          </div>
          {showDiagActions && (
            <button className="btn btn-ghost btn-sm" onClick={() => void handleOpenDiagnostics()} type="button">
              <Icon.Activity />
              Ver soporte
            </button>
          )}
          <button className="banner-close" onClick={() => setBanner(null)} type="button" aria-label="Cerrar aviso">
            <Icon.X />
          </button>
        </div>
      )}

      <main className="hero-stage">
        <section className="hero-min">
          <div className={`status-badge tone-${hero.tone}`}>
            <span className="status-badge-dot" />
            <span>{statusBadgeText}</span>
          </div>
          <h1>{hero.title}</h1>
          <p className="hero-sub">{hero.subtitle}</p>

          <div className="cta-row">
            <button
              className={`btn-primary-cta mode-${primaryMode}`}
              disabled={primaryDisabled}
              onClick={primaryMode === "blocked" ? () => void handleOpenDiagnostics() : () => void handlePrimary()}
              type="button"
            >
              {primaryBusy || (checkingBusy && !report) ? (
                <span className="spinner" />
              ) : primaryMode === "update" || primaryMode === "install-me3" ? (
                <Icon.Download />
              ) : primaryMode === "blocked" ? (
                <Icon.Alert />
              ) : primaryMode === "running" ? (
                <Icon.Game />
              ) : (
                <Icon.Play />
              )}
              {primaryLabel}
            </button>

            {fpsMod?.available && (
              <div className="quick-wrap">
                <button
                  className="btn-quick"
                  type="button"
                  aria-expanded={quickOpen}
                  aria-haspopup="dialog"
                  disabled={primaryBusy || checkingBusy}
                  onClick={() => setQuickOpen((v) => !v)}
                >
                  <Icon.Sliders />
                  Ajustes rápidos
                  <span className={`quick-chevron ${quickOpen ? "is-open" : ""}`}>
                    <Icon.ChevronDown />
                  </span>
                </button>
                {quickOpen && (
                  <>
                    <button className="quick-backdrop" type="button" aria-label="Cerrar ajustes rápidos" onClick={() => setQuickOpen(false)} />
                    <div className="quick-popover" role="dialog" aria-label="Ajustes rápidos">
                      <div className="quick-title">Ajustes rápidos</div>
                      <div className="quick-row">
                        <div className="quick-row-copy">
                          <strong>Unlock The FPS</strong>
                          <span>Quita el límite de 60 FPS</span>
                        </div>
                        <ToggleSwitch
                          checked={fpsMod.enabled}
                          disabled={safeMode || modsBusy !== null}
                          onChange={(next) => void handleToggleMod(fpsMod, next)}
                          label={`Unlock The FPS: ${fpsMod.enabled ? "activado" : "desactivado"}`}
                        />
                      </div>
                      {safeMode && <p className="quick-note">El modo seguro está activado. Apagalo en Avanzado para usarlo.</p>}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {(primaryBusy || busy === "verify" || busy === "full-check") && (
            <div className="hero-progress">
              <div className="progress-head">
                <span>{progressStage}</span>
                <span>
                  {Math.round(progressPercent)}%
                  {busy === "update" && updateSpeed > 0 ? ` · ${formatBytes(updateSpeed)}/s` : ""}
                </span>
              </div>
              <div className="progress-track progress-track-lg">
                <div className="progress-fill progress-fill-info" style={{ width: `${progressPercent}%` }} />
              </div>
            </div>
          )}

          {primaryMode === "ready" && (
            <p className="hero-note">
              <span className="hero-note-dot" />
              Si Steam está cerrado, lo abrimos automáticamente por vos.
            </p>
          )}
          {primaryMode === "update" && (
            <p className="hero-note">
              <span className="hero-note-dot" />
              Se descarga solo lo necesario. El juego no se abre hasta que estés al día.
            </p>
          )}
          {primaryMode === "install-me3" && (
            <p className="hero-note">
              <span className="hero-note-dot" />
              Se descarga ModEngine3 v0.14.0 y se instala en la carpeta del launcher.
            </p>
          )}
        </section>
      </main>

      <footer className="bottom-bar">
        <button
          className={`status-pill mode-${primaryMode}`}
          type="button"
          onClick={() => void handleOpenDiagnostics()}
          title="Ver estado de la instalación"
        >
          <span className="status-pill-dot" />
          {statusPillText}
        </button>
        {whatsNewLine && (
          <button className="whats-changed" type="button" title="Ver qué cambió" onClick={() => setNotesOpen(true)}>
            <strong>Qué cambió:</strong> {whatsNewLine}
          </button>
        )}
        <div className="bottom-actions">
          <button className="btn-bottom" type="button" onClick={() => void handleCopyLogs()}>
            <Icon.Copy />
            {copiedKey === "logs-copy" ? "¡Copiado!" : "Copiar logs"}
          </button>
          <button className="btn-bottom" type="button" onClick={() => void handleOpenDiagnostics()} aria-label="Abrir Avanzado">
            <Icon.Settings />
            <span>Avanzado</span>
          </button>
        </div>
      </footer>

      {advancedOpen && (
        <>
          <div className="drawer-backdrop open" onClick={() => setAdvancedOpen(false)} />
          <aside className="advanced-drawer open" aria-label="Avanzado y soporte">
            <div className="drawer-head">
              <div>
                <h2>Avanzado / Soporte</h2>
                <p>Solo tocá acá si algo no arranca</p>
              </div>
              <button className="icon-btn" type="button" aria-label="Cerrar Avanzado" onClick={() => setAdvancedOpen(false)}>
                <Icon.X />
              </button>
            </div>

            <nav className="drawer-tabs" aria-label="Secciones de Avanzado">
              <button type="button" className={`drawer-tab ${drawerTab === "general" ? "is-active" : ""}`} onClick={() => setDrawerTab("general")}>General</button>
              <button type="button" className={`drawer-tab ${drawerTab === "reparar" ? "is-active" : ""}`} onClick={() => setDrawerTab("reparar")}>Reparar</button>
              <button type="button" className={`drawer-tab ${drawerTab === "soporte" ? "is-active" : ""}`} onClick={() => setDrawerTab("soporte")}>Soporte</button>
            </nav>

            <div className="drawer-scroll">
              {drawerTab === "general" && (
                <>
                  <section className="drawer-section">
                    <h3>Preferencias del launcher</h3>
                    {config && (
                      <>
                        <label className="toggle-row">
                          <input type="checkbox" checked={config.auto_update} onChange={(e) => void handleToggleAutoUpdate(e.target.checked)} />
                          <span>Actualizar el launcher automáticamente</span>
                        </label>
                        <label className="toggle-row">
                          <input type="checkbox" checked={config.minimize_on_launch} onChange={(e) => void handleToggleMinimize(e.target.checked)} />
                          <span>Minimizar el launcher al iniciar el juego</span>
                        </label>
                      </>
                    )}
                    <button className="btn btn-ghost drawer-wide-btn" type="button" onClick={cycleWallpaper}>
                      <Icon.Sparkle />
                      Cambiar fondo
                    </button>
                  </section>

                  <section className="drawer-section">
                    <h3>Acciones rápidas</h3>
                    <div className="drawer-btn-col">
                      <button
                        className="btn btn-ghost"
                        type="button"
                        onClick={() => void checkLauncherUpdate({ silent: false })}
                        disabled={launcherUpdateStatus === "checking" || launcherUpdateStatus === "downloading" || launcherUpdateStatus === "installing"}
                      >
                        <Icon.Refresh />
                        {launcherUpdateStatus === "checking" ? "Buscando…" : "Buscar actualización del launcher"}
                      </button>
                      {whatsNewForSettings && (
                        <button
                          className="btn btn-ghost"
                          type="button"
                          onClick={() => {
                            setAdvancedOpen(false);
                            setWhatsNewEntry(whatsNewForSettings);
                            setWhatsNewOpen(true);
                          }}
                        >
                          <Icon.Sparkle />
                          Novedades
                        </button>
                      )}
                    </div>
                  </section>

                  <section className="drawer-section">
                    <h3>Rutas</h3>
                    <div className="drawer-paths">
                      <div className="path-block">
                        <span className="path-label">Juego</span>
                        <PathRow
                          value={report?.game.path || config?.game_dir}
                          placeholder="No se encontró la carpeta del juego"
                          onBrowse={() => void handleBrowseDir("game_dir")}
                          onOpen={() => report?.game.path && void handleOpenPath(report.game.path)}
                          disabled={isBusy}
                          copyKey="game-path"
                          onCopy={handleCopyText}
                          copiedKey={copiedKey}
                        />
                      </div>
                      <div className="path-block">
                        <span className="path-label">Carpeta DAYBREAK</span>
                        <PathRow
                          value={report?.daybreak.path || config?.daybreak_dir}
                          placeholder="No se encontró la carpeta de DAYBREAK"
                          onBrowse={() => void handleBrowseDir("daybreak_dir")}
                          onOpen={() => report?.daybreak.path && void handleOpenPath(report.daybreak.path)}
                          disabled={isBusy}
                          copyKey="daybreak-path"
                          onCopy={handleCopyText}
                          copiedKey={copiedKey}
                        />
                      </div>
                      <div className="path-block">
                        <span className="path-label">
                          ModEngine3.exe{diagnostics?.me3_version ? <span className="inline-version">v{diagnostics.me3_version}</span> : null}
                        </span>
                        <PathRow
                          value={report?.me3.path || config?.me3_path}
                          placeholder="No se encontró ModEngine3"
                          onBrowse={() => void handleBrowseMe3()}
                          onOpen={() => report?.me3.path && void handleOpenPath(report.me3.path)}
                          disabled={isBusy}
                          copyKey="me3-path"
                          onCopy={handleCopyText}
                          copiedKey={copiedKey}
                        />
                      </div>
                    </div>
                    {report?.game.issues.map((issue, i) => (
                      <div className="issue" key={`g-${i}`}><span className="issue-dot" />{issue}</div>
                    ))}
                    {report?.daybreak.issues.map((issue, i) => (
                      <div className="issue" key={`d-${i}`}><span className="issue-dot" />{issue}</div>
                    ))}
                    {report?.me3.issues.map((issue, i) => (
                      <div className="issue" key={`m-${i}`}><span className="issue-dot" />{issue}</div>
                    ))}
                    <button className="btn btn-ghost drawer-wide-btn" type="button" onClick={() => void handleDetect()} disabled={isBusy}>
                      <Icon.Search />
                      Buscar instalación
                    </button>
                  </section>
                </>
              )}

              {drawerTab === "reparar" && (
                <>
                  <section className="drawer-section">
                    <h3>DAYBREAK</h3>
                    <div className="drawer-status-list">
                      <div className="drawer-status-row">
                        <span className={`drawer-dot ${packReport ? (packReport.up_to_date ? "is-ok" : "is-warn") : needsUpdate ? "is-warn" : "is-ok"}`} />
                        <div>
                          <strong>DAYBREAK{modReport ? ` · v${modReport.version}` : packReport ? ` · v${packReport.version}` : ""}</strong>
                          <small>
                            {packReport
                              ? `Snapshot ${packReport.full_version} · ${packReport.files_ok}/${packReport.files_total} OK${packReport.checked_hashes ? " (SHA-256)" : ""}`
                              : fullReport
                                ? `Snapshot ${fullReport.version} · ${fullReport.files_ok}/${fullReport.files_total} OK`
                                : fullError ?? "El mod entero (base + skins) en una sola verificación"}
                          </small>
                        </div>
                        {modReport && <StatusBadgeLite ok={modVerified && fullVerified} label={needsUpdate ? "Actualizar" : "Al día"} warn={needsUpdate} />}
                      </div>
                    </div>

                    {packPending && packReport && packReport.sample_files.length > 0 && (
                      <div className="pending-box">
                        <div className="pending-head">
                          <span>
                            Se restaurarán <strong>{packReport.missing_count + packReport.mismatched_count} archivos</strong>.
                          </span>
                        </div>
                        <div className="pending-list">
                          {packReport.sample_files.slice(0, 5).map((f) => (
                            <div className="pending-item" key={f.path}>
                              <code>{f.path}</code>
                              <span className="reason-tag">{f.reason === "missing" ? "Falta" : f.reason === "size" ? "Tamaño" : "SHA-256"}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {!packPending && fullPending && fullReport && fullReport.sample_files.length > 0 && (
                      <div className="pending-box">
                        <div className="pending-head">
                          <span>
                            Se restaurarán <strong>{fullReport.missing_count + fullReport.mismatched_count} archivos</strong> ({formatBytes(fullReport.part_bytes_to_download)}).
                          </span>
                        </div>
                        <div className="pending-list">
                          {fullReport.sample_files.slice(0, 5).map((f) => (
                            <div className="pending-item" key={f.path}>
                              <code>{f.path}</code>
                              <span className="reason-tag">{f.reason === "missing" ? "Falta" : f.reason === "size" ? "Tamaño" : "SHA-256"}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="drawer-btn-col">
                      <button className="btn btn-ghost" type="button" disabled={isBusy || !config?.daybreak_dir} onClick={() => void handleVerifyPackQuick()}>
                        <Icon.Refresh />
                        Verificar DAYBREAK
                      </button>
                      <button className="btn btn-ghost" type="button" disabled={isBusy || !config?.daybreak_dir} onClick={() => void handleVerifyPackDeep()}>
                        <Icon.Shield />
                        Verificación profunda (SHA-256)
                      </button>
                      {needsUpdate ? (
                        <button
                          className={`btn ${confirmFullRepair ? "btn-primary" : "btn-ghost"}`}
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleFullRepair()}
                        >
                          <Icon.Download />
                          {confirmFullRepair
                            ? `¿Seguro? Reparar${fullReport && fullPending ? ` (${formatBytes(fullReport.part_bytes_to_download)})` : ""}`
                            : `Reparar instalación${fullReport && fullPending ? ` (${formatBytes(fullReport.part_bytes_to_download)})` : ""}`}
                        </button>
                      ) : (
                        <p className="drawer-note drawer-note-ok">Sin descargas pendientes.</p>
                      )}
                      {gameRunning && (
                        <button className={`btn btn-stop ${confirmClose ? "is-confirming" : ""}`} type="button" disabled={closingGame} onClick={() => void handleCloseGame()}>
                          {closingGame ? <span className="spinner" /> : <Icon.Stop />}
                          {closingGame ? "Cerrando…" : confirmClose ? "¿Seguro? Clic para cerrar el juego" : "Cerrar juego"}
                        </button>
                      )}
                    </div>

                    <div className="drawer-divider" />

                    <div className="drawer-btn-col">
                      <button
                        className={`btn ${confirmMe3Install ? "btn-primary" : "btn-ghost"}`}
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleReinstallModEngine()}
                        title="Descarga ModEngine3 v0.14.0 y lo instala en la carpeta del launcher"
                      >
                        <Icon.Download />
                        {busy === "me3-install" ? "Instalando ModEngine3…" : confirmMe3Install ? "¿Seguro? Reinstalar ModEngine3" : "Reinstalar ModEngine3"}
                      </button>
                      <button
                        className={`btn ${confirmRestoreSave ? "btn-primary" : "btn-ghost"}`}
                        type="button"
                        disabled={isBusy || gameRunning || !config?.daybreak_dir}
                        onClick={() => void handleRestoreSave()}
                        title="Restaura el último respaldo automático de tus partidas (.sl2 / .co2)"
                      >
                        <Icon.Refresh />
                        {busy === "save-restore" ? "Restaurando save…" : confirmRestoreSave ? "¿Seguro? Restaurar último save" : "Restaurar último save"}
                      </button>
                      <p className="drawer-note">Tus partidas se respaldan solos al iniciar el juego (últimas 5 copias en .daybreak-saves/).</p>
                    </div>
                    <p className="drawer-note">La reparación conserva tus .ini y el perfil .me3 si ya existen. Lo reemplazado queda en .daybreak-backup/.</p>
                  </section>

                  <section className="drawer-section">
                    <h3>Componentes técnicos</h3>
                    {modsError && !profileMods && <div className="inline-note">{modsError}</div>}
                    {!profileMods && !modsError && <div className="inline-note">Cargando mods del perfil…</div>}
                    {profileMods && (
                      <>
                        <div className="drawer-toggle-list">
                          {advancedToggleMods.map((m) => (
                            <div className="drawer-toggle-row" key={m.path}>
                              <div className="mod-toggle-info">
                                <div className="mod-toggle-name">
                                  <span>{m.name}</span>
                                  {m.category === "seamless" && <span className="tag tag-gold">Importante</span>}
                                </div>
                                <p>{m.description}</p>
                              </div>
                              <ToggleSwitch
                                checked={m.enabled}
                                onChange={(next) => void handleToggleMod(m, next)}
                                disabled={modsBusy !== null}
                                label={`${m.name}: ${m.enabled ? "activado" : "desactivado"}`}
                              />
                            </div>
                          ))}
                          <div className="drawer-toggle-row">
                            <div className="mod-toggle-info">
                              <div className="mod-toggle-name"><span>Modo seguro</span></div>
                              <p>Desactiva Seamless Coop y los extras para diagnosticar fallos. El núcleo de DAYBREAK sigue activo.</p>
                            </div>
                            <ToggleSwitch
                              checked={safeMode}
                              onChange={(next) => void handleSafeMode(next)}
                              disabled={modsBusy !== null || toggleableMods.length === 0}
                              label={`Modo seguro: ${safeMode ? "activado" : "desactivado"}`}
                            />
                          </div>
                        </div>
                        <button
                          className={`btn btn-sm ${confirmRestoreProfile ? "btn-primary" : "btn-ghost"} drawer-wide-btn`}
                          onClick={() => void handleRestoreProfile()}
                          disabled={profileRestoring || modsBusy !== null || busy !== null}
                          type="button"
                        >
                          <Icon.Download />
                          {profileRestoring ? "Restaurando…" : confirmRestoreProfile ? "¿Seguro? Reemplazar perfil" : "Restaurar perfil .me3 oficial"}
                        </button>
                      </>
                    )}
                  </section>
                </>
              )}

              {drawerTab === "soporte" && (
                <>
                  <section className="drawer-section">
                    <button className="btn btn-primary drawer-wide-btn drawer-copy-main" type="button" onClick={() => void handleCopyLogs()}>
                      <Icon.Copy />
                      {copiedKey === "logs-copy" ? "¡Copiado!" : "Copiar diagnóstico para Discord"}
                    </button>
                    <div className="diag-full soporte-summary">
                      <div><span>Launcher</span><code>v{launcherVersion || diagnostics?.launcher_version || "?"}</code></div>
                      <div><span>Juego</span><code>{runtime.game_running ? `Abierto${runtime.game_pid ? ` · PID ${runtime.game_pid}` : ""}` : "Cerrado"}</code></div>
                      <div>
                        <span>Steam</span>
                        <code>{runtime.steam_running ? "Abierto" : "Cerrado"}</code>
                        {!runtime.steam_running && (
                          <button className="link-btn" type="button" onClick={() => void handleStartSteam()} disabled={steamBusy}>
                            {steamBusy ? "Abriendo…" : "Abrir Steam"}
                          </button>
                        )}
                      </div>
                      <div><span>Perfil</span><code>{diagnostics?.profile_name ?? report?.daybreak.profile_name ?? "—"}</code></div>
                      <div>
                        <span>Snapshot</span>
                        <code>
                          {packReport
                            ? `${packReport.full_version} · ${packReport.missing_count} faltantes · ${packReport.mismatched_count} distintos`
                            : diagnostics?.full_snapshot_version
                              ? `${diagnostics.full_snapshot_version} · ${diagnostics.full_missing_count ?? 0} faltantes · ${diagnostics.full_mismatched_count ?? 0} distintos`
                              : "sin revisar"}
                        </code>
                      </div>
                    </div>
                  </section>

                  <section className="drawer-section">
                    <h3>Archivos</h3>
                    <div className="support-grid">
                      {config?.daybreak_dir && (
                        <button className="btn btn-ghost" type="button" onClick={() => void handleOpenPath(config.daybreak_dir!)}>
                          <Icon.Folder />
                          Carpeta DAYBREAK
                        </button>
                      )}
                      <button className="btn btn-ghost" type="button" onClick={() => void handleOpenLogs()}>
                        <Icon.Folder />
                        Carpeta de logs
                      </button>
                      {diagnostics?.crash_dumps_dir && (
                        <button className="btn btn-ghost" type="button" onClick={() => void handleOpenPath(diagnostics.crash_dumps_dir!)}>
                          <Icon.Folder />
                          Crash dumps
                        </button>
                      )}
                      <button
                        className="btn btn-ghost"
                        type="button"
                        onClick={async () => {
                          await refreshDiagnostics();
                          await refreshRuntime();
                          addLog("info", "Diagnóstico actualizado.");
                        }}
                      >
                        <Icon.Refresh />
                        Actualizar diagnóstico
                      </button>
                    </div>
                    {diagnostics?.latest_me3_log && (
                      <button className="btn btn-ghost drawer-wide-btn" type="button" onClick={() => void handleOpenFile(diagnostics.latest_me3_log!)}>
                        <Icon.Activity />
                        Abrir último log de ModEngine3
                      </button>
                    )}
                  </section>

                  {config && (
                    <details className="drawer-details">
                      <summary>URLs de manifiestos (solo mantenimiento)</summary>
                      <div className="form-group">
                        <label htmlFor="manifest-url">Manifiesto del parche</label>
                        <div className="input-row">
                          <input id="manifest-url" className="text-input" value={manifestDraft} onChange={(e) => setManifestDraft(e.target.value)} placeholder="https://raw.githubusercontent.com/…/manifest.json" spellCheck={false} />
                          <button className="btn btn-primary" onClick={() => void handleSaveManifest()} disabled={isBusy || manifestDraft.trim() === config.manifest_url} type="button">Guardar</button>
                        </div>
                      </div>
                      <div className="form-group">
                        <label htmlFor="full-manifest-url">Snapshot completo</label>
                        <div className="input-row">
                          <input id="full-manifest-url" className="text-input" value={fullManifestDraft} onChange={(e) => setFullManifestDraft(e.target.value)} placeholder="https://raw.githubusercontent.com/…/full-manifest.json" spellCheck={false} />
                          <button className="btn btn-primary" onClick={() => void handleSaveFullManifest()} disabled={isBusy || fullManifestDraft.trim() === config.full_manifest_url} type="button">Guardar</button>
                        </div>
                      </div>
                    </details>
                  )}
                </>
              )}
            </div>
          </aside>
        </>
      )}


      {notesOpen && modReport && (
        <div className="modal-backdrop" onClick={() => setNotesOpen(false)}>
          <div className="modal whats-new-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>Qué cambió</h2>
                <p className="modal-sub">
                  DAYBREAK v{modReport.version}
                  {modDate ? ` · ${modDate}` : ""}
                </p>
              </div>
              <button className="icon-btn" onClick={() => setNotesOpen(false)} type="button" aria-label="Cerrar">
                <Icon.X />
              </button>
            </div>
            <div className="notes-full">
              {modNotes
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
            </div>
            <div className="modal-footer whats-new-footer">
              <span className="whats-new-note">¡Gracias por usar Daybreak Launcher!</span>
              <div className="modal-footer-actions">
                <button className="btn btn-primary" onClick={() => setNotesOpen(false)} type="button">
                  ¡A jugar!
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
}
