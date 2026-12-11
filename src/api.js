// API de ArchivoSS (Cloudflare Worker "archivoss").
// Bindings (definidos en wrangler.jsonc): DB (D1 "archivoss") y ARCHIVOS (R2 "archivoss").
// Secreto requerido: SESSION_SECRET.
// Roles: invitado (pendiente, sin acceso) < capturador (captura y consulta) < admin (+ usuarios) < maestro (todo).

const TIPOS_OK = new Set(["pdf", "jpg", "jpeg", "png", "webp", "tif", "tiff", "doc", "docx"]);
const MIME = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  tif: "image/tiff", tiff: "image/tiff", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
const MAX_UPLOAD = 25 * 1024 * 1024;
const CARRERAS = ["Lic. en Informática", "Ing. en Sistemas de Información", "Lic. en Ingeniería en Software",
  "Lic. en Ciencia de Datos", "Lic. en Derecho", "Lic. en Contaduría Pública", "Lic. en Psicología", "Lic. en Enfermería"];

const MAESTRO_EMAIL = "bd.rios23@info.uas.edu.mx";
const RANGO = { invitado: 0, capturador: 1, admin: 2, maestro: 3 };
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const json = (data, code = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status: code, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
const seguro = (t) => String(t).replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_").replace(/^[\s.]+|[\s.]+$/g, "") || "sin_nombre";
const ahora = () => new Date().toLocaleString("sv-SE", { timeZone: "America/Mazatlan" }).slice(0, 16);

// ---------- esquema (se crea solo la primera vez) ----------
let esquemaListo = false;
async function asegurarEsquema(db) {
  if (esquemaListo) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS carreras(id INTEGER PRIMARY KEY, nombre TEXT UNIQUE NOT NULL)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS alumnos(id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, cuenta TEXT UNIQUE,
      carrera_id INTEGER NOT NULL REFERENCES carreras(id), generacion TEXT NOT NULL, dependencia TEXT,
      estatus TEXT NOT NULL DEFAULT 'En proceso', creado TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS documentos(id INTEGER PRIMARY KEY,
      alumno_id INTEGER NOT NULL REFERENCES alumnos(id) ON DELETE CASCADE, tipo TEXT NOT NULL, ruta TEXT NOT NULL,
      original TEXT, bytes INTEGER, fecha TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS usuarios(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, nombre TEXT NOT NULL,
      hash TEXT NOT NULL, salt TEXT NOT NULL, rol TEXT NOT NULL DEFAULT 'invitado', activo INTEGER NOT NULL DEFAULT 1,
      creado TEXT, ultimo_acceso TEXT, totp_secret TEXT, totp_activo INTEGER NOT NULL DEFAULT 0)`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_alumnos_filtro ON alumnos(carrera_id, generacion)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_docs_alumno ON documentos(alumno_id)"),
  ]);
  if (!(await db.prepare("SELECT 1 FROM carreras LIMIT 1").first()))
    await db.batch(CARRERAS.map((c) => db.prepare("INSERT OR IGNORE INTO carreras(nombre) VALUES(?)").bind(c)));
  esquemaListo = true;
}

// ---------- sesión firmada (HMAC, sin estado) ----------
const enc = new TextEncoder();
async function hmac(secret, valor) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(valor)))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function igual(a, b) { // comparación en tiempo constante vía hash
  const [x, y] = await Promise.all([a, b].map((v) => crypto.subtle.digest("SHA-256", enc.encode(String(v)))));
  const ua = new Uint8Array(x), ub = new Uint8Array(y);
  let d = 0; for (let i = 0; i < ua.length; i++) d |= ua[i] ^ ub[i];
  return d === 0;
}
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0)) : crypto.getRandomValues(new Uint8Array(16));
  const k = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, k, 256);
  return { hash: b64(bits), salt: b64(salt) };
}
async function cookieSesion(env, uid) {
  const v = `${uid}:${Date.now() + 12 * 3600e3}`;
  return `ss_sesion=${v}.${await hmac(env.SESSION_SECRET, v)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200`;
}
// Devuelve el usuario de la sesión (leído de D1 en cada petición para que un cambio de rol aplique al instante)
async function usuarioSesion(request, env) {
  const m = /(?:^|;\s*)ss_sesion=([^;]+)/.exec(request.headers.get("Cookie") || "");
  if (!m) return null;
  const [v, firma] = m[1].split(".");
  const [uid, exp] = (v || "").split(":");
  if (!(Number(exp) > Date.now()) || !(await igual(firma, await hmac(env.SESSION_SECRET, v)))) return null;
  const u = await env.DB.prepare("SELECT id,email,nombre,rol,activo,totp_activo FROM usuarios WHERE id=?").bind(Number(uid)).first();
  return u && u.activo ? u : null;
}
// ---------- TOTP (RFC 6238) para verificación en 2 pasos ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes) {
  let bits = "", out = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function deBase32(str) {
  let bits = "";
  for (const c of str.replace(/=+$/, "").toUpperCase()) { const v = B32.indexOf(c); if (v < 0) continue; bits += v.toString(2).padStart(5, "0"); }
  return Uint8Array.from(bits.match(/.{8}/g) || [], (b) => parseInt(b, 2));
}
async function totp(secreto, paso) {
  const k = await crypto.subtle.importKey("raw", deBase32(secreto), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new ArrayBuffer(8);
  new DataView(msg).setUint32(4, paso);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg)), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
async function codigoValido(secreto, codigo) {
  const c = String(codigo || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c) || !secreto) return false;
  const paso = Math.floor(Date.now() / 30000);
  for (const d of [-1, 0, 1]) if (await igual(await totp(secreto, paso + d), c)) return true; // tolera ±30 s de desfase
  return false;
}

const exigir = (u, rol) => { if (RANGO[u.rol] < RANGO[rol]) throw new HttpError(403, "No tienes permiso para esta acción"); };

function validarAlumno(b) {
  const d = { nombre: String(b.nombre || "").trim(), cuenta: String(b.cuenta || "").trim() || null,
    carrera_id: Number(b.carrera_id), generacion: String(b.generacion || "").replace(/\s/g, ""),
    dependencia: String(b.dependencia || "").trim(),
    estatus: ["En proceso", "Liberado", "Baja"].includes(b.estatus) ? b.estatus : "En proceso" };
  if (!d.nombre || !d.carrera_id || !d.generacion) throw new HttpError(400, "Nombre, carrera y generación son obligatorios");
  if (!/^\d{4}-\d{4}$/.test(d.generacion)) throw new HttpError(400, "Generación debe tener formato 2021-2025");
  return d;
}
const leerJSON = async (req) => { try { return await req.json(); } catch { throw new HttpError(400, "JSON inválido"); } };
const alumnoPorId = (db, id) =>
  db.prepare("SELECT a.*, c.nombre carrera FROM alumnos a JOIN carreras c ON c.id=a.carrera_id WHERE a.id=?").bind(id).first();
const carpeta = (a) => `${seguro(a.carrera)}/${seguro(a.generacion)}/${seguro(a.cuenta ? `${a.nombre} (${a.cuenta})` : a.nombre)}`;

async function borrarPrefijo(bucket, prefijo) {
  let cursor;
  do {
    const l = await bucket.list({ prefix: prefijo + "/", cursor });
    if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
}

async function manejar(request, env) {
  const url = new URL(request.url), p = url.pathname, m = request.method, db = env.DB;
  if (!db || !env.ARCHIVOS) throw new HttpError(500, "Faltan los bindings DB (D1) y ARCHIVOS (R2) en wrangler.jsonc");
  if (!env.SESSION_SECRET) throw new HttpError(500, "Falta el secreto SESSION_SECRET en el Worker (Settings > Variables and Secrets)");
  await asegurarEsquema(db);

  if (p === "/api/registro" && m === "POST") {
    const b = await leerJSON(request);
    const email = String(b.email || "").trim().toLowerCase(), nombre = String(b.nombre || "").trim(), pass = String(b.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Correo inválido");
    if (nombre.length < 3) throw new HttpError(400, "Escribe tu nombre completo");
    if (pass.length < 8) throw new HttpError(400, "La contraseña debe tener al menos 8 caracteres");
    const { hash, salt } = await hashPassword(pass);
    const rol = email === MAESTRO_EMAIL ? "maestro" : "invitado";
    try {
      const r = await db.prepare("INSERT INTO usuarios(email,nombre,hash,salt,rol,creado,ultimo_acceso) VALUES(?,?,?,?,?,?,?)")
        .bind(email, nombre, hash, salt, rol, ahora(), ahora()).run();
      return json({ ok: true, rol }, 201, { "Set-Cookie": await cookieSesion(env, r.meta.last_row_id) });
    } catch { throw new HttpError(409, "Ya existe una cuenta con ese correo"); }
  }
  if (p === "/api/login" && m === "POST") {
    const b = await leerJSON(request);
    const u = await db.prepare("SELECT * FROM usuarios WHERE email=?").bind(String(b.email || "").trim().toLowerCase()).first();
    const h = await hashPassword(String(b.password || ""), u?.salt || b64(new Uint8Array(16)));
    if (!u || !(await igual(h.hash, u.hash))) { await new Promise((r) => setTimeout(r, 500)); throw new HttpError(401, "Correo o contraseña incorrectos"); }
    if (!u.activo) throw new HttpError(403, "Tu cuenta está desactivada. Contacta a un administrador");
    if (u.totp_activo) { // paso 2: token temporal de 5 min, sin sesión todavía
      const v = `2fa:${u.id}:${Date.now() + 5 * 60e3}`;
      return json({ requiere2fa: true, token: `${v}.${await hmac(env.SESSION_SECRET, v)}` });
    }
    await db.prepare("UPDATE usuarios SET ultimo_acceso=? WHERE id=?").bind(ahora(), u.id).run();
    return json({ ok: true }, 200, { "Set-Cookie": await cookieSesion(env, u.id) });
  }
  if (p === "/api/login/2fa" && m === "POST") {
    const b = await leerJSON(request), [v, firma] = String(b.token || "").split(".");
    const [pre, uid, exp] = (v || "").split(":");
    if (pre !== "2fa" || !(Number(exp) > Date.now()) || !(await igual(firma, await hmac(env.SESSION_SECRET, v))))
      throw new HttpError(401, "El tiempo para verificar expiró, inicia sesión de nuevo");
    const u = await db.prepare("SELECT * FROM usuarios WHERE id=?").bind(Number(uid)).first();
    if (!u || !u.activo) throw new HttpError(401, "Cuenta no disponible");
    if (!(await codigoValido(u.totp_secret, b.codigo))) { await new Promise((r) => setTimeout(r, 700)); throw new HttpError(401, "Código incorrecto"); }
    await db.prepare("UPDATE usuarios SET ultimo_acceso=? WHERE id=?").bind(ahora(), u.id).run();
    return json({ ok: true }, 200, { "Set-Cookie": await cookieSesion(env, u.id) });
  }
  if (p === "/api/logout") return json({ ok: true }, 200, { "Set-Cookie": "ss_sesion=; Path=/; Max-Age=0; Secure; HttpOnly" });
  const yo = await usuarioSesion(request, env);
  if (!yo) throw new HttpError(401, "Sesión expirada, vuelve a iniciar sesión");
  if (p === "/api/sesion") return json({ id: yo.id, email: yo.email, nombre: yo.nombre, rol: yo.rol, totp: !!yo.totp_activo });
  if (p === "/api/2fa/iniciar" && m === "POST") {
    if (yo.totp_activo) throw new HttpError(409, "La verificación en 2 pasos ya está activa");
    const secreto = base32(crypto.getRandomValues(new Uint8Array(20)));
    await db.prepare("UPDATE usuarios SET totp_secret=? WHERE id=?").bind(secreto, yo.id).run();
    const uri = `otpauth://totp/${encodeURIComponent("ArchivoSS UAS:" + yo.email)}?secret=${secreto}&issuer=${encodeURIComponent("ArchivoSS UAS")}&digits=6&period=30`;
    return json({ secreto, uri });
  }
  if (p === "/api/2fa/confirmar" && m === "POST") {
    const u = await db.prepare("SELECT totp_secret FROM usuarios WHERE id=?").bind(yo.id).first();
    if (!(await codigoValido(u.totp_secret, (await leerJSON(request)).codigo))) throw new HttpError(400, "Código incorrecto, revisa la hora de tu teléfono");
    await db.prepare("UPDATE usuarios SET totp_activo=1 WHERE id=?").bind(yo.id).run();
    return json({ ok: true });
  }
  if (p === "/api/2fa/desactivar" && m === "POST") {
    const u = await db.prepare("SELECT totp_secret FROM usuarios WHERE id=?").bind(yo.id).first();
    if (!(await codigoValido(u.totp_secret, (await leerJSON(request)).codigo))) throw new HttpError(400, "Código incorrecto");
    await db.prepare("UPDATE usuarios SET totp_activo=0, totp_secret=NULL WHERE id=?").bind(yo.id).run();
    return json({ ok: true });
  }
  if (p === "/api/mi-password" && m === "PUT") {
    const b = await leerJSON(request), u = await db.prepare("SELECT * FROM usuarios WHERE id=?").bind(yo.id).first();
    if (!(await igual((await hashPassword(String(b.actual || ""), u.salt)).hash, u.hash))) throw new HttpError(400, "La contraseña actual no es correcta");
    if (String(b.nueva || "").length < 8) throw new HttpError(400, "La nueva contraseña debe tener al menos 8 caracteres");
    const { hash, salt } = await hashPassword(String(b.nueva));
    await db.prepare("UPDATE usuarios SET hash=?, salt=? WHERE id=?").bind(hash, salt, yo.id).run();
    return json({ ok: true });
  }

  // ---------- panel de usuarios (admin y maestro) ----------
  if (p === "/api/usuarios" && m === "GET") {
    exigir(yo, "admin");
    return json((await db.prepare("SELECT id,email,nombre,rol,activo,creado,ultimo_acceso,totp_activo FROM usuarios ORDER BY CASE rol WHEN 'maestro' THEN 0 WHEN 'admin' THEN 1 WHEN 'capturador' THEN 2 ELSE 3 END, nombre").all()).results);
  }
  let ru;
  if ((ru = /^\/api\/usuarios\/(\d+)$/.exec(p))) {
    exigir(yo, "admin");
    const u = await db.prepare("SELECT id,email,rol,activo FROM usuarios WHERE id=?").bind(Number(ru[1])).first();
    if (!u) throw new HttpError(404, "Usuario no encontrado");
    if (u.rol === "maestro" || u.email === MAESTRO_EMAIL) throw new HttpError(403, "La cuenta de administrador maestro no se puede modificar");
    if (u.id === yo.id) throw new HttpError(403, "No puedes cambiar tu propia cuenta desde el panel");
    // un admin solo gestiona invitados y capturadores; el maestro gestiona también administradores
    if (yo.rol !== "maestro" && RANGO[u.rol] >= RANGO.admin) throw new HttpError(403, "Solo el administrador maestro puede modificar administradores");
    if (m === "PUT") {
      const b = await leerJSON(request);
      const rol = b.rol ?? u.rol, activo = b.activo === undefined ? u.activo : (b.activo ? 1 : 0);
      if (!["invitado", "capturador", "admin"].includes(rol)) throw new HttpError(400, "Rol inválido");
      if (rol === "admin" && yo.rol !== "maestro") throw new HttpError(403, "Solo el administrador maestro puede nombrar administradores");
      await db.prepare("UPDATE usuarios SET rol=?, activo=? WHERE id=?").bind(rol, activo, u.id).run();
      if (b.reset2fa) await db.prepare("UPDATE usuarios SET totp_activo=0, totp_secret=NULL WHERE id=?").bind(u.id).run(); // teléfono perdido
      return json({ ok: true });
    }
    if (m === "DELETE") {
      await db.prepare("DELETE FROM usuarios WHERE id=?").bind(u.id).run();
      return json({ ok: true });
    }
  }

  exigir(yo, "capturador"); // todo lo demás (expedientes) requiere al menos Capturador y Observador
  if (p === "/api/stats") {
    const n = async (s) => (await db.prepare(s).first()).n;
    const [alumnos, documentos, liberados, carreras] = await Promise.all([
      n("SELECT COUNT(*) n FROM alumnos"), n("SELECT COUNT(*) n FROM documentos"),
      n("SELECT COUNT(*) n FROM alumnos WHERE estatus='Liberado'"), n("SELECT COUNT(*) n FROM carreras")]);
    return json({ alumnos, documentos, liberados, carreras });
  }
  if (p === "/api/carreras" && m === "GET")
    return json((await db.prepare("SELECT c.id, c.nombre, (SELECT COUNT(*) FROM alumnos a WHERE a.carrera_id=c.id) total FROM carreras c ORDER BY nombre").all()).results);
  if (p === "/api/carreras" && m === "POST") {
    const n = String((await leerJSON(request)).nombre || "").trim();
    if (!n) throw new HttpError(400, "Escribe el nombre de la carrera");
    try { return json({ id: (await db.prepare("INSERT INTO carreras(nombre) VALUES(?)").bind(n).run()).meta.last_row_id }, 201); }
    catch { throw new HttpError(409, "Esa carrera ya existe"); }
  }
  if (p === "/api/generaciones")
    return json((await db.prepare("SELECT DISTINCT generacion FROM alumnos ORDER BY generacion DESC").all()).results.map((r) => r.generacion));

  if (p === "/api/alumnos" && m === "GET") {
    let sql = `SELECT a.id, a.nombre, a.cuenta, a.generacion, a.estatus, a.dependencia, a.carrera_id, c.nombre carrera,
      (SELECT COUNT(*) FROM documentos d WHERE d.alumno_id=a.id) docs FROM alumnos a JOIN carreras c ON c.id=a.carrera_id WHERE 1=1`;
    const args = [], s = url.searchParams;
    if (s.get("carrera")) { sql += " AND a.carrera_id=?"; args.push(Number(s.get("carrera"))); }
    if (s.get("generacion")) { sql += " AND a.generacion=?"; args.push(s.get("generacion")); }
    if (s.get("estatus")) { sql += " AND a.estatus=?"; args.push(s.get("estatus")); }
    if (s.get("q")) { sql += " AND (a.nombre LIKE ? OR a.cuenta LIKE ?)"; args.push(`%${s.get("q")}%`, `%${s.get("q")}%`); }
    return json((await db.prepare(sql + " ORDER BY c.nombre, a.generacion DESC, a.nombre LIMIT 500").bind(...args).all()).results);
  }
  if (p === "/api/alumnos" && m === "POST") {
    const d = validarAlumno(await leerJSON(request));
    try {
      const r = await db.prepare("INSERT INTO alumnos(nombre,cuenta,carrera_id,generacion,dependencia,estatus,creado) VALUES(?,?,?,?,?,?,?)")
        .bind(d.nombre, d.cuenta, d.carrera_id, d.generacion, d.dependencia, d.estatus, ahora()).run();
      return json(await alumnoPorId(db, r.meta.last_row_id), 201);
    } catch (e) { throw new HttpError(409, /UNIQUE/.test(e.message) ? "Ya existe un alumno con ese número de cuenta" : "Carrera inválida"); }
  }

  let r;
  if ((r = /^\/api\/alumnos\/(\d+)$/.exec(p))) {
    const a = await alumnoPorId(db, Number(r[1]));
    if (!a) throw new HttpError(404, "Alumno no encontrado");
    if (m === "GET") {
      const docs = (await db.prepare("SELECT id,tipo,original,bytes,fecha,ruta FROM documentos WHERE alumno_id=? ORDER BY id DESC").bind(a.id).all()).results;
      return json({ ...a, documentos: docs });
    }
    if (m === "PUT") {
      const d = validarAlumno(await leerJSON(request)), vieja = carpeta(a);
      try {
        await db.prepare("UPDATE alumnos SET nombre=?,cuenta=?,carrera_id=?,generacion=?,dependencia=?,estatus=? WHERE id=?")
          .bind(d.nombre, d.cuenta, d.carrera_id, d.generacion, d.dependencia, d.estatus, a.id).run();
      } catch { throw new HttpError(409, "Ya existe un alumno con ese número de cuenta"); }
      const nuevo = await alumnoPorId(db, a.id), nueva = carpeta(nuevo);
      if (nueva !== vieja) { // R2 no renombra: copiar a la nueva carpeta y borrar la vieja
        const docs = (await db.prepare("SELECT id, ruta FROM documentos WHERE alumno_id=?").bind(a.id).all()).results;
        for (const doc of docs) {
          const obj = await env.ARCHIVOS.get(doc.ruta);
          if (!obj) continue;
          const destino = `${nueva}/${doc.ruta.split("/").pop()}`;
          await env.ARCHIVOS.put(destino, obj.body, { httpMetadata: obj.httpMetadata });
          await db.prepare("UPDATE documentos SET ruta=? WHERE id=?").bind(destino, doc.id).run();
          await env.ARCHIVOS.delete(doc.ruta);
        }
      }
      return json(nuevo);
    }
    if (m === "DELETE") {
      await borrarPrefijo(env.ARCHIVOS, carpeta(a));
      await db.batch([db.prepare("DELETE FROM documentos WHERE alumno_id=?").bind(a.id), db.prepare("DELETE FROM alumnos WHERE id=?").bind(a.id)]);
      return json({ ok: true });
    }
  }
  if ((r = /^\/api\/alumnos\/(\d+)\/documentos$/.exec(p)) && m === "POST") {
    const a = await alumnoPorId(db, Number(r[1]));
    if (!a) throw new HttpError(404, "Alumno no encontrado");
    const original = decodeURIComponent(request.headers.get("X-Nombre") || "documento.pdf");
    const ext = (original.split(".").pop() || "").toLowerCase();
    if (!TIPOS_OK.has(ext)) throw new HttpError(415, `Tipo de archivo no permitido (.${ext})`);
    const largo = Number(request.headers.get("Content-Length") || 0);
    if (largo > MAX_UPLOAD) throw new HttpError(413, "Archivo demasiado grande (máx 25 MB)");
    const datos = await request.arrayBuffer();
    if (!datos.byteLength) throw new HttpError(400, "Archivo vacío");
    if (datos.byteLength > MAX_UPLOAD) throw new HttpError(413, "Archivo demasiado grande (máx 25 MB)");
    const tipo = String(url.searchParams.get("tipo") || "Otro").slice(0, 60);
    const sello = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const clave = `${carpeta(a)}/${seguro(tipo)}_${sello}_${crypto.randomUUID().slice(0, 6)}.${ext}`;
    await env.ARCHIVOS.put(clave, datos, { httpMetadata: { contentType: MIME[ext] || "application/octet-stream" } });
    const res = await db.prepare("INSERT INTO documentos(alumno_id,tipo,ruta,original,bytes,fecha) VALUES(?,?,?,?,?,?)")
      .bind(a.id, tipo, clave, original, datos.byteLength, ahora()).run();
    return json({ id: res.meta.last_row_id }, 201);
  }
  if ((r = /^\/api\/documentos\/(\d+)$/.exec(p))) {
    const d = await db.prepare("SELECT * FROM documentos WHERE id=?").bind(Number(r[1])).first();
    if (!d) throw new HttpError(404, "Documento no encontrado");
    if (m === "GET") {
      const obj = await env.ARCHIVOS.get(d.ruta);
      if (!obj) throw new HttpError(404, "El archivo ya no existe en el almacenamiento");
      const disp = url.searchParams.get("descargar") ? "attachment" : "inline";
      return new Response(obj.body, { headers: {
        "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
        "Content-Disposition": `${disp}; filename*=UTF-8''${encodeURIComponent(d.original || d.ruta.split("/").pop())}`,
        "Cache-Control": "private, no-store" } });
    }
    if (m === "DELETE") {
      await env.ARCHIVOS.delete(d.ruta);
      await db.prepare("DELETE FROM documentos WHERE id=?").bind(d.id).run();
      return json({ ok: true });
    }
  }
  throw new HttpError(404, "Ruta no encontrada");
}

export async function onRequest({ request, env }) {
  try {
    const res = await manejar(request, env);
    res.headers.set("X-Content-Type-Options", "nosniff");
    return res;
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.code);
    console.error(e.stack || e);
    return json({ error: "Error interno del servidor" }, 500);
  }
}
