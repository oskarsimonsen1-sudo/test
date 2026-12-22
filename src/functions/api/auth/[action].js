// Kvitteringsmappa – innlogging med engangskode på e-post (ingen passord). Ruter: /api/auth/start, verify, me, logout
// Ruten /api/auth/password logger inn med testpassord (TEST_PASSWORD).
// Miljøvariabler: SESSION_SECRET, RESEND_API_KEY, MAIL_FROM (f.eks. "Kvitteringsmappa <kode@dittdomene.no>"). KV-binding: KV.
import {
  json, normEmail, emailKey, makeSession, readSession, sessionCookie,
  sameOrigin, codeHash, same, newCode, kvGet, kvPut, SESSION_DAYS, TESTER, pwHash, emailKey as hashKey,
} from "../../../lib/core.js";

const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const PW_MAX_FAILS = 10; // feil passord per IP-adresse per time
const TEST_DAYS = 7; // hvor lenge en tester er logget inn

const mailHtml = (code) => `<div style="font-family:Arial,sans-serif;max-width:420px">
<p>Koden din til Kvitteringsmappa er:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:16px 0">${code}</p>
<p>Den gjelder i ${CODE_MINUTES} minutter og kan bare brukes én gang.</p>
<p style="color:#666;font-size:13px">Har du ikke bedt om denne koden, kan du se bort fra e-posten.</p></div>`;

export async function onRequest({ request: req, env, params }) {
  const action = String(params.action || "");
  if (!env.SESSION_SECRET || !env.KV) return json({ error: "not_configured" }, 503);

  if (action === "me" && req.method === "GET") return json({ email: await readSession(env, req) });

  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!sameOrigin(req)) return json({ error: "forbidden" }, 403);

  if (action === "logout") return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });

  let body;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }

  // Testpassord: felles passord som gir tilgang til AI-lesing for testere.
  if (action === "password") {
    if (!env.TEST_PASSWORD) return json({ error: "not_configured" }, 503);
    const ip = req.headers.get("cf-connecting-ip") || "ukjent";
    const fk = "pwfail:" + (await hashKey(env, ip));
    const now = Date.now();
    const fails = ((await kvGet(env, fk))?.t || []).filter((t) => now - t < 3_600_000);
    if (fails.length >= PW_MAX_FAILS) return json({ error: "too_many_tries" }, 429);
    const pw = String(body?.password || "").slice(0, 200);
    if (!pw || !same(await pwHash(env, pw), await pwHash(env, env.TEST_PASSWORD))) {
      await kvPut(env, fk, { t: [...fails, now] }, 3600);
      return json({ error: "wrong_password", left: PW_MAX_FAILS - fails.length - 1 }, 400);
    }
    return json({ ok: true, email: TESTER }, 200, { "Set-Cookie": sessionCookie(await makeSession(env, TESTER), TEST_DAYS * 86400) });
  }

  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return json({ error: "not_configured" }, 503);
  const email = normEmail(body?.email);
  if (!email) return json({ error: "bad_email" }, 400);
  const key = "code:" + (await emailKey(env, email));
  const now = Date.now();

  if (action === "start") {
    const prev = await kvGet(env, key);
    const sent = (prev?.sent || []).filter((t) => now - t < 3_600_000);
    if (sent.length && now - sent[sent.length - 1] < 30_000) return json({ error: "wait" }, 429);
    if (sent.length >= 5) return json({ error: "too_many" }, 429);
    const code = newCode();
    await kvPut(env, key, { h: await codeHash(env, email, code), x: now + CODE_MINUTES * 60_000, tries: 0, sent: [...sent, now] }, 3600);
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [email],
        subject: `${code} er koden din til Kvitteringsmappa`,
        text: `Koden din til Kvitteringsmappa er ${code}\n\nDen gjelder i ${CODE_MINUTES} minutter og kan bare brukes én gang.\nHar du ikke bedt om denne koden, kan du se bort fra e-posten.`,
        html: mailHtml(code),
      }),
    }).catch(() => null);
    if (!r || !r.ok) return json({ error: "mail_failed" }, 502);
    return json({ ok: true });
  }

  if (action === "verify") {
    const code = String(body?.code || "").replace(/\D/g, "");
    if (code.length !== 6) return json({ error: "wrong_code" }, 400);
    const rec = await kvGet(env, key);
    if (!rec || !rec.h || rec.x < now) return json({ error: "expired" }, 400);
    if (rec.tries >= MAX_TRIES) return json({ error: "too_many_tries" }, 429);
    if (!same(rec.h, await codeHash(env, email, code))) {
      await kvPut(env, key, { ...rec, tries: rec.tries + 1 }, 3600);
      return json({ error: "wrong_code", left: MAX_TRIES - rec.tries - 1 }, 400);
    }
    await kvPut(env, key, { sent: rec.sent || [] }, 3600); // koden kan ikke brukes igjen
    return json({ ok: true, email }, 200, { "Set-Cookie": sessionCookie(await makeSession(env, email), SESSION_DAYS * 86400) });
  }

  return json({ error: "not_found" }, 404);
}
