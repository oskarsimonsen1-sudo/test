// Kvitteringsmappa – inngang for Cloudflare Workers.
// Sender /api/ai og /api/auth/... til serverfunksjonene. Alt annet (nettsiden) serveres fra mappen public.
import { onRequest as ai } from "./functions/api/ai.js";
import { onRequest as auth } from "./functions/api/auth/[action].js";
import { json } from "./lib/core.js";
export { Quota } from "./quota.js";

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/api/ai") return await ai({ request, env, ctx, params: {} });
      // Offentlig oppsett for Ta bilde-siden. Google-klient-ID-en er ikke hemmelig.
      if (pathname === "/api/config") return json({ googleClientId: env.GOOGLE_CLIENT_ID || "" });
      const m = pathname.match(/^\/api\/auth\/([a-z]+)$/);
      if (m) return await auth({ request, env, ctx, params: { action: m[1] } });
      if (pathname.startsWith("/api/")) return json({ error: "not_found" }, 404);
    } catch (e) {
      return json({ error: "server_error" }, 500);
    }
    return env.ASSETS.fetch(request);
  },
};
