export interface Config {
  game_dir: string | null;
  daybreak_dir: string | null;
  me3_path: string | null;
  manifest_url: string;
  full_manifest_url: string;
  auto_update: boolean;
  disabled_natives: string[];
  minimize_on_launch: boolean;
  close_to_tray: boolean;
  discord_rpc: boolean;
}

export interface ProfileMod {
  path: string;
  name: string;
  description: string;
  optional: boolean;
  toggleable: boolean;
  enabled: boolean;
  available: boolean;
  category: "seamless" | "optional" | "core" | string;
}

export interface ProfileMods {
  profile_path: string;
  profile_name: string;
  mods: ProfileMod[];
  toggleable_count: number;
  enabled_count: number;
  safe_mode: boolean;
}

export interface RuntimeStatus {
  game_running: boolean;
  game_pid: number | null;
  steam_running: boolean;
}

export interface RestoreProfileResult {
  config: Config;
  profile_path: string;
  backup_path: string | null;
}

export interface Diagnostics {
  launcher_version: string;
  launcher_log: string | null;
  me3_output_log: string;
  latest_me3_log: string | null;
  latest_crash_dump: string | null;
  crash_dumps_dir: string | null;
  daybreak_logs_dir: string | null;
  game_running: boolean;
  steam_running: boolean;
  profile_path: string | null;
  profile_name: string | null;
  me3_path: string | null;
  me3_version: string | null;
  daybreak_dir: string | null;
  game_dir: string | null;
  disabled_natives: string[];
  safe_mode: boolean;
  full_snapshot_version: string | null;
  full_missing_count: number | null;
  full_mismatched_count: number | null;
  full_sample: string[];
}

export interface FullReport {
  version: string;
  name: string;
  published_at: string | null;
  files_total: number;
  files_ok: number;
  missing_count: number;
  mismatched_count: number;
  bytes_total: number;
  bytes_to_repair: number;
  parts_total: number;
  parts_needed: number[];
  part_bytes_to_download: number;
  sample_files: FileNeed[];
  checked_hashes: boolean;
  up_to_date: boolean;
}

export interface FullRepairProgress {
  phase: string;
  bytes_done: number;
  bytes_total: number;
  files_done: number;
  files_total: number;
  parts_done: number;
  parts_total: number;
  current_file: string;
}

export interface PackReport {
  version: string;
  full_version: string;
  name: string;
  files_total: number;
  files_ok: number;
  missing_count: number;
  mismatched_count: number;
  checked_hashes: boolean;
  up_to_date: boolean;
  needs_patch: boolean;
  needs_full: boolean;
  patch_bytes_to_update: number;
  full_part_bytes_to_download: number;
  parts_needed: number[];
  sample_files: FileNeed[];
}

export interface FullRepairSummary {
  version: string;
  repaired_files: number;
  downloaded_bytes: number;
  parts_downloaded: number;
  backup_path: string | null;
}

export interface GameCheck {
  path: string;
  exists: boolean;
  valid: boolean;
  issues: string[];
}

export interface DaybreakCheck {
  path: string;
  exists: boolean;
  valid: boolean;
  profile_name: string | null;
  profile_path: string | null;
  required_natives: string[];
  missing_natives: string[];
  issues: string[];
}

export interface Me3Check {
  path: string | null;
  valid: boolean;
  issues: string[];
}

export interface InstallReport {
  game: GameCheck;
  daybreak: DaybreakCheck;
  me3: Me3Check;
}

export interface Detection {
  game_dir: string | null;
  daybreak_dir: string | null;
  me3_path: string | null;
  report: InstallReport;
}

export interface FileNeed {
  path: string;
  size: number;
  reason: "missing" | "size" | "hash";
}

export interface ModReport {
  version: string;
  name: string;
  notes: string | null;
  published_at: string | null;
  files_total: number;
  files_ok: number;
  missing_count: number;
  mismatched_count: number;
  bytes_total: number;
  bytes_to_update: number;
  files_to_update: FileNeed[];
  base_missing: string[];
  base_ok: boolean;
  up_to_date: boolean;
  from_cache: boolean;
}

export interface VerifyProgress {
  done: number;
  total: number;
  current: string;
}

export interface UpdateProgress {
  phase: string;
  bytes_done: number;
  bytes_total: number;
  files_done: number;
  files_total: number;
  current_file: string;
}

export interface UpdateSummary {
  updated_files: number;
  downloaded_bytes: number;
  version: string;
}

export interface PingResult {
  version: string;
}

export interface ModEngineInstallResult {
  config: Config;
  path: string;
  version: string;
}

export interface ModEngineInstallProgress {
  phase: string;
  bytes_done: number;
  bytes_total: number;
  current_file: string;
}

export interface RestoreSaveSummary {
  restored_files: number;
  backup_dir: string;
  pre_restore_dir: string | null;
}

export interface LaunchResult {
  started: boolean;
  message: string;
  warning: string | null;
}

export interface AppError {
  code?: string;
  message?: string;
  detail?: string;
}

export interface LogEntry {
  time: string;
  level: "info" | "warn" | "error" | "ok";
  message: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function errorToParts(err: unknown): { message: string; detail?: string; code?: string } {
  if (typeof err === "string") return { message: err };
  if (err && typeof err === "object") {
    const e = err as AppError;
    if (e.message) return { message: e.message, detail: e.detail, code: e.code };
    try {
      return { message: JSON.stringify(err) };
    } catch {
      return { message: "Error desconocido" };
    }
  }
  return { message: "Error desconocido" };
}
