export interface WhatsNewEntry {
  version: string;
  title: string;
  items: string[];
}

/**
 * Novedades que se muestran al usuario cuando el launcher se actualiza a una versión nueva.
 * Agregar una entrada acá al publicar cada versión (mantener también CHANGELOG.md).
 */
export const WHATS_NEW: WhatsNewEntry[] = [
  {
    version: "0.5.0",
    title: "Novedades de la v0.5.0",
    items: [
      "Botón principal con brillo que sigue al cursor y respuesta táctil, con transiciones suaves entre estados (Verificando… → Abriendo Steam… → Iniciando… → Jugando…).",
      "La barra de progreso tiene efecto shimmer y muestra el avance en formato claro (archivos y porcentaje).",
      "Fondos de Nightreign con Ken Burns, parallax suave que sigue al mouse, motas etéreas en diagonal y niebla baja; cada efecto se activa o desactiva por separado en General y todo respeta el movimiento reducido. El color del botón Jugar, su brillo, la pestaña activa y las motas se adaptan al wallpaper actual.",
      "Bandeja del sistema: al jugar o cerrar con la X el launcher se oculta en la bandeja (sin consumir recursos) y se restaura desde el ícono o el menú contextual (Abrir DAYBREAK / Jugar / Salir).",
      "Copiar logs muestra un tilde verde y un aviso breve; barra inferior y panel Avanzado con efecto vidrio esmerilado.",
      "Navegación superior centrada alrededor del logo con 4 pestañas (Jugar · General · Reparar · Soporte) y ventana que arranca más grande (1180×760) y se puede achicar hasta 820×540. Discord Rich Presence con interruptor y estado visible en General.",
    ],
  },
  {
    version: "0.4.1",
    title: "Novedades de la v0.4.1",
    items: [
      "Auto-instalación de ModEngine3: si no se detecta, el botón principal pasa a «Instalar ModEngine3» y lo descarga e instala solo (versión 0.14.0, verificada por SHA-256). En Avanzado → Reparar está «Reinstalar ModEngine3» por si el antivirus lo borra.",
      "Antes de jugar, el launcher hace un chequeo rápido de versión: si el pack se actualizó mientras el launcher estaba abierto, te avisa y te deja el botón en «Actualizar». Si no hay internet, te deja jugar igual.",
      "Respaldo automático de partidas: cada vez que iniciás el juego se copian tus saves (.sl2 / .co2) a .daybreak-saves/ (se conservan las últimas 5 copias). En Avanzado → Reparar tenés «Restaurar último save» con confirmación.",
      "Notificación nativa del sistema cuando termina una actualización o reparación: «DAYBREAK está listo para jugar».",
    ],
  },
  {
    version: "0.4.0",
    title: "Novedades de la v0.4.0",
    items: [
      "Interfaz nueva y compacta (920×580, sin scroll): una sola pantalla para jugar, con fondo atmosférico de Nightreign y el arte a la derecha.",
      "Un solo botón principal: si está al día dice «Jugar» (y abre Steam solo si hace falta); si hay algo para descargar dice «Actualizar» o «Reparar y jugar», y al terminar vuelve a estar listo sin abrir el juego.",
      "«Ajustes rápidos» junto al botón principal: solo el interruptor de Unlock The FPS, y solo si ese mod está instalado.",
      "Todo lo técnico quedó escondido en Avanzado (engranaje): rutas, reparación e instalación completa, componentes, modo seguro, restaurar perfil, cerrar el juego y copiar logs/diagnóstico para soporte.",
      "Si el juego está abierto, el botón principal queda deshabilitado en «Jugando…» para evitar abrir dos instancias; el cierre forzado está en Avanzado.",
      "Verificación unificada de DAYBREAK: un solo chequeo para todo el modpack (base + skins) y una verificación profunda SHA-256 que hashea cada archivo una sola vez.",
      "Fondos de Nightreign con Ken Burns, parallax suave que sigue al mouse y partículas de brasas/polvo; todo se puede apagar con «Efectos de fondo» en General y respeta el movimiento reducido. El color del botón Jugar, su brillo y la pestaña activa se adaptan al wallpaper actual.",
      "La ventana ahora se puede redimensionar y el panel Avanzado se organiza en pestañas General / Reparar / Soporte.",
    ],
  },
  {
    version: "0.3.1",
    title: "Novedades de la v0.3.1",
    items: [
      "Nueva tarjeta «Instalación completa»: el launcher ahora puede revisar y reparar toda la instalación de DAYBREAK (dlls, herramientas, Seamless Coop y todo `mod/`) desde un snapshot completo guardado en GitHub. Si un amigo borró un archivo base como `UnlockTheFps.dll`, ya no hace falta reinstalar todo a mano.",
      "La reparación descarga solo las partes que faltan o están distintas, verifica cada archivo por SHA-256, conserva tus `.ini` y tu perfil `.me3` si ya existen, y respalda lo reemplazado en `.daybreak-backup/`.",
      "«Reparar y jugar»: si falta algo de la instalación completa, el botón principal repara primero, después aplica el parche de skins y recién ahí lanza el juego.",
      "Diagnóstico más útil: ahora muestra el estado del snapshot completo y la lista exacta de archivos faltantes o distintos, para copiarla y pedir ayuda sin adivinar.",
      "Interfaz renovada: fondo atmosférico estilo Nightreign (árbol gigante, luna y siluetas), botones más grandes y legibles, paneles con más contraste y un resumen de estado siempre visible (Juego · DAYBREAK + me3 · Mod · Completa).",
    ],
  },
  {
    version: "0.2.4",
    title: "Novedades de la v0.2.4",
    items: [
      "Detección automática mucho más potente: ahora encuentra ELDEN RING NIGHTREIGN aunque esté en otro disco (D:, E:, F:…) o dentro de una carpeta con nombre raro, y también detecta Steam desde todas las unidades y registros.",
      "DAYBREAK se busca por su perfil .me3 (no solo por el nombre de la carpeta) y me3.exe se busca en más ubicaciones, con un escaneo acotado de respaldo.",
      "El botón «Buscar instalación» reemplaza a «Detectar rutas» y los mensajes explican mejor qué hacer si falta algo.",
      "La descarga del mod ahora muestra la velocidad y el tiempo restante aproximado.",
      "Atajos de teclado: Enter para jugar o cerrar el juego (cuando no estás escribiendo en un campo) y Escape para cerrar los carteles y ventanas.",
      "La versión de me3 instalada se muestra en la tarjeta de DAYBREAK y en Diagnóstico.",
      "Perfil oficial: si el .me3 se rompe o alguien lo tocó, el botón «Restaurar perfil» lo descarga del repositorio y guarda una copia .bak. Además, al lanzar se limpian nativas duplicadas del perfil y se asegura que Seamless Coop cargue temprano (load_early = true) sin modificar tu archivo original.",
    ],
  },
  {
    version: "0.2.3",
    title: "Novedades de la v0.2.3",
    items: [
      "Nueva interfaz más clara: estado general arriba, tarjetas de instalación ordenadas, acción principal «Jugar» siempre a la vista y una consola de actividad más limpia.",
      "Mods opcionales: interruptores para prender o apagar Seamless Coop, Unlock The FPS y otros complementos del perfil .me3 sin editar archivos.",
      "Modo seguro: apaga Seamless Coop y los mods opcionales de un clic para probar si el juego inicia. También aparece como atajo cuando falla un lanzamiento.",
      "«Actualizar y jugar»: si el mod tiene cambios pendientes, el botón principal descarga solo lo necesario y lanza el juego en un solo paso.",
      "Estado del juego en vivo: el launcher muestra si ELDEN RING NIGHTREIGN está abierto, permite cerrarlo con confirmación y se minimiza automáticamente al jugar (se puede desactivar en Configuración).",
      "Steam: el launcher comprueba si Steam está abierto, ofrece abrirlo con un clic y lo inicia automáticamente si hace falta al lanzar el juego.",
      "Diagnóstico: nueva ventana con estado del juego/Steam/launcher, accesos para abrir o copiar logs, crash dumps de Seamless Coop y un botón «Copiar diagnóstico». Los errores de lanzamiento ahora traen acciones rápidas.",
      "La tarjeta del mod muestra las novedades y la fecha de publicación del manifiesto.",
    ],
  },
  {
    version: "0.2.2",
    title: "Novedades de la v0.2.2",
    items: [
      "El launcher ahora comprueba que ELDEN RING NIGHTREIGN siga abierto durante unos segundos antes de confirmar «Juego iniciado». Si el juego se cierra apenas arranca, te avisa y te indica dónde revisar.",
      "Se guarda la salida de me3 en me3-launch.log y se detectan los crash dumps de Seamless Coop para diagnosticar mejor los errores de inicio.",
      "Si el juego ya está abierto, el launcher te lo avisa en lugar de intentar abrir otra instancia.",
      "Al actualizarse el launcher se muestra este cartel con las novedades. También podés volver a verlo desde Configuración («Novedades»).",
    ],
  },
];

export function whatsNewFor(version: string): WhatsNewEntry | null {
  const clean = version.trim().replace(/^v/i, "");
  return WHATS_NEW.find((entry) => entry.version === clean) ?? null;
}
