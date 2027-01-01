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
