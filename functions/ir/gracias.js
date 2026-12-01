/**
 * /gracias  —  la pagina del completo, con el evento Lead por los dos caminos.
 *
 * Por que una Function y no solo el pixel del navegador: entre un 20 y un 30% de la gente
 * en telefono tiene bloqueador, o un navegador que corta los scripts de terceros. Con solo
 * el pixel del navegador, esos completos NO llegan a Meta y Meta optimiza con datos de menos.
 * Aca el evento sale desde el servidor de Cloudflare, que nadie puede bloquear, y ADEMAS
 * queda el pixel del navegador. Los dos llevan el MISMO event_id, asi que Meta los cuenta
 * como uno solo: si uno falla llega el otro, y nunca se cuenta doble.
 *
 * Lo que sirve la pagina sigue siendo el archivo gracias.html de siempre: esta Function lo
 * pide al servidor de archivos y solo le pega el id del evento. Si algo de eso falla, la
 * persona ve la pagina igual.
 *
 * Verificacion sin entrar a Meta:  /gracias?c=...&debug=1
 */

const PIXEL = '1578197793286246';   // Pixel Encuestas Agora (NUNCA el de Jiz)
const API   = 'https://graph.facebook.com/v21.0';

// Se prueban varios nombres: si uno queda vacio por el panel de Cloudflare, otro sirve igual.
const NOMBRES_TOKEN = ['META_CAPI_TOKEN', 'META_TOKEN', 'CAPI_TOKEN', 'TOKEN_META'];

function limpia(v) {
  if (!v) return '';
  const s = String(v);
  if (s.includes('{') || s.includes('}')) return '';
  if (/^(adset|campaign|ad|placement|site_source_name)([._]|$)/i.test(s)) return '';
  return s.replace(/[^\w.:-]/g, '').slice(0, 64);
}

const PAGINA_MINIMA = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>¡Gracias!</title>
<style>body{font-family:system-ui,sans-serif;background:#e8f5ee;color:#1a1a1a;display:flex;
min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;text-align:center}
h1{color:#2d7a4f}</style></head><body><div><h1>¡Muchas gracias!</h1>
<p>Tu respuesta fue registrada.</p></div></body></html>`;

export async function onRequestGet(ctx) {
  const url = new URL(ctx.request.url);
  const q   = url.searchParams;
  const debug = q.get('debug') === '1';

  const c = (q.get('c') || '').trim().toUpperCase();
  const v = { a: limpia(q.get('a')), o: limpia(q.get('o')),
              u: limpia(q.get('u')), p: limpia(q.get('p')) };

  const ahora    = Date.now();
  const idEvento = `g-${ahora}-${Math.random().toString(36).slice(2, 8)}`;

  const cookies   = ctx.request.headers.get('cookie') || '';
  const leeCookie = (n) => (cookies.match(new RegExp('(?:^|; )' + n + '=([^;]*)')) || [])[1] || '';

  const datos = { campo: c, adset: v.a, ola: v.o, ubicacion: v.u, pieza: v.p };
  if (!c) datos.sin_atribucion = 1;

  const evento = {
    data: [{
      event_name: 'Lead',
      event_time: Math.floor(ahora / 1000),
      event_id: idEvento,
      event_source_url: url.toString(),
      action_source: 'website',
      user_data: {
        client_ip_address: ctx.request.headers.get('cf-connecting-ip') || '',
        client_user_agent: ctx.request.headers.get('user-agent') || '',
        ...(leeCookie('_fbc') ? { fbc: leeCookie('_fbc') } : {}),
        ...(leeCookie('_fbp') ? { fbp: leeCookie('_fbp') } : {}),
      },
      custom_data: datos,
    }],
  };

  const leerUno = async (nombre) => {
    const t = ctx.env[nombre];
    if (!t) return '';
    if (typeof t === 'string') return t.trim();
    if (typeof t.get === 'function') { try { return String(await t.get()).trim(); } catch (e) { return ''; } }
    return '';
  };

  const leerToken = async () => {
    for (const n of NOMBRES_TOKEN) {
      const val = await leerUno(n);
      if (val) return val;
    }
    return '';
  };

  const mandar = async () => {
    const token = await leerToken();
    if (!token) return { error: 'falta el token de la API de conversiones en Cloudflare' };
    try {
      const r = await fetch(`${API}/${PIXEL}/events?access_token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(evento),
      });
      return await r.json();
    } catch (e) {
      return { error: String(e) };          // nunca rompe la pagina
    }
  };

  // ── modo verificacion: no sirve la pagina, cuenta que contesto Meta ──
  if (debug) {
    const res = await mandar();
    const tok = await leerToken();
    return new Response(JSON.stringify({
      evento: 'Lead',
      evento_id: idEvento,
      lo_que_se_le_manda_a_meta: datos,
      deploy: {
        rama: ctx.env.CF_PAGES_BRANCH || '(sin dato)',
        commit: String(ctx.env.CF_PAGES_COMMIT_SHA || '').slice(0, 7) || '(sin dato)',
      },
      token: { vacio: !tok, largo: tok.length },
      meta: res,
    }, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  }

  // ── el camino real: el evento sale solo, la pagina se sirve siempre ──
  ctx.waitUntil(mandar());

  const cabeceras = { 'content-type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };

  try {
    const res  = await ctx.env.ASSETS.fetch(ctx.request);
    const tipo = res.headers.get('content-type') || '';
    // Si el archivo no esta o no es HTML, se devuelve tal cual: no se inventa nada.
    if (!res.ok || !tipo.includes('text/html')) return res;
    const html = await res.text();
    return new Response(html.replace('__EVENT_ID__', idEvento), { headers: cabeceras });
  } catch (e) {
    // Ultimo recurso: la persona ve un agradecimiento, nunca un error.
    return new Response(PAGINA_MINIMA, { headers: cabeceras });
  }
}
