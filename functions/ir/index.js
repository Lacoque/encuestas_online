/**
 * /ir  —  Puerta de entrada a la encuesta.
 *
 * Que hace, en orden:
 *   1. Responde un 302 a SurveyMonkey AL INSTANTE. Sin pantalla, sin JavaScript, sin espera.
 *   2. Despues de haber respondido, manda el evento a Meta desde el servidor.
 *
 * Por que asi:
 *   - No depende del telefono ni del navegador: ningun bloqueador puede cortar el evento,
 *     y funciona con JavaScript apagado.
 *   - Si Meta esta caido o el token vence, la persona entra a la encuesta IGUAL. El evento se
 *     pierde; la respuesta no. Nunca se cae la encuesta por culpa del pixel.
 *   - El evento sale con waitUntil(), o sea despues del redirect: no le agrega ni un milisegundo.
 *
 * Verificacion sin entrar a Meta:  /ir?c=...&debug=1  devuelve lo que contesto Meta.
 */

const PIXEL = '1578197793286246';          // Pixel Encuestas Agora (NUNCA el de Jiz)
const BASE  = 'https://es.surveymonkey.com/r/';
const API   = 'https://graph.facebook.com/v21.0';

// Si Meta no resuelve una macro llega literal ("{{adset.id}}"). Eso NO es un dato: se descarta,
// porque mandarlo limpio ("adset.id") haria parecer buena una atribucion que no lo es.
function limpia(v) {
  if (!v) return '';
  const s = String(v);
  if (s.includes('{') || s.includes('}')) return '';
  if (/^(adset|campaign|ad|placement|site_source_name)([._]|$)/i.test(s)) return '';
  return s.replace(/[^\w.:-]/g, '').slice(0, 64);
}

export async function onRequestGet(ctx) {
  const url = new URL(ctx.request.url);
  const q   = url.searchParams;

  const c = (q.get('c') || '').trim().toUpperCase();
  const v = { a: limpia(q.get('a')), o: limpia(q.get('o')),
              u: limpia(q.get('u')), p: limpia(q.get('p')) };
  const debug = q.get('debug') === '1';

  // ── sin collector valido no se manda a nadie a ningun lado ──
  if (!/^[A-Z0-9]{6,12}$/.test(c)) {
    return new Response('Falta el codigo de la encuesta.', {
      status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  // ── el destino: el collector de enlace de siempre, con las variables puestas ──
  const destino = new URL(BASE + c);
  for (const k of ['a', 'o', 'u', 'p']) if (v[k]) destino.searchParams.set(k, v[k]);

  // ── lo que identifica a la persona para Meta ──
  const fbclid  = q.get('fbclid') || '';
  const cookies = ctx.request.headers.get('cookie') || '';
  const leeCookie = (n) => (cookies.match(new RegExp('(?:^|; )' + n + '=([^;]*)')) || [])[1] || '';
  const ahora = Date.now();

  // _fbc sale del fbclid del clic; _fbp es el identificador de navegador, propio de este dominio.
  const fbc = fbclid ? `fb.1.${ahora}.${fbclid}` : leeCookie('_fbc');
  const fbp = leeCookie('_fbp') || `fb.1.${ahora}.${Math.floor(Math.random() * 1e10)}`;

  const idEvento = `${c}-${ahora}-${Math.random().toString(36).slice(2, 8)}`;

  const evento = {
    data: [{
      event_name: 'ViewContent',
      event_time: Math.floor(ahora / 1000),
      event_id: idEvento,
      event_source_url: url.toString(),
      action_source: 'website',
      user_data: {
        client_ip_address: ctx.request.headers.get('cf-connecting-ip') || '',
        client_user_agent: ctx.request.headers.get('user-agent') || '',
        ...(fbc ? { fbc } : {}),
        fbp,
      },
      custom_data: { campo: c, adset: v.a, ola: v.o, ubicacion: v.u, pieza: v.p,
                     con_fbclid: fbclid ? 1 : 0 },
    }],
  };

  // El token puede venir de dos lados: como variable de entorno (texto) o como binding del
  // Secrets Store, que no es un texto sino un objeto del que hay que pedirlo con .get().
  // Se prueban varios nombres: si uno queda vacio por el panel, otro sirve igual.
  const NOMBRES_TOKEN = ['META_CAPI_TOKEN', 'META_TOKEN', 'CAPI_TOKEN', 'TOKEN_META'];

  const leerUno = async (nombre) => {
    const t = ctx.env[nombre];
    if (!t) return '';
    if (typeof t === 'string') return t.trim();
    if (typeof t.get === 'function') { try { return String(await t.get()).trim(); } catch (e) { return ''; } }
    return '';
  };

  const leerToken = async () => {
    for (const n of NOMBRES_TOKEN) {
      const v = await leerUno(n);
      if (v) return v;
    }
    return '';
  };

  const mandar = async () => {
    const token = await leerToken();
    if (!token) return { error: 'falta META_CAPI_TOKEN en Cloudflare' };
    try {
      const r = await fetch(`${API}/${PIXEL}/events?access_token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(evento),
      });
      return await r.json();
    } catch (e) {
      return { error: String(e) };                // nunca rompe el redirect
    }
  };

  // ── modo verificacion: no redirige, cuenta que contesto Meta ──
  if (debug) {
    const res = await mandar();
    // Solo los NOMBRES de las variables que ve Cloudflare. Nunca los valores: un token no se
    // imprime jamas, ni en un diagnostico.
    const nombres = Object.keys(ctx.env || {}).sort();
    const tok = await leerToken();
    const candidatos = {};
    for (const n of NOMBRES_TOKEN) {
      const crudo = ctx.env[n];
      const v = await leerUno(n);
      candidatos[n] = {
        existe: n in (ctx.env || {}),
        tipo: crudo === undefined ? 'no existe' : (typeof crudo === 'string' ? 'texto' : 'objeto/binding'),
        largo: v.length,
        empieza_bien: v.startsWith('EAA'),
      };
    }
    return new Response(JSON.stringify({
      destino: destino.toString(),
      evento_id: idEvento,
      deploy: {
        rama: ctx.env.CF_PAGES_BRANCH || '(sin dato)',
        commit: String(ctx.env.CF_PAGES_COMMIT_SHA || '').slice(0, 7) || '(sin dato)',
      },
      variables_que_ve_cloudflare: nombres,
      token_usado: { vacio: !tok, largo: tok.length, empieza_bien: tok.startsWith('EAA') },
      candidatos,
      meta: res,
    }, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  }

  // ── el camino real: primero se responde, despues se manda el evento ──
  ctx.waitUntil(mandar());

  const cookie = `_fbp=${fbp}; Path=/; Max-Age=7776000; SameSite=Lax; Secure`;
  return new Response(null, {
    status: 302,
    headers: { Location: destino.toString(), 'Set-Cookie': cookie, 'Cache-Control': 'no-store' },
  });
}
