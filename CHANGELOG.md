# Changelog

## 0.5.0

- Botón principal con *magnetic glow* (gradiente radial que sigue al cursor), `active` táctil, transición animada de etiqueta y etapas integradas de lanzamiento: Verificando… → Abriendo Steam… → Iniciando… → Jugando… (eventos `launch-stage` desde Rust).
- Barra de progreso con shimmer y texto humano (archivos y porcentaje), para actualización, reparación, ModEngine3 y verificación profunda.
- Copiar logs / diagnóstico: ícono de check verde por ~2 s y mini toast («Diagnóstico copiado. Pegalo en Discord.»).
- Wallpapers: crossfade de 700 ms, rotación automática cada 5 minutos (pausada con la ventana oculta), Ken Burns sutil (scale 1.0 → 1.06 + drift), miniaturas de los 6 fondos con borde dorado en el activo y toggle «Rotar fondos automáticamente» en General.
- Glassmorphism en barra inferior, drawer y popover.
- Bandeja del sistema (Tauri tray): ocultar al lanzar (config `minimize_on_launch`) o al cerrar con la X (nueva config `close_to_tray`), restaurar con clic izquierdo, menú «Abrir DAYBREAK / Jugar / Salir»; animaciones CSS y rotación pausadas mientras está oculta.
- Discord Rich Presence (`discord-rich-presence`) con toggle y estado visible en Avanzado → General; Application ID de DAYBREAK incluido por defecto (`1588819899826831382`), sobreescribible con `DAYBREAK_DISCORD_CLIENT_ID`; falla en silencio si Discord no está abierto.
- Escala fluida con `html { font-size: clamp(14px, 0.5vw + 9.4px, 16px) }` y medidas principales en `rem`: en 920×580 se ve igual y en 1920×1080 crece ~14 % sin `zoom` ni `transform: scale`. Contenedor de vistas hasta 1280 px y Hero hasta 760 px en monitores anchos.
- Ventana por defecto 1180×760 con mínimo 820×540 (redimensionable y maximizable). Barra superior con las 4 pestañas (Jugar · General · Reparar · Soporte) agrupadas y centradas alrededor del logo con separadores; solo los controles de ventana quedan a la derecha.
- Fondo en capas: Ken Burns (scale 1.06→1.11, 27 s), parallax muy suave con el mouse (±9/±6 px, capa interna separada), 22 motas etéreas en Canvas (1–3 px, subida diagonal, oscilación y fade in/out, color `--accent` interpolado suave) y niebla baja (dos capas radiales difuminadas en contramovimiento). Toggles individuales Ken Burns / Parallax / Partículas / Niebla baja en General (persistidos en localStorage, con migración del interruptor único); capas atenuadas en General/Reparar/Soporte, pausadas con ventana oculta/en bandeja y desactivadas con `prefers-reduced-motion`.
- Acento dinámico según wallpaper: cada uno de los 6 fondos tiene una paleta curada (color principal, glow, soft/border y texto con contraste) aplicada en `:root`; el botón Jugar, su magnetic glow y la pestaña activa transicionan ~700 ms al cambiar de fondo. Los estados Actualizar/Reparar/error mantienen ámbar/rojo fijos.
- Navegación superior con el logo centrado y 4 pestañas (Jugar · General · Reparar · Soporte): el drawer lateral se reemplazó por vistas completas con grilla de 2 columnas (1 columna debajo de 860 px) y ancho máximo 1080 px, scroll propio por vista que vuelve arriba al cambiar de pestaña; barra inferior solo en Jugar; el botón «Ajustes» abre General y el logo vuelve a Jugar. Esc vuelve a Jugar desde cualquier pestaña.
- Correcciones: fondos sin superposición (solo dos capas con limpieza a los 760 ms), scroll del drawer reiniciado al cambiar de pestaña, modal de novedades con scroll interno y footer fijo, botón de maximizar/restaurar en la barra superior.

## 0.4.1

- Auto-instalación de ModEngine3 v0.14.0: si no se detecta `me3.exe`, el hero muestra «Falta ModEngine3» y el CTA principal «Instalar ModEngine3» (descarga fijada por URL + SHA-256, extracción segura y ruta guardada). Ante error de descarga o bloqueo, mensaje claro sobre Windows Defender / Smart App Control y exclusiones. En Avanzado → Reparar: «Reinstalar ModEngine3» con confirmación.
- Chequeo liviano de versión al pulsar «Jugar» (`ping_pack_version`): si el manifiesto cambió mientras el launcher estaba abierto, frena el inicio y pasa el CTA a «Actualizar»; si falla la red, juega igual.
- Respaldo automático de saves antes de lanzar (`<daybreak>/.daybreak-saves/<timestamp>/`, rotación de las últimas 5 copias, nunca bloquea el inicio) y botón «Restaurar último save» en Avanzado → Reparar (con respaldo del estado actual en `pre-restore-*`).
- Notificación nativa al terminar actualizaciones/reparaciones («DAYBREAK está listo para jugar») con `tauri-plugin-notification`.
- Popover de Ajustes rápidos ahora se despliega hacia abajo para no tapar el título del hero.

## 0.4.0

- Interfaz compacta frameless 920×580 sin scroll: header propio con arrastrar/minimizar/cerrar (sin maximizar), hero a la izquierda con botón principal único y arte de Nightreign difuminado a la derecha.
- Acción principal unificada: una sola revisión muestra «Jugar» (verde, abre Steam solo si hace falta), «Actualizar» o «Reparar y jugar» (ámbar). Al terminar la actualización vuelve a “Todo listo para jugar” sin abrir el juego. Con el juego abierto el botón queda deshabilitado en “Jugando…”.
- Popover «Ajustes rápidos» junto al botón principal con el único toggle seguro para usuarios: Unlock The FPS (solo si está instalado).
- Barra inferior minimalista: pill de estado + versión, “Qué cambió” en una línea, botón “Copiar logs” y engranaje a Avanzado.
- Drawer «Avanzado / Soporte» con todo lo técnico que antes ocupaba la pantalla: estado de instalación y rutas (con copiar/cambiar), reparación y verificación SHA-256, componentes técnicos (Seamless Coop, FPS/FOV, Ultrawide solo si están instalados), modo seguro, restaurar perfil, cerrar juego, diagnóstico/archivos y opciones del launcher. Los contadores y la consola en vivo salieron de la vista principal.
- Verificación unificada de DAYBREAK: nuevo comando `verify_pack` que une el snapshot completo con el manifiesto del parche (el parche pisa al snapshot) y revisa cada archivo una sola vez. La pestaña Reparar muestra un solo estado y dos acciones: “Verificar DAYBREAK” (rápida) y “Verificación profunda (SHA-256)”.
- Drawer reorganizado en pestañas General / Reparar / Soporte, con header con más padding y soporte unificado en “Copiar diagnóstico para Discord” + grilla 2×2 de carpetas.
- Fondos rotativos de Nightreign: 6 wallpapers WebP 1600×900 (~680 KB en total) que rotan por día, con botón “Cambiar fondo” en Avanzado → General; el arte SVG queda como fallback.
- La ventana vuelve a ser redimensionable (arranca en 920×580).
- “Qué cambió” en la barra inferior ahora abre un modal con las notas completas del parche.
- Renombre visible `me3` → `ModEngine3`.

## 0.3.1

- Nueva tarjeta «Instalación completa»: revisión y reparación de **toda** la instalación de DAYBREAK (dlls, `tools/`, Seamless Coop y todo `mod/`) desde un snapshot completo versionado en GitHub Releases (`full-manifest.json`, partes ZIP verificadas por SHA-256). Pensado para cuando un amigo borra un archivo base (por ejemplo `UnlockTheFps.dll`) que el parche incremental nunca incluía.
- La reparación descarga solo las partes necesarias, verifica cada archivo extraído por SHA-256, conserva `.ini` y perfil `.me3` existentes (se restauran solo si faltan) y guarda lo reemplazado en `.daybreak-backup/`.
- «Reparar y jugar»: el botón principal primero repara la instalación completa, después aplica el parche de skins pendiente y por último lanza el juego.
- Diagnóstico: nueva sección «Instalación completa» con versión del snapshot, conteos y lista exacta de faltantes/distintos; también va al texto copiable.
- Interfaz: fondo atmosférico estilo Nightreign en SVG (árbol gigante, luna, montañas y siluetas), paneles más opacos y con más contraste, botones más grandes y legibles, chips de resumen siempre visibles en el héroe (Juego · DAYBREAK + me3 · Mod · Completa).
- Nuevo publicador `tools/publish_full.py` para generar y subir el snapshot completo a GitHub Releases por partes.

## 0.2.4

- Detección automática mejorada: Steam desde registro HKCU/HKLM y todas las unidades; `libraryfolders.vdf` moderno y viejo; búsqueda de `nightreign.exe` en rutas conocidas y escaneo acotado de respaldo en otros discos y carpetas del usuario.
- DAYBREAK se detecta por perfil `.me3` (incluidos hermanos/subcarpetas de la carpeta del juego) con escaneo acotado de respaldo; `me3.exe` se busca en más rutas y con escaneo de respaldo.
- Botón «Buscar instalación» y mensajes de ayuda más claros cuando no se encuentra algo.
- Indicador de velocidad de descarga y tiempo restante en la actualización del mod.
- Atajos de teclado: Enter para jugar/cerrar juego y Escape para cerrar modales.
- Versión de me3 visible en la tarjeta de DAYBREAK y en Diagnóstico.
- Perfil oficial en `profiles/daybreak-2.1.9-hotfix-1.me3` y botón «Restaurar perfil» en Mods opcionales: descarga el perfil del repo y guarda una copia `.me3.bak` del actual.
- Al lanzar, el launcher normaliza el perfil en un archivo temporal: quita nativas duplicadas (se queda con la primera) y garantiza `load_early = true` en Seamless Coop sin tocar el `.me3` original.
- Diagnóstico ahora también busca el log de me3 de los lanzamientos con perfil temporal (`.daybreak-launcher`).

## 0.2.3

- Nueva interfaz: jerarquía más clara, estado general arriba, acción principal «Jugar» en la columna derecha, tarjetas de instalación limpias y consola de actividad integrada.
- Mods opcionales del perfil `.me3`: interruptores para Seamless Coop, Unlock The FPS, FPS/FOV y Ultrawide Fix sin editar archivos; se genera un perfil temporal al lanzar.
- Modo seguro: desactiva Seamless Coop y los mods opcionales de un clic; también como acción rápida en errores de lanzamiento.
- «Actualizar y jugar»: aplica las actualizaciones pendientes del mod y lanza el juego en un solo clic.
- Estado del juego en vivo + botón «Cerrar juego» con confirmación; el launcher se minimiza automáticamente al jugar (configurable).
- Comprobación de Steam en vivo, botón para abrir Steam y inicio automático si está cerrado al lanzar el juego.
- Ventana de Diagnóstico con estado, logs, crash dumps de Seamless Coop y acciones para abrir o copiar archivos; acciones rápidas en errores de lanzamiento.
- La tarjeta del mod muestra notas y fecha de publicación del manifiesto.

## 0.2.2

- El launcher comprueba que ELDEN RING NIGHTREIGN siga abierto durante unos segundos antes de confirmar «Juego iniciado». Si el juego se cierra apenas arranca, muestra un error con el detalle.
- Guarda la salida de me3 en `me3-launch.log` y detecta crash dumps de Seamless Coop / logs de me3 para diagnosticar errores de inicio.
- Avisa si el juego ya está en ejecución antes de lanzarlo.
- Al actualizarse el launcher muestra un cartel con las novedades (también accesible desde Configuración).

## 0.2.1

- Autoactualización del launcher con Tauri Updater.
- Verificación rápida del mod con caché y botón de verificación completa.
