# Changelog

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
