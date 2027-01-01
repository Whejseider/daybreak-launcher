#!/usr/bin/env python3
"""
Publica el parche del mod en GitHub Releases de forma incremental.

- Calcula SHA-256 de cada archivo del paquete (ZIP o carpeta).
- Compara con manifest.json del repo:
  * Si un archivo no cambió, reutiliza la URL anterior.
  * Si cambió o es nuevo, lo sube como asset <sha256>.bin a un release nuevo.
- Actualiza manifest.json y lo commitea/pushea al repo.

Ejemplos:
  # Solo generar/actualizar manifest.json localmente (sin subir nada)
  python tools/publish.py --zip /ruta/DAYBREAK-SKINES-FIXED.zip --version 2027.01.01 --dry-run

  # Publicar de verdad en GitHub (requiere gh autenticado)
  python tools/publish.py --zip /ruta/DAYBREAK-SKINES-FIXED.zip --version 2027.01.01
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_REPO = "Whejseider/daybreak-launcher"
DEFAULT_NAME = "DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul"

# Archivos base de Daybreak que el launcher exige antes de tocar el parche.
DEFAULT_BASE_REQUIRED = [
    "Daybreak Launcher - 2.1.9 Hotfix-1.me3",
    "dll/ServerRedirector/cl_server_redirector.dll",
    "dll/custom_drop_fxrs.dll",
    "dll/unlock_wwise_states_nr.dll",
    "tools/ChanceSetter.dll",
    "SeamlessCoop/nrsc.dll",
]

# Carpetas base de Daybreak que deben existir y no estar vacías.
DEFAULT_BASE_DIRS = [
    "mod/asset",
    "mod/chr",
    "mod/cutscene",
    "mod/event",
    "mod/map",
    "mod/movie",
    "mod/param",
    "mod/script",
    "mod/sd",
    "mod/sfx",
    "mod/shader",
    "mod/action",
]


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
    if name.startswith("__MACOSX/") or name.split("/")[0] == "__MACOSX":
        return ""
    if name.lower() in ("leeme.txt", "readme.txt"):
        return ""
    parts = [p for p in name.split("/") if p and p != "."]
    if any(p == ".." for p in parts):
        raise ValueError(f"Ruta no permitida: {name}")
    return "/".join(parts)


def iter_zip_files(zip_path: Path):
    zf = zipfile.ZipFile(zip_path, "r")
    for info in zf.infolist():
        if info.is_dir():
            continue
        rel = normalize_rel(info.filename)
        if not rel:
            continue
        with zf.open(info, "r") as fh:
            size, digest = sha256_stream(fh)
        yield rel, size, digest, ("zip", info.filename)
    zf.close()


def iter_dir_files(src: Path):
    for root, dirs, files in os.walk(src):
        dirs[:] = sorted(d for d in dirs if d not in (".git", "__MACOSX"))
        for fn in sorted(files):
            p = Path(root) / fn
            rel = normalize_rel(p.relative_to(src).as_posix())
            if not rel:
                continue
            with p.open("rb") as fh:
                size, digest = sha256_stream(fh)
            yield rel, size, digest, ("file", str(p))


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


def upload_asset_batches(repo: str, tag: str, files, batch_size=25):
    files = [str(f) for f in files]
    for i in range(0, len(files), batch_size):
        batch = files[i : i + batch_size]
        for attempt in range(1, 4):
            try:
                run(["gh", "release", "upload", tag, *batch, "--repo", repo])
                break
            except SystemExit:
                if attempt == 3:
                    raise
                print(f"Reintentando subida (intento {attempt + 1})...", flush=True)
                time.sleep(3 * attempt)


def main():
    ap = argparse.ArgumentParser(description="Publica el parche de Daybreak en GitHub Releases")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--zip", help="ZIP con el parche (por ejemplo DAYBREAK-SKINES-FIXED.zip)")
    src.add_argument("--source", help="Carpeta con la estructura del parche (mod/...)")
    ap.add_argument("--repo", default=DEFAULT_REPO, help=f"Repositorio GitHub (default: {DEFAULT_REPO})")
    ap.add_argument("--repo-dir", default=str(Path(__file__).resolve().parent.parent), help="Carpeta local del repo del launcher")
    ap.add_argument("--version", required=True, help="Versión del paquete, por ejemplo 2027.01.01 o 2027.01.01-2")
    ap.add_argument("--name", default=DEFAULT_NAME, help="Nombre visible del paquete")
    ap.add_argument("--notes", default="", help="Notas de la versión")
    ap.add_argument("--dry-run", action="store_true", help="No sube nada ni pushea; solo escribe manifest.json local")
    ap.add_argument("--no-git", action="store_true", help="No hace commit/push de manifest.json")
    ap.add_argument("--release-tag", help="Tag del release (default: mod-<version>)")
    ap.add_argument("--base-required", nargs="*", default=DEFAULT_BASE_REQUIRED)
    ap.add_argument("--base-dirs", nargs="*", default=DEFAULT_BASE_DIRS)
    args = ap.parse_args()

    repo_dir = Path(args.repo_dir).resolve()
    manifest_path = repo_dir / "manifest.json"
    tag = args.release_tag or f"mod-{args.version}"

    prev_manifest = None
    prev_by_path = {}
    if manifest_path.is_file():
        prev_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for f in prev_manifest.get("files", []):
            prev_by_path[f["path"]] = f

    print(f"Leyendo paquete ({'ZIP ' + args.zip if args.zip else 'carpeta ' + args.source})...", flush=True)
    if args.zip:
        entries = list(iter_zip_files(Path(args.zip)))
    else:
        entries = list(iter_dir_files(Path(args.source)))

    if not entries:
        raise SystemExit("No se encontraron archivos para publicar")

    total_bytes = sum(e[1] for e in entries)
    print(f"{len(entries)} archivos, {total_bytes / (1024**3):.2f} GiB", flush=True)

    files = []
    changed = []
    for rel, size, digest, locator in entries:
        prev = prev_by_path.get(rel)
        url = None
        if prev and prev.get("sha256") == digest and prev.get("size") == size and prev.get("url"):
            url = prev["url"]
        else:
            changed.append((rel, size, digest, locator))
        files.append({"path": rel, "size": size, "sha256": digest, "url": url})

    print(
        f"Sin cambios: {len(files) - len(changed)} | Nuevos o modificados: {len(changed)} "
        f"({sum(c[1] for c in changed) / (1024**2):.1f} MiB)",
        flush=True,
    )

    def asset_url(digest: str) -> str:
        return f"https://github.com/{args.repo}/releases/download/{tag}/{digest}.bin"

    for f in files:
        if f["url"] is None:
            f["url"] = asset_url(f["sha256"])

    # Un mismo contenido (mismo SHA-256) se sube una sola vez como asset.
    unique_assets = {}
    for rel, size, digest, locator in changed:
        if digest not in unique_assets:
            unique_assets[digest] = (rel, size, locator)

    print(
        f"Assets únicos a subir: {len(unique_assets)} "
        f"({sum(v[1] for v in unique_assets.values()) / (1024**2):.1f} MiB)",
        flush=True,
    )

    if args.dry_run:
        print("DRY-RUN: no se suben assets ni se hace push.")
    elif unique_assets:
        if not release_exists(args.repo, tag):
            notes = args.notes or f"Parche del mod: versión {args.version}"
            run(
                [
                    "gh",
                    "release",
                    "create",
                    tag,
                    "--repo",
                    args.repo,
                    "--title",
                    f"Mod {args.version}",
                    "--notes",
                    notes,
                    "--latest=false",
                ]
            )
        already = existing_asset_names(args.repo, tag)
        pending = {d: v for d, v in unique_assets.items() if f"{d}.bin" not in already}
        if already:
            print(f"Ya existían en el release: {len(unique_assets) - len(pending)} assets (se omiten).", flush=True)
        if pending:
            workdir = Path(tempfile.mkdtemp(prefix="daybreak-publish-"))
            try:
                asset_paths = []
                zip_cache = {}
                try:
                    for idx, (digest, (rel, size, locator)) in enumerate(pending.items(), 1):
                        dst = workdir / f"{digest}.bin"
                        kind, where = locator
                        print(f"[{idx}/{len(pending)}] Preparando {rel} ({size / (1024**2):.1f} MiB)...", flush=True)
                        if kind == "file":
                            if _same_fs(where, workdir):
                                os.link(where, dst)
                            else:
                                shutil.copyfile(where, dst)
                        else:
                            if where not in zip_cache:
                                zip_cache[where] = zipfile.ZipFile(args.zip, "r")
                            with zip_cache[where].open(where, "r") as src_fh, dst.open("wb") as out_fh:
                                shutil.copyfileobj(src_fh, out_fh, length=1024 * 1024)
                        asset_paths.append(dst)
                finally:
                    for z in zip_cache.values():
                        z.close()

                upload_asset_batches(args.repo, tag, asset_paths)
            finally:
                shutil.rmtree(workdir, ignore_errors=True)

    manifest = {
        "schema": 1,
        "version": args.version,
        "name": args.name,
        "notes": args.notes or (prev_manifest or {}).get("notes"),
        "published_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "base_url": None,
        "base_required": args.base_required,
        "base_dirs": args.base_dirs,
        "files": files,
    }
    # Validación básica antes de escribir
    for f in manifest["files"]:
        if not f.get("url"):
            raise SystemExit(f"Falta URL para {f['path']}")
        if len(f["sha256"]) != 64:
            raise SystemExit(f"SHA inválido para {f['path']}")

    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"manifest.json escrito: {manifest_path} ({len(files)} archivos)", flush=True)

    if args.dry_run or args.no_git:
        print("No se hace commit/push.")
        return

    run(["git", "add", "manifest.json"], cwd=repo_dir)
    status = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=repo_dir)
    if status.returncode != 0:
        run(["git", "commit", "-m", f"mod: publicar version {args.version}"], cwd=repo_dir)
        run(["git", "push"], cwd=repo_dir)
    else:
        print("manifest.json sin cambios; nada para commitear.")


def _same_fs(a, b):
    try:
        return os.stat(a).st_dev == os.stat(b).st_dev
    except OSError:
        return False


if __name__ == "__main__":
    main()
