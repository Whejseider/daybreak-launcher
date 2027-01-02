#!/usr/bin/env python3
"""
Publica una instalación COMPLETA de DAYBREAK en GitHub Releases.

A diferencia de publish.py (parche incremental, un asset por archivo),
este script sube un snapshot completo de la instalación del maintainer
partido en ZIPs (ZIP_STORED) de hasta --part-size-mb, para que el
launcher pueda reparar archivos base borrados/ausentes (dlls, tools,
SeamlessCoop y todo mod/). El launcher consume full-manifest.json:

  {"schema": 1, "version": ..., "name": ..., "notes": ...,
   "published_at": ..., "parts": [{"name", "size", "sha256", "url"}, ...],
   "files": [{"path", "size", "sha256", "part"[, "preserve_if_exists"]}, ...]}

Ejemplos:
  # Solo generar full-manifest.json localmente (sin subir nada)
  python tools/publish_full.py --source C:\\daybreak --version 2027-01-02-full1 --dry-run

  # Publicar de verdad en GitHub (requiere gh autenticado)
  python tools/publish_full.py --source C:\\daybreak --version 2027-01-02-full1
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

# Reutilizar helpers de publish.py (mismo directorio). Si publish.py no está,
# se duplican las versiones mínimas equivalentes.
try:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from publish import (  # noqa: E402
        existing_asset_names,
        normalize_rel,
        release_exists,
        run,
        sha256_stream,
    )
except Exception:  # pragma: no cover - fallback si se copia el script solo

    def sha256_stream(fh, chunk_size=1024 * 1024):
        h = hashlib.sha256()
        size = 0
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
        return size, h.hexdigest()

    def normalize_rel(name: str) -> str:
        name = name.replace("\\", "/").lstrip("./")
        if not name or name.endswith("/"):
            return ""
        parts = [p for p in name.split("/") if p and p != "."]
        if any(p == ".." for p in parts):
            raise ValueError(f"Ruta no permitida: {name}")
        return "/".join(parts)

    def run(cmd, cwd=None, check=True):
        print("+", " ".join(str(c) for c in cmd), flush=True)
        res = subprocess.run(cmd, cwd=cwd)
        if check and res.returncode != 0:
            raise SystemExit(f"Comando falló con código {res.returncode}: {' '.join(map(str, cmd))}")
        return res.returncode

    def release_exists(repo: str, tag: str) -> bool:
        res = subprocess.run(
            ["gh", "release", "view", tag, "--repo", repo],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return res.returncode == 0

    def existing_asset_names(repo: str, tag: str):
        res = subprocess.run(
            ["gh", "release", "view", tag, "--repo", repo, "--json", "assets", "--jq", ".assets[].name"],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            return set()
        return {line.strip() for line in res.stdout.splitlines() if line.strip()}


DEFAULT_REPO = "Whejseider/daybreak-launcher"
DEFAULT_NAME = "DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul (instalación completa)"

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

# Directorios excluidos solo en la raíz de la instalación.
TOP_EXCLUDED_DIRS = {"logs", "fix-backup-20270101", ".daybreak-backup"}
# Segmentos excluidos en cualquier profundidad.
ANYWHERE_EXCLUDED_SEGMENTS = {"logs", "crashdumps"}

# Archivos puntuales a preservar (además de la regla general de .ini).
PRESERVE_EXACT = {
    "seamlesscoop/nrsc_settings.ini",
    "dll/serverredirector/cl_server_redirector.ini",
    "tools/chancesetter.ini",
    "dll/unlockthefps/config.ini",
}
# Cualquier .ini bajo estas carpetas de primer nivel se preserva.
PRESERVE_INI_TOP = {"dll", "tools", "seamlesscoop"}


def detectar_source_default():
    """Carpeta DAYBREAK por defecto según la plataforma (o None si no se encuentra)."""
    if sys.platform.startswith("win"):
        return Path(r"C:\daybreak")
    if sys.platform.startswith("linux"):
        for patron in ("/run/media/misterf/*/daybreak", "/run/media/*/*/daybreak"):
            candidatos = sorted(p for p in Path("/").glob(patron.lstrip("/")) if p.is_dir())
            if candidatos:
                return candidatos[0]
        return None
    return None


def normalize_full(name: str) -> str:
    """
    Normaliza a forward slash y rechaza '..'.

    Se reutiliza normalize_rel de publish.py para la validación (rechazo de
    '..'), pero su descarte de leeme.txt/readme.txt de raíz no aplica a un
    snapshot completo, así que la ruta conservada es la propia.
    """
    normalize_rel(name)  # valida y rechaza '..' (levanta ValueError)
    parts = [p for p in name.replace("\\", "/").split("/") if p and p != "."]
    if any(p == ".." for p in parts):
        raise ValueError(f"Ruta no permitida: {name}")
    return "/".join(parts)


def is_excluded(rel: str) -> bool:
    parts = rel.split("/")
    filename = parts[-1]
    low = filename.lower()
    if rel.lower() == "mod/r.bin":
        return True
    if parts[0].lower() in TOP_EXCLUDED_DIRS:
        return True
    if len(parts) == 1 and low.endswith(".zip"):
        return True
    if any(seg.lower() in ANYWHERE_EXCLUDED_SEGMENTS for seg in parts[:-1]):
        return True
    if "bkp" in low:
        return True
    if low.endswith((".log", ".dmp", ".tmp", ".bak", "~")) or ".bak-" in low:
        return True
    return False


def preserve_if_exists(rel: str) -> bool:
    parts = rel.split("/")
    low_name = parts[-1].lower()
    if len(parts) == 1 and low_name.endswith(".me3"):
        return True
    if rel.lower() in PRESERVE_EXACT:
        return True
    if len(parts) > 1 and parts[0].lower() in PRESERVE_INI_TOP and low_name.endswith(".ini"):
        return True
    return False


def iter_source_files(src: Path):
    """
    Recorre src en orden, excluye lo no publicable y calcula size+SHA-256
    (streaming de 1 MiB vía sha256_stream) de cada archivo incluido.
    Devuelve (entradas ordenadas por path, cantidad de archivos excluidos).
    """
    entries = []
    excluded = 0
    for root, dirs, files in os.walk(src):
        root_path = Path(root)
        rel_root = root_path.relative_to(src).as_posix() if root_path != src else "."
        keep = []
        for d in dirs:
            if d in (".git", "__MACOSX"):
                continue
            if d.lower() in ANYWHERE_EXCLUDED_SEGMENTS or (rel_root == "." and d.lower() in TOP_EXCLUDED_DIRS):
                excluded += sum(len(fs) for _r, _d, fs in os.walk(root_path / d))
                continue
            keep.append(d)
        dirs[:] = sorted(keep)
        for fn in sorted(files):
            path = root_path / fn
            try:
                rel = normalize_full(path.relative_to(src).as_posix())
            except ValueError as exc:
                raise SystemExit(str(exc))
            if not rel:
                continue
            if is_excluded(rel):
                excluded += 1
                continue
            with path.open("rb") as fh:
                size, digest = sha256_stream(fh)
            entries.append({"path": rel, "abs": path, "size": size, "sha256": digest})
    entries.sort(key=lambda e: e["path"])
    return entries, excluded


def group_parts(entries, part_limit_bytes: int):
    """Agrupa entradas (ya ordenadas por path) acumulando hasta el límite.

    Un archivo que por sí solo supera el límite va solo en su parte.
    """
    groups = []
    current = []
    current_size = 0
    for entry in entries:
        if current and current_size + entry["size"] > part_limit_bytes:
            groups.append(current)
            current = []
            current_size = 0
        current.append(entry)
        current_size += entry["size"]
    if current:
        groups.append(current)
    return groups


def part_url(repo: str, tag: str, part_name: str) -> str:
    return f"https://github.com/{repo}/releases/download/{tag}/{part_name}"


def existing_assets(repo: str, tag: str):
    """
    Mapa nombre -> tamaño de los assets actuales del release.

    existing_asset_names (publish.py) solo trae nombres; acá hace falta el
    tamaño para el resume, por eso se consulta `gh release view --json assets`.
    """
    res = subprocess.run(
        ["gh", "release", "view", tag, "--repo", repo, "--json", "assets"],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        return {}
    try:
        data = json.loads(res.stdout or "{}")
        result = {}
        for asset in data.get("assets", []):
            size = asset.get("size")
            result[asset["name"]] = int(size) if size is not None else None
        return result
    except Exception:
        return {name: None for name in existing_asset_names(repo, tag)}


def validate_manifest(manifest) -> None:
    paths = [f["path"] for f in manifest["files"]]
    if len(paths) != len(set(paths)):
        raise SystemExit("Validación falló: hay paths duplicados en files")
    n_parts = len(manifest["parts"])
    part_names = [p["name"] for p in manifest["parts"]]
    if len(part_names) != len(set(part_names)):
        raise SystemExit("Validación falló: hay nombres de parte duplicados")
    for p in manifest["parts"]:
        if not SHA256_RE.match(str(p.get("sha256", ""))):
            raise SystemExit(f"Validación falló: SHA-256 inválido en la parte {p.get('name')}")
    for f in manifest["files"]:
        if not SHA256_RE.match(str(f.get("sha256", ""))):
            raise SystemExit(f"Validación falló: SHA-256 inválido para {f.get('path')}")
        if not (1 <= int(f.get("part", 0)) <= n_parts):
            raise SystemExit(f"Validación falló: parte fuera de rango para {f.get('path')}")


def create_part_zip(dst: Path, members) -> None:
    with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_STORED) as zf:
        for entry in members:
            zf.write(str(entry["abs"]), arcname=entry["path"])


def upload_with_retries(repo: str, tag: str, zip_path: Path, clobber: bool) -> None:
    cmd = ["gh", "release", "upload", tag, str(zip_path), "--repo", repo]
    if clobber:
        cmd.append("--clobber")
    for attempt in range(1, 4):
        try:
            run(cmd)
            return
        except SystemExit:
            if attempt == 3:
                raise
            print(f"Reintentando subida de {zip_path.name} (intento {attempt + 1})...", flush=True)
            time.sleep(3 * attempt)


def main():
    ap = argparse.ArgumentParser(
        description="Publicá una instalación completa de DAYBREAK en GitHub Releases (partes ZIP_STORED)"
    )
    ap.add_argument(
        "--source",
        help="Carpeta DAYBREAK a snapshotea (default: C:\\daybreak en Windows o "
        "/run/media/misterf/*/daybreak en Linux)",
    )
    ap.add_argument("--version", required=True, help="Versión del snapshot completo, por ejemplo 2027-01-02-full1")
    ap.add_argument("--repo", default=DEFAULT_REPO, help=f"Repositorio GitHub (default: {DEFAULT_REPO})")
    ap.add_argument(
        "--repo-dir",
        default=str(Path(__file__).resolve().parent.parent),
        help="Carpeta local del repo del launcher (donde va full-manifest.json)",
    )
    ap.add_argument("--tag", help="Tag del release (default: full-<version>)")
    ap.add_argument("--part-size-mb", type=int, default=384, help="Tamaño máximo aproximado por parte en MiB (default: 384)")
    ap.add_argument("--dry-run", action="store_true", help="No crea zips ni sube nada; solo escribe full-manifest.json local")
    ap.add_argument("--no-git", action="store_true", help="No hace commit/push de full-manifest.json")
    ap.add_argument("--keep-parts", action="store_true", help="No borra los ZIPs temporales de las partes")
    ap.add_argument("--notes", default="", help="Notas de la versión / del release")
    ap.add_argument("--name", default=DEFAULT_NAME, help="Nombre visible del snapshot")
    args = ap.parse_args()

    if args.part_size_mb <= 0:
        ap.error("--part-size-mb debe ser mayor que cero")

    repo_dir = Path(args.repo_dir).resolve()
    tag = args.tag or f"full-{args.version}"
    notes = args.notes or f"Instalación completa de DAYBREAK {args.version}. Snapshot completo para reparar archivos base."

    if args.source:
        source = Path(args.source).expanduser().resolve()
    else:
        detected = detectar_source_default()
        if detected is None:
            ap.error(
                "No se detectó la carpeta DAYBREAK (Windows: C:\\daybreak; "
                "Linux: /run/media/misterf/*/daybreak). Pasá --source."
            )
        source = detected.expanduser().resolve()
    if not source.is_dir():
        raise SystemExit(f"No existe la carpeta DAYBREAK: {source}")

    print(f"Buscando archivos en {source}...", flush=True)
    entries, excluded = iter_source_files(source)
    if not entries:
        raise SystemExit("No se encontraron archivos para publicar (todo quedó excluido)")

    # Validación temprana de archivos antes de subir nada.
    seen = set()
    for e in entries:
        if e["path"] in seen:
            raise SystemExit(f"Validación falló: path duplicado {e['path']}")
        seen.add(e["path"])
        if not SHA256_RE.match(e["sha256"]):
            raise SystemExit(f"Validación falló: SHA-256 inválido para {e['path']}")

    part_limit = args.part_size_mb * 1024 * 1024
    groups = group_parts(entries, part_limit)
    total_bytes = sum(e["size"] for e in entries)
    print(
        f"{len(entries)} archivos, {total_bytes / (1024**3):.2f} GiB "
        f"({excluded} excluidos), {len(groups)} parte(s) de hasta {args.part_size_mb} MiB",
        flush=True,
    )

    files_manifest = []
    for idx, group in enumerate(groups, 1):
        for e in group:
            item = {"path": e["path"], "size": e["size"], "sha256": e["sha256"], "part": idx}
            if preserve_if_exists(e["path"]):
                item["preserve_if_exists"] = True
            files_manifest.append(item)

    parts_manifest = []
    if args.dry_run:
        print("DRY-RUN: no se crean ZIPs ni se sube nada.", flush=True)
        print(
            "DRY-RUN: el tamaño de cada parte es la suma de sus archivos y el "
            "SHA-256 es un placeholder determinístico (hash de path:sha de sus "
            "archivos); los valores reales del ZIP se calculan al publicar.",
            flush=True,
        )
        for idx, group in enumerate(groups, 1):
            part_name = f"part-{idx:04d}.zip"
            size = sum(e["size"] for e in group)
            placeholder = hashlib.sha256(
                "\n".join(f"{e['path']}:{e['sha256']}" for e in group).encode("utf-8")
            ).hexdigest()
            parts_manifest.append(
                {
                    "name": part_name,
                    "size": size,
                    "sha256": placeholder,
                    "url": part_url(args.repo, tag, part_name),
                }
            )
            print(
                f"[dry-run {idx}/{len(groups)}] {part_name}: {len(group)} archivos, "
                f"{size / (1024**2):.1f} MiB (estimado)",
                flush=True,
            )
    else:
        if not release_exists(args.repo, tag):
            run(
                [
                    "gh",
                    "release",
                    "create",
                    tag,
                    "--repo",
                    args.repo,
                    "--title",
                    f"Instalación completa {args.version}",
                    "--notes",
                    notes,
                    "--latest=false",
                    "--prerelease",
                ]
            )
        else:
            print(f"El release {tag} ya existe; se reutiliza.", flush=True)

        existing = existing_assets(args.repo, tag)
        workdir = Path(tempfile.mkdtemp(prefix="daybreak-full-"))
        try:
            for idx, group in enumerate(groups, 1):
                part_name = f"part-{idx:04d}.zip"
                dst = workdir / part_name
                print(
                    f"[{idx}/{len(groups)}] {part_name}: {len(group)} archivos, "
                    f"{sum(e['size'] for e in group) / (1024**2):.1f} MiB...",
                    flush=True,
                )
                create_part_zip(dst, group)
                with dst.open("rb") as fh:
                    zip_size, zip_digest = sha256_stream(fh)
                parts_manifest.append(
                    {
                        "name": part_name,
                        "size": zip_size,
                        "sha256": zip_digest,
                        "url": part_url(args.repo, tag, part_name),
                    }
                )
                if existing.get(part_name) == zip_size:
                    print(f"  {part_name} ya existe en el release con el mismo tamaño; se omite la subida.", flush=True)
                    if not args.keep_parts:
                        dst.unlink(missing_ok=True)
                    continue
                clobber = part_name in existing
                if clobber:
                    print(f"  {part_name} ya existe con otro tamaño; se reemplaza.", flush=True)
                upload_with_retries(args.repo, tag, dst, clobber)
                existing[part_name] = zip_size
                print(
                    f"  {part_name} subido ({zip_size / (1024**2):.1f} MiB, sha256 {zip_digest[:12]}...).",
                    flush=True,
                )
                if not args.keep_parts:
                    # Borrar apenas sube: si no, en /tmp (tmpfs) se acumulan todas las partes.
                    dst.unlink(missing_ok=True)
        finally:
            if args.keep_parts:
                print(f"--keep-parts: las partes quedan en {workdir}", flush=True)
            else:
                shutil.rmtree(workdir, ignore_errors=True)

    manifest = {
        "schema": 1,
        "version": args.version,
        "name": args.name,
        "notes": notes,
        "published_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "parts": parts_manifest,
        "files": files_manifest,
    }
    validate_manifest(manifest)

    repo_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = repo_dir / "full-manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(f"full-manifest.json escrito: {manifest_path} ({len(files_manifest)} archivos, {len(parts_manifest)} parte(s))", flush=True)

    if args.dry_run or args.no_git:
        print("No se hace commit/push.")
        return

    run(["git", "add", "full-manifest.json"], cwd=repo_dir)
    status = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=repo_dir)
    if status.returncode != 0:
        run(["git", "commit", "-m", f"full: publicar instalación completa {args.version}"], cwd=repo_dir)
        run(["git", "push"], cwd=repo_dir)
    else:
        print("full-manifest.json sin cambios; nada para commitear.")


if __name__ == "__main__":
    main()
