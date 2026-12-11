// Punto de entrada del Worker "archivoss": /api/* va a la API, lo demás son los archivos de public/
import { onRequest } from "./api.js";

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith("/api/")) return onRequest({ request, env });
    return env.ASSETS.fetch(request);
  },
};
