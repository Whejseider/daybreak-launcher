# Daybreak Launcher

Launcher de escritorio para **DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul** (ELDEN RING NIGHTREIGN), hecho con **Tauri v2 + Rust + React/TypeScript**.

## Qué hace

- Detecta automáticamente (o permite elegir a mano):
  - La carpeta del juego `ELDEN RING NIGHTREIGN`: bibliotecas de Steam (registro HKCU/HKLM, `libraryfolders.vdf` moderno y viejo, rutas típicas en todas las unidades), rutas conocidas y un escaneo acotado de respaldo por si está en otro disco o en una carpeta con nombre raro.
  - La carpeta de DAYBREAK: la busca por su perfil `.me3` (también junto a la carpeta del juego o adentro) y por nombres habituales, con escaneo de respaldo.
  - `me3.exe` (Mod Engine 3): rutas típicas, `PATH`, junto a DAYBREAK y escaneo acotado de respaldo; muestra la versión instalada.
- Verifica la instalación:
  - Juego: `nightreign.exe`, `regulation.bin`, `data0.bhd`.
  - DAYBREAK: perfil `.me3`, natives obligatorios, paquete `mod` y archivos/carpetas base.
  - Mod: descarga un `manifest.json` remoto y compara **tamaño + SHA-256** de cada archivo.
    - Al iniciar hace una **verificación rápida** con caché local (versión del manifiesto + tamaño + fecha de modificación): si nada cambió, no vuelve a leer los 3,5 GB.
    - Si algún archivo cambió, falta o el manifiesto tiene otra versión, hace la verificación completa automáticamente.
    - El botón **«Verificar mod (completo)»** fuerza siempre el recálculo de SHA-256 de todos los archivos.
    - Después de actualizar, los archivos descargados ya quedan verificados por SHA-256 y se guarda la caché nueva.
- Actualiza de forma incremental:
  - Descarga **solo** los archivos faltantes o distintos (4 descargas en paralelo, reintentos, archivo temporal, verificación SHA-256 y reemplazo atómico).
  - Muestra progreso en tiempo real.
- **Instalación completa (snapshot)**: además del parche incremental, el launcher puede revisar y reparar **toda** la carpeta de DAYBREAK (dlls, `tools/`, Seamless Coop y todo `mod/`) desde un snapshot versionado en GitHub Releases (`full-manifest.json` + partes ZIP).
  - Sirve para cuando falta un archivo base que el parche nunca incluyó (por ejemplo `dll/UnlockTheFps.dll`) o para igualar la instalación de un amigo a la copia de referencia.
  - Solo descarga las partes que contienen archivos faltantes/distintos; verifica cada archivo extraído por SHA-256; conserva tus `.ini` y tu perfil `.me3` si ya existen; respalda lo reemplazado en `.daybreak-backup/`.
  - «Reparar y jugar» encadena: reparación completa → parche de skins → lanzamiento.
  - Diagnóstico: muestra la versión del snapshot, los conteos y la lista exacta de faltantes/distintos.
- Inicia el juego con `me3 launch` (sin depender del `.bat` con rutas fijas), comprueba que `nightreign.exe` aparezca **y se mantenga abierto** antes de confirmar «Juego iniciado».
  - Si el juego se cierra a los pocos segundos, avisa del error e indica el último log de me3 y, si lo hay, el crash dump de Seamless Coop (`nrsc.dll`).
  - Guarda la salida de me3 en `me3-launch.log` (en la carpeta de logs del launcher) y avisa si el juego ya está en ejecución.
  - Estado del juego en vivo y botón **Cerrar juego** con confirmación; el launcher se minimiza automáticamente al jugar (se puede desactivar).
  - Comprueba si Steam está abierto, ofrece abrirlo o lo inicia automáticamente antes de lanzar.
- **Mods opcionales del perfil `.me3`**: interruptores para Seamless Coop, Unlock The FPS, FPS/FOV y Ultrawide Fix sin editar archivos (se genera un perfil temporal con las nativas desactivadas). Incluye **Modo seguro** para apagar Seamless Coop y los opcionales de un clic.
  - Al lanzar también se normaliza el perfil temporal: se quitan nativas duplicadas (queda la primera aparición) y se asegura `load_early = true` en Seamless Coop.
  - Botón **«Restaurar perfil»**: descarga el perfil oficial que funciona desde `profiles/daybreak-2.1.9-hotfix-1.me3` en el repo y guarda una copia `.me3.bak` del perfil anterior.
- **Actualizar y jugar**: si el mod tiene cambios pendientes, descarga solo lo necesario y lanza el juego en un solo paso.
- **Diagnóstico**: ventana con estado de juego/Steam/launcher, logs, crash dumps de Seamless Coop y botones para abrir/copiar archivos; los errores de lanzamiento incluyen acciones rápidas.
- Al actualizarse el launcher muestra un cartel con las novedades de la versión (también accesible desde Configuración → «Novedades»).
- Manejo de errores en español, registro en archivo (`launcher.log`) y carpeta de logs accesible desde la UI.
- En Linux (para pruebas) también funciona la detección y el lanzamiento usando `me3` de Linux.

## Dónde se alojan los parches

**Recomendado: GitHub Releases + `manifest.json` en el repo.**

- El código del launcher, el `manifest.json` y los instaladores viven en este repo público.
- Cada archivo del parche se sube como asset de un release de GitHub (`<sha256>.bin`), **solo si cambió** respecto al manifiesto anterior.
- El `manifest.json` apunta a la URL de cada asset; los archivos sin cambios conservan la URL del release anterior.
- Resultado: actualizar una skin o un texto descarga solo ese archivo (unos MB), no los 3,7 GB completos.
- Ventajas frente a Drive: descargas directas estables, sin páginas de confirmación por tamaño, sin cuotas raras, automatizable con `gh`, y `Range`/HEAD funcionan bien.
- Si en el futuro se quiere usar Cloudflare R2 u otro hosting estático, solo hay que cambiar las URLs del manifiesto (el campo `url` es absoluto por archivo).

> Nota: GitHub limita cada asset a 2 GB; acá cada archivo del parche pesa como máximo ~73 MB, así que no hay problema.

## Publicar el parche del mod

Requisitos: `gh` autenticado (`gh auth login`) y Python 3.

```bash
# 1) Probar sin subir nada (actualiza manifest.json local)
python tools/publish.py \
  --zip "/run/media/misterf/E404FD6204FD37DE/daybreak/DAYBREAK-SKINES-FIXED.zip" \
  --version 2027.01.01 --dry-run

# 2) Publicar de verdad: sube solo lo nuevo/cambiado y pushea manifest.json
python tools/publish.py \
  --zip "/run/media/misterf/E404FD6204FD37DE/daybreak/DAYBREAK-SKINES-FIXED.zip" \
  --version 2027.01.01 \
  --notes "Corrección de textos y skins"
```

El script:
1. Calcula SHA-256 de todo el contenido del ZIP/carpeta (ignora `LEEME.txt`).
2. Compara contra `manifest.json` del repo.
3. Crea el release `mod-<version>` si hace falta y sube como `<sha256>.bin` solo los archivos nuevos o modificados.
4. Actualiza `manifest.json` y hace `git commit` + `git push`.

`manifest.json` queda servido automáticamente en:
`https://raw.githubusercontent.com/Whejseider/daybreak-launcher/main/manifest.json`
(es la URL por defecto del launcher; también se puede cambiar desde Configuración).

## Publicar el snapshot completo

Para publicar **toda** la instalación de referencia (no solo el parche):

```bash
# Probar sin subir nada
python tools/publish_full.py --source "C:\daybreak" --version 2027.01.02-full1 --dry-run

# Publicar de verdad (partes ZIP de hasta 384 MiB en un release full-<version>, y full-manifest.json)
python tools/publish_full.py --source "C:\daybreak" --version 2027.01.02-full1
```

El script excluye logs, crash dumps y archivos `.bak`, marca `.ini` y el perfil `.me3` como `preserve_if_exists`, sube solo las partes nuevas (reanudable por nombre+tamaño) y commitea `full-manifest.json`, servido en:
`https://raw.githubusercontent.com/Whejseider/daybreak-launcher/main/full-manifest.json`

## Autoactualización del launcher

El launcher usa el **updater oficial de Tauri v2** (`tauri-plugin-updater`) con `latest.json` publicado en cada release `app-v*`.

- Al iniciar busca actualizaciones en `https://github.com/Whejseider/daybreak-launcher/releases/latest/download/latest.json`.
- Si hay una versión nueva:
  - Con **«Instalar automáticamente…»** activado (por defecto): descarga, instala y reinicia el launcher solo.
  - Con la opción desactivada: muestra un aviso con botón **«Actualizar y reiniciar»** y «Más tarde».
- En **Configuración** también está el botón **«Buscar actualización»**, el estado de versión y el interruptor de autoactualización.

### Configurar las claves de firma (una sola vez)

Los updates se firman con una clave privada; la pública ya debe estar en `src-tauri/tauri.conf.json`. Para generarlas y cargarlas como secretos de GitHub:

```bash
bash tools/setup-updater-keys.sh
```

El script:
1. Genera la clave en `~/.config/daybreak-launcher/daybreak-launcher.key` (y su contraseña en `key-password.txt`, permisos 600).
2. Carga `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` en GitHub Secrets.
3. Escribe la clave pública en `src-tauri/tauri.conf.json`.

> Guardá una copia de `~/.config/daybreak-launcher/` en un lugar seguro. Si se pierde la clave privada no se van a poder publicar actualizaciones que instalen las versiones ya distribuidas. Nunca subas la clave privada al repo.

### Publicar una nueva versión del launcher

1. Subir la versión en `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`.
2. Commit + push.
3. Crear y pushear el tag:

```bash
git tag app-v0.2.4 && git push origin app-v0.2.4
```

Las notas de `latest.json` se toman de la sección correspondiente en `CHANGELOG.md`. Además, el frontend muestra el cartel de novedades según `src/whatsNew.ts`.

El workflow compila el instalador NSIS firmado, genera `latest.json` y adjunta el `.exe`, el `.sig` y `latest.json` al release. Los releases del mod se crean con `--latest=false`, así que el endpoint `releases/latest/download/latest.json` siempre apunta al último release del launcher.

## Compilar el launcher

### Linux (desarrollo)

Requisitos: Rust estable reciente (Tauri 2.13 pide Rust ≥ 1.92), Node 20+, `webkit2gtk-4.1`, `gtk3`.

```bash
npm install
npm run tauri dev        # desarrollo con ventana
npm run tauri build      # binario/paquetes de Linux
```

En esta máquina el toolchain por defecto es 1.87; usar el 1.100.1 instalado:

```bash
RUSTUP_TOOLCHAIN=1.100.1 npm run tauri dev
```

### Windows (release para amigos)

Se compila automáticamente en GitHub Actions (`.github/workflows/build.yml`):

- Manual: pestaña **Actions → Build launcher → Run workflow**.
- Por tag: `git tag app-v0.1.0 && git push origin app-v0.1.0` genera el instalador NSIS y lo adjunta al release `app-v0.1.0`.

El instalador queda en `src-tauri/target/release/bundle/nsis/`.

## Estructura

```
src/                  UI React + TypeScript (Vite)
src-tauri/src/
  config.rs           Configuración persistente + validación de rutas
  detect.rs           Detección de juego, Daybreak y me3
  manifest.rs         Descarga y validación del manifiesto
  verify.rs           Verificación de archivos (tamaño + SHA-256)
  update.rs           Descarga incremental con progreso y reintentos
  launch.rs           Lanzamiento de me3 + chequeo de proceso
  logging.rs          Log a archivo
tools/publish.py      Publicador incremental a GitHub Releases
.github/workflows/    Build automático del instalador Windows
```

## Manifest (`manifest.json`)

```json
{
  "schema": 1,
  "version": "2027.01.01",
  "name": "DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul",
  "base_url": null,
  "base_required": ["Daybreak Launcher - 2.1.9 Hotfix-1.me3", "..."],
  "base_dirs": ["mod/asset", "mod/chr", "..."],
  "files": [
    {
      "path": "mod/msg/spaar/item_dlc01.msgbnd.dcx",
      "size": 393609,
      "sha256": "c31e...",
      "url": "https://github.com/Whejseider/daybreak-launcher/releases/download/mod-2027.01.01/c31e....bin"
    }
  ]
}
```

Seguridad: el launcher rechaza rutas absolutas, `..` o duplicadas en el manifiesto, y valida que cada archivo descargado coincida en tamaño y SHA-256 antes de reemplazarlo.
