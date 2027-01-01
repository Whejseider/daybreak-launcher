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
