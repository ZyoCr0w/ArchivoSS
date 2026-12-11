const TIPOS = ["Carta de asignación", "Carta de aceptación", "Plan de trabajo", "Informe bimestral", "Informe final",
  "Carta de terminación", "Constancia de liberación", "Identificación / Kardex", "Otro"];
const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const iniciales = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
const peso = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
const ext = (n) => (n.split(".").pop() || "").toUpperCase().slice(0, 4);
const opcionesTipo = (sel) => TIPOS.map((t) => `<option ${t === sel ? "selected" : ""}>${esc(t)}</option>`).join("");
let carreras = [], cola = [], vista = "tarjetas", yo = null, token2fa = null, tPend = null;
const ROLES = { invitado: "Invitado", capturador: "Capturador y Observador", admin: "Administrador", maestro: "Administrador maestro" };
const RANGO = { invitado: 0, capturador: 1, admin: 2, maestro: 3 };

// ---------- utilidades ----------
async function api(url, opt = {}) {
  let r;
  try { r = await fetch(url, { credentials: "same-origin", ...opt }); }
  catch { throw new Error("No hay conexión con el servidor"); }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !/\/login|\/2fa/.test(url)) { mostrarLogin(); throw new Error(data.error || "Sesión expirada"); }
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
const jsonOpt = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function toast(msg, tipo = "") {
  const t = Object.assign(document.createElement("div"), { className: `toast ${tipo}`, textContent: msg });
  $("#toasts").append(t);
  setTimeout(() => { t.classList.add("fuera"); t.addEventListener("animationend", () => t.remove()); }, 3800);
}

function subirArchivo(alumnoId, archivo, tipo, onProg) { // XHR para tener barra de progreso real
  return new Promise((ok, mal) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/alumnos/${alumnoId}/documentos?tipo=${encodeURIComponent(tipo)}`);
    x.setRequestHeader("X-Nombre", encodeURIComponent(archivo.name));
    x.upload.onprogress = (e) => e.lengthComputable && onProg?.(e.loaded / e.total);
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch {}
      x.status < 300 ? ok(d) : mal(new Error(d.error || `Error ${x.status}`));
    };
    x.onerror = () => mal(new Error("Se perdió la conexión al subir " + archivo.name));
    x.send(archivo);
  });
}

function contar(el, fin) {
  const ini = Number(el.textContent) || 0, t0 = performance.now(), dur = 900;
  const paso = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(ini + (fin - ini) * e);
    if (k < 1) requestAnimationFrame(paso);
  };
  requestAnimationFrame(paso);
}

// efecto ripple en todos los botones
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest(".btn");
  if (!b) return;
  const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height);
  const o = Object.assign(document.createElement("span"), { className: "onda" });
  Object.assign(o.style, { width: s + "px", height: s + "px", left: e.clientX - r.left - s / 2 + "px", top: e.clientY - r.top - s / 2 + "px" });
  b.append(o);
  o.addEventListener("animationend", () => o.remove());
});

// ---------- sesión, registro y verificación en 2 pasos ----------
function vistaLogin(id) {
  $$(".vista-login").forEach((v) => v.classList.toggle("on", v.id === id));
  $("#switchLogin").classList.toggle("oculto-sw", id === "form2fa");
  $("#errLogin").textContent = "";
  if (id === "form2fa") { $$("#otp input").forEach((i) => (i.value = "", i.classList.remove("lleno"))); setTimeout(() => $("#otp input").focus(), 100); }
  else $(`#${id} input`)?.focus();
}
function mostrarLogin() {
  clearInterval(tPend); yo = null;
  $("#app").classList.add("oculto"); $("#login").classList.remove("oculto");
  $("#loginCard").classList.remove("oculto"); $("#pendiente").classList.add("oculto");
  vistaLogin($("#switchLogin").classList.contains("reg") ? "formRegistro" : "formLogin");
}
function errorLogin(msg) {
  const c = $("#loginCard");
  $("#errLogin").textContent = msg;
  c.classList.remove("sacude"); void c.offsetWidth; c.classList.add("sacude");
}
async function entrarApp() {
  yo = await api("/api/sesion");
  if (yo.rol === "invitado") { // sin acceso hasta que un admin lo apruebe
    $("#login").classList.remove("oculto"); $("#app").classList.add("oculto");
    $("#loginCard").classList.add("oculto"); $("#pendiente").classList.remove("oculto");
    $("#pendNombre").textContent = `${yo.nombre} · ${yo.email}`;
    clearInterval(tPend);
    tPend = setInterval(async () => { try { const s = await api("/api/sesion"); if (s.rol !== "invitado") { clearInterval(tPend); await entrarApp(); toast("¡Tu cuenta fue aprobada!", "ok"); } } catch {} }, 15000);
    return false;
  }
  $("#login").classList.add("oculto"); $("#app").classList.remove("oculto");
  $("#yoNombre").textContent = yo.nombre;
  $("#yoRol").textContent = ROLES[yo.rol] + (yo.totp ? " · 2FA ✓" : "");
  $("#yoAv").textContent = iniciales(yo.nombre);
  $("#tabUsuarios").classList.toggle("oculto", RANGO[yo.rol] < RANGO.admin);
  moverIndicador();
  await cargarCarreras();
  detectarEscaner();
  if (RANGO[yo.rol] >= RANGO.admin) contarPendientes();
  return true;
}
$$("#switchLogin button").forEach((b) => b.onclick = () => {
  $$("#switchLogin button").forEach((x) => x.classList.toggle("on", x === b));
  $("#switchLogin").classList.toggle("reg", b.dataset.modo === "registro");
  vistaLogin(b.dataset.modo === "registro" ? "formRegistro" : "formLogin");
});
async function conBoton(form, fn) {
  const b = $("button[type=submit]", form);
  b.disabled = true; $("#errLogin").textContent = "";
  try { await fn(); } catch (err) { errorLogin(err.message); } finally { b.disabled = false; }
}
$("#formLogin").addEventListener("submit", (e) => { e.preventDefault(); conBoton(e.target, async () => {
  const r = await api("/api/login", jsonOpt("POST", Object.fromEntries(new FormData(e.target))));
  if (r.requiere2fa) { token2fa = r.token; vistaLogin("form2fa"); return; }
  e.target.reset();
  if (await entrarApp()) toast(`Bienvenido, ${yo.nombre}`, "ok");
}); });
$("#formRegistro").addEventListener("submit", (e) => { e.preventDefault(); conBoton(e.target, async () => {
  const d = Object.fromEntries(new FormData(e.target));
  if (d.password !== d.confirmar) throw new Error("Las contraseñas no coinciden");
  await api("/api/registro", jsonOpt("POST", d));
  e.target.reset();
  if (await entrarApp()) toast(`Bienvenido, ${yo.nombre}`, "ok");
}); });
// casillas OTP: avanzan solas, aceptan pegar el código completo
const otps = $$("#otp input");
otps.forEach((inp, i) => {
  inp.addEventListener("input", () => {
    inp.value = inp.value.replace(/\D/g, "").slice(-1);
    inp.classList.toggle("lleno", !!inp.value);
    if (inp.value && i < 5) otps[i + 1].focus();
    if (otps.every((x) => x.value)) $("#form2fa").requestSubmit();
  });
  inp.addEventListener("keydown", (e) => { if (e.key === "Backspace" && !inp.value && i) otps[i - 1].focus(); });
  inp.addEventListener("paste", (e) => {
    const t = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, 6);
    if (t.length < 2) return;
    e.preventDefault();
    otps.forEach((x, j) => (x.value = t[j] || "", x.classList.toggle("lleno", !!x.value)));
    if (t.length === 6) $("#form2fa").requestSubmit();
  });
});
$("#form2fa").addEventListener("submit", (e) => { e.preventDefault(); conBoton(e.target, async () => {
  try { await api("/api/login/2fa", jsonOpt("POST", { token: token2fa, codigo: otps.map((x) => x.value).join("") })); }
  catch (err) { otps.forEach((x) => (x.value = "", x.classList.remove("lleno"))); otps[0].focus(); throw err; }
  $("#formLogin").reset();
  if (await entrarApp()) toast(`Bienvenido, ${yo.nombre}`, "ok");
}); });
$("#cancelar2fa").onclick = () => { token2fa = null; vistaLogin("formLogin"); };
const salir = async () => { await api("/api/logout").catch(() => {}); mostrarLogin(); };
$("#btnSalir").onclick = salir;
$("#salirPend").onclick = salir;

// ---------- tabs ----------
function moverIndicador() {
  const a = $(".tab.activo"), ind = $(".indicador");
  ind.style.width = a.offsetWidth + "px";
  ind.style.transform = `translateX(${a.offsetLeft}px)`;
}
$$(".tab").forEach((t) => t.addEventListener("click", () => {
  if (t.classList.contains("activo")) return;
  $$(".tab").forEach((x) => x.classList.toggle("activo", x === t));
  $$(".seccion").forEach((s) => s.classList.toggle("visible", s.id === t.dataset.tab));
  moverIndicador();
  if (t.dataset.tab === "buscar") { cargarStats(); buscar(); }
  if (t.dataset.tab === "usuarios") cargarUsuarios();
  window.scrollTo({ top: 0, behavior: "smooth" });
}));
window.addEventListener("resize", moverIndicador);

// ---------- carreras / filtros ----------
async function cargarCarreras() {
  carreras = await api("/api/carreras");
  const opts = carreras.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  const sel = $("#selCarrera"), v = sel.value;
  sel.innerHTML = `<option value="" disabled ${v ? "" : "selected"}>Selecciona…</option>` + opts;
  if (v) sel.value = v;
  const fc = $("#fCarrera"), fv = fc.value;
  fc.innerHTML = `<option value="">Todas las carreras</option>` + carreras.map((c) => `<option value="${c.id}">${esc(c.nombre)} (${c.total})</option>`).join("");
  fc.value = fv;
  const gens = await api("/api/generaciones"), fg = $("#fGen"), gv = fg.value;
  fg.innerHTML = `<option value="">Todas las generaciones</option>` + gens.map((g) => `<option>${esc(g)}</option>`).join("");
  fg.value = gv;
}
$("#btnNuevaCarrera").onclick = async () => {
  const n = prompt("Nombre de la nueva carrera:");
  if (!n?.trim()) return;
  try {
    const { id } = await api("/api/carreras", jsonOpt("POST", { nombre: n.trim() }));
    await cargarCarreras(); $("#selCarrera").value = id; toast("Carrera agregada", "ok");
  } catch (e) { toast(e.message, "error"); }
};

// ---------- captura: cola de archivos ----------
$("#tipoDoc").innerHTML = opcionesTipo();
function agregarArchivos(files) {
  for (const f of files) {
    if (f.size > 25 * 1024 * 1024) { toast(`${f.name} pesa más de 25 MB`, "error"); continue; }
    const item = { id: crypto.randomUUID(), file: f, tipo: $("#tipoDoc").value };
    cola.push(item);
    const li = document.createElement("li");
    li.className = "item"; li.dataset.id = item.id;
    const esImg = f.type.startsWith("image/");
    li.innerHTML = `${esImg ? `<img class="mini" alt="">` : `<div class="mini">${esc(ext(f.name))}</div>`}
      <div class="info"><b>${esc(f.name)}</b><select>${opcionesTipo(item.tipo)}</select> <small>${peso(f.size)}</small>
      <div class="progreso"><span></span></div></div><button class="quitar" title="Quitar">✕</button>`;
    if (esImg) { const u = URL.createObjectURL(f); const im = $("img", li); im.src = u; im.onload = () => URL.revokeObjectURL(u); }
    $("select", li).onchange = (e) => (item.tipo = e.target.value);
    $(".quitar", li).onclick = () => quitarDeCola(item.id);
    $("#cola").append(li);
  }
}
function quitarDeCola(id) {
  cola = cola.filter((c) => c.id !== id);
  const li = $(`.item[data-id="${id}"]`);
  li?.classList.add("sale"); li?.addEventListener("animationend", () => li.remove());
}
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("sobre"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("sobre"); }));
drop.addEventListener("drop", (e) => agregarArchivos(e.dataTransfer.files));
$("#inFile").onchange = (e) => { agregarArchivos(e.target.files); e.target.value = ""; };
$("#inCam").onchange = (e) => {
  const f = e.target.files[0];
  if (f) agregarArchivos([new File([f], `escaneo_${Date.now()}.${f.type.split("/")[1] || "jpg"}`, { type: f.type })]);
  e.target.value = "";
};

function limpiarCaptura() {
  $("#formAlumno").reset(); $("#selCarrera").value = "";
  cola.forEach((c) => quitarDeCola(c.id));
}
$("#btnLimpiar").onclick = limpiarCaptura;

$("#btnGuardar").onclick = async () => {
  const f = $("#formAlumno");
  if (!f.reportValidity()) return;
  const b = $("#btnGuardar");
  b.disabled = true; b.textContent = "Guardando…";
  try {
    const alumno = await api("/api/alumnos", jsonOpt("POST", Object.fromEntries(new FormData(f))));
    let fallidos = 0;
    for (const item of [...cola]) {
      const barra = $(`.item[data-id="${item.id}"] .progreso span`);
      try { await subirArchivo(alumno.id, item.file, item.tipo, (p) => barra && (barra.style.width = p * 100 + "%")); quitarDeCola(item.id); }
      catch (e) { fallidos++; toast(`${item.file.name}: ${e.message}`, "error"); }
    }
    toast(fallidos ? `Alumno guardado, ${fallidos} archivo(s) fallaron` : `Expediente de ${alumno.nombre} guardado`, fallidos ? "error" : "ok");
    if (!fallidos) limpiarCaptura();
    cargarCarreras();
  } catch (e) { toast(e.message, "error"); }
  finally { b.disabled = false; b.textContent = "Guardar expediente"; }
};

// ---------- búsqueda ----------
async function cargarStats() {
  try {
    const s = await api("/api/stats");
    $$("[data-stat]").forEach((el) => contar(el, s[el.dataset.stat]));
  } catch (e) { toast(e.message, "error"); }
}
let tBuscar, idBusqueda = 0;
async function buscar() {
  const mio = ++idBusqueda, cont = $("#resultados");
  cont.innerHTML = Array(6).fill('<div class="esqueleto"></div>').join("");
  const q = new URLSearchParams({ q: $("#fTexto").value.trim(), carrera: $("#fCarrera").value, generacion: $("#fGen").value, estatus: $("#fEstatus").value });
  try {
    const lista = await api("/api/alumnos?" + q);
    if (mio !== idBusqueda) return; // llegó una búsqueda más nueva
    $("#resumen").innerHTML = `<b>${lista.length}</b> expediente(s) encontrados${lista.length === 500 ? " (mostrando los primeros 500)" : ""}`;
    cont.innerHTML = lista.length ? lista.map((a, i) => `
      <article class="alumno" data-id="${a.id}" style="animation-delay:${Math.min(i, 15) * 40}ms">
        <div class="cab"><div class="avatar">${esc(iniciales(a.nombre))}</div>
          <div><h4>${esc(a.nombre)}</h4><div class="cta">${a.cuenta ? "Cuenta " + esc(a.cuenta) : "Sin número de cuenta"}</div></div></div>
        <div class="meta"><span class="chip">${esc(a.carrera)}</span><span class="chip oro">Gen. ${esc(a.generacion)}</span></div>
        <div class="meta"><span class="chip ${esc(a.estatus.split(" ")[0])}">${esc(a.estatus)}</span><span class="chip">📄 ${a.docs} doc(s)</span></div>
      </article>`).join("")
      : `<div class="vacio"><img src="img/ss.png" alt=""><p>No hay expedientes con esos filtros.</p></div>`;
  } catch (e) { if (mio === idBusqueda) { cont.innerHTML = ""; toast(e.message, "error"); } }
}
$("#fTexto").addEventListener("input", () => { clearTimeout(tBuscar); tBuscar = setTimeout(buscar, 280); });
["#fCarrera", "#fGen", "#fEstatus"].forEach((s) => $(s).addEventListener("change", buscar));
$$(".vista button").forEach((b) => b.onclick = () => {
  vista = b.dataset.vista;
  $$(".vista button").forEach((x) => x.classList.toggle("on", x === b));
  $("#resultados").className = "resultados " + vista;
});
$("#resultados").addEventListener("click", (e) => { const c = e.target.closest(".alumno"); if (c) abrirPanel(c.dataset.id); });

// ---------- panel de expediente ----------
async function abrirPanel(id) {
  let a;
  try { a = await api("/api/alumnos/" + id); } catch (e) { return toast(e.message, "error"); }
  const carpeta = `${a.carrera} / ${a.generacion} / ${a.nombre}${a.cuenta ? ` (${a.cuenta})` : ""}`;
  $("#panelCont").innerHTML = `
    <div class="panel-cab"><div class="avatar">${esc(iniciales(a.nombre))}</div><h2>${esc(a.nombre)}</h2>
      <p>${a.cuenta ? "Cuenta " + esc(a.cuenta) : "Sin número de cuenta"}${a.dependencia ? " · " + esc(a.dependencia) : ""}</p>
      <div class="meta"><span class="chip">${esc(a.carrera)}</span><span class="chip">Gen. ${esc(a.generacion)}</span><span class="chip">${esc(a.estatus)}</span></div></div>
    <div class="panel-cuerpo">
      <div class="ruta">📂 ${esc(carpeta)}</div>
      <h3>Documentos <span class="chip">${a.documentos.length}</span></h3>
      <div class="docs">${a.documentos.length ? a.documentos.map((d, i) => `
        <div class="doc" style="animation-delay:${i * 50}ms"><div class="mini">${esc(ext(d.original || d.ruta))}</div>
          <div><b>${esc(d.tipo)}</b><small>${esc(d.original || "")} · ${peso(d.bytes || 0)} · ${esc(d.fecha)}</small></div>
          <div class="bts"><button data-ver="${d.id}" data-nom="${esc(d.original || d.tipo)}" title="Ver">👁</button>
          <button data-del="${d.id}" class="del" title="Eliminar">🗑</button></div></div>`).join("")
        : `<p style="color:var(--gris);font-size:.9rem">Aún no hay documentos para este alumno.</p>`}</div>
      <div class="subir-mas"><select id="pTipo">${opcionesTipo()}</select>
        <label class="btn btn-azul chico"><input type="file" id="pFile" multiple hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.tif,.tiff,.doc,.docx">📁 Subir</label>
        <label class="btn btn-oro chico"><input type="file" id="pCam" hidden accept="image/*" capture="environment">📷 Cámara</label>
        ${escaners.length ? '<button type="button" class="btn btn-azul chico" id="pEsc">🖨 Escáner</button>' : ""}</div>
      <form class="editar" id="pForm"><h3>Editar datos</h3>
        <label class="campo"><input name="nombre" required placeholder=" " value="${esc(a.nombre)}"><span>Nombre completo *</span></label>
        <label class="campo"><input name="cuenta" placeholder=" " value="${esc(a.cuenta || "")}"><span>Número de cuenta</span></label>
        <label class="campo sel"><select name="carrera_id">${carreras.map((c) => `<option value="${c.id}" ${c.id === a.carrera_id ? "selected" : ""}>${esc(c.nombre)}</option>`).join("")}</select><span>Carrera</span></label>
        <div class="fila2"><label class="campo"><input name="generacion" required placeholder=" " value="${esc(a.generacion)}"><span>Generación *</span></label>
        <label class="campo sel"><select name="estatus">${["En proceso", "Liberado", "Baja"].map((s) => `<option ${s === a.estatus ? "selected" : ""}>${s}</option>`).join("")}</select><span>Estatus</span></label></div>
        <label class="campo"><input name="dependencia" placeholder=" " value="${esc(a.dependencia || "")}"><span>Dependencia</span></label>
        <div class="fila-btn"><button type="button" class="btn btn-rojo" id="pBorrar">Eliminar expediente</button><button class="btn btn-oro">Guardar cambios</button></div>
      </form></div>`;
  $("#panel").classList.add("on"); $("#velo").classList.add("on"); $("#panel").setAttribute("aria-hidden", "false");

  const subir = async (files) => {
    for (const f of files) {
      try { await subirArchivo(a.id, f, $("#pTipo").value); toast(`${f.name} subido`, "ok"); }
      catch (e) { toast(`${f.name}: ${e.message}`, "error"); }
    }
    abrirPanel(a.id); buscar();
  };
  $("#pFile").onchange = (e) => subir([...e.target.files]);
  $("#pCam").onchange = (e) => e.target.files[0] && subir([new File([e.target.files[0]], `escaneo_${Date.now()}.jpg`, { type: e.target.files[0].type })]);
  if ($("#pEsc")) $("#pEsc").onclick = async () => { const f = await escanearHoja(); if (f) subir([f]); };
  $$("[data-ver]").forEach((b) => b.onclick = () => abrirVisor(b.dataset.ver, b.dataset.nom));
  $$("[data-del]").forEach((b) => b.onclick = async () => {
    if (!confirm("¿Eliminar este documento? No se puede deshacer.")) return;
    try { await api("/api/documentos/" + b.dataset.del, { method: "DELETE" }); toast("Documento eliminado", "ok"); abrirPanel(a.id); buscar(); }
    catch (e) { toast(e.message, "error"); }
  });
  $("#pForm").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/alumnos/" + a.id, jsonOpt("PUT", Object.fromEntries(new FormData(e.target)))); toast("Datos actualizados", "ok"); abrirPanel(a.id); buscar(); cargarCarreras(); }
    catch (err) { toast(err.message, "error"); }
  };
  $("#pBorrar").onclick = async () => {
    if (!confirm(`¿Eliminar el expediente completo de ${a.nombre} y todos sus documentos?`)) return;
    try { await api("/api/alumnos/" + a.id, { method: "DELETE" }); cerrarPanel(); toast("Expediente eliminado", "ok"); buscar(); cargarStats(); cargarCarreras(); }
    catch (e) { toast(e.message, "error"); }
  };
}
function cerrarPanel() { $("#panel").classList.remove("on"); $("#velo").classList.remove("on"); $("#panel").setAttribute("aria-hidden", "true"); }
$("#cerrarPanel").onclick = cerrarPanel;
$("#velo").onclick = cerrarPanel;

// ---------- visor ----------
function abrirVisor(id, nombre) {
  const url = "/api/documentos/" + id, e = ext(nombre).toLowerCase();
  $("#visorTitulo").textContent = nombre;
  $("#visorDescargar").href = url + "?descargar=1";
  $("#visorCont").innerHTML = e === "pdf" ? `<iframe src="${url}"></iframe>`
    : ["jpg", "jpeg", "png", "webp"].includes(e) ? `<img src="${url}" alt="">`
    : `<p>Este tipo de archivo no se puede previsualizar.<br>Usa “Descargar” para abrirlo.</p>`;
  $("#visor").classList.add("on");
}
const cerrarVisor = () => { $("#visor").classList.remove("on"); setTimeout(() => ($("#visorCont").innerHTML = ""), 350); };
$("#cerrarVisor").onclick = cerrarVisor;
$("#visor").onclick = (e) => e.target.id === "visor" && cerrarVisor();
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { $("#visor").classList.contains("on") ? cerrarVisor() : cerrarPanel(); } });

// ---------- escáner (agente local de esta PC en http://localhost:3001) ----------
const AGENTE = "http://localhost:3001";
let escaners = [];
async function detectarEscaner() {
  const bar = $("#escBar"), txt = $(".esc-txt", bar);
  if (bar.classList.contains("trabajando")) return;
  try {
    const d = await (await fetch(AGENTE + "/estado", { signal: AbortSignal.timeout(4000) })).json();
    const antes = escaners.map((e) => e.id).join();
    escaners = d.escaners || [];
    if (!escaners.length) {
      bar.classList.remove("on");
      txt.innerHTML = `Sin escáner conectado<small>${esc(d.aviso || "Conecta y enciende el escáner en esta PC")}</small>`;
    } else {
      if (antes !== escaners.map((e) => e.id).join()) {
        const sel = $("#escDev"), v = sel.value;
        sel.innerHTML = escaners.map((e) => `<option value="${esc(e.id)}">${esc(e.nombre)}</option>`).join("");
        if (escaners.some((e) => e.id === v)) sel.value = v;
        if (!bar.classList.contains("on")) toast(`Escáner detectado: ${escaners[0].nombre}`, "ok");
      }
      bar.classList.add("on");
      txt.innerHTML = `Escáner listo<small>${esc(escaners.length > 1 ? escaners.length + " escáneres disponibles" : escaners[0].nombre)}</small>`;
    }
  } catch {
    escaners = [];
    bar.classList.remove("on");
    txt.innerHTML = "Sin escáner detectado<small>En esta PC abre <b>iniciar_escaner.bat</b> (carpeta escaner-local)</small>";
  }
}

async function escanearHoja() {
  if (!escaners.length) { toast("No hay escáner detectado", "error"); return null; }
  const bar = $("#escBar"), capa = document.createElement("div");
  capa.className = "escaneando";
  capa.innerHTML = `<div class="hoja"></div><p>Escaneando… no muevas la hoja</p>`;
  document.body.append(capa); bar.classList.add("trabajando");
  try {
    const q = new URLSearchParams({ id: $("#escDev").value, dpi: $("#escDpi").value, color: $("#escColor").value });
    const r = await fetch(`${AGENTE}/escanear?${q}`, { method: "POST" });
    if (r.status === 204) return null;
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Falló el escaneo");
    const blob = await r.blob();
    return new File([blob], `escaneo_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.jpg`, { type: "image/jpeg" });
  } catch (e) {
    toast(e.name === "TypeError" ? "Se perdió la conexión con el agente de escáner" : e.message, "error");
    return null;
  } finally { capa.remove(); bar.classList.remove("trabajando"); }
}

$("#btnEscanear").onclick = async () => {
  const f = await escanearHoja();
  if (f) { agregarArchivos([f]); toast("Hoja escaneada y agregada", "ok"); }
};
setInterval(() => !$("#app").classList.contains("oculto") && detectarEscaner(), 6000);

// ---------- panel de usuarios ----------
let usuarios = [];
async function contarPendientes() {
  try {
    usuarios = await api("/api/usuarios");
    const n = usuarios.filter((u) => u.rol === "invitado" && u.activo).length, b = $("#badgePend");
    b.textContent = n; b.classList.toggle("oculto", !n);
  } catch {}
}
async function cargarUsuarios() {
  $("#listaUsuarios").innerHTML = Array(4).fill('<div class="esqueleto" style="height:70px"></div>').join("");
  $("#usrAyuda").textContent = yo.rol === "maestro"
    ? "Como administrador maestro puedes asignar cualquier rol, incluido Administrador."
    : "Puedes aprobar invitados como Capturador y Observador, desactivar cuentas o reiniciar su 2FA.";
  try { await contarPendientes(); pintarUsuarios(); } catch (e) { toast(e.message, "error"); }
}
function pintarUsuarios() {
  $$("[data-rolstat]").forEach((el) => contar($("b", el), usuarios.filter((u) => u.rol === el.dataset.rolstat).length));
  const t = $("#uTexto").value.trim().toLowerCase(), r = $("#uRol").value;
  $$("[data-rolstat]").forEach((el) => el.classList.toggle("sel", el.dataset.rolstat === r));
  const lista = usuarios.filter((u) => (!r || u.rol === r) && (!t || (u.nombre + u.email).toLowerCase().includes(t)));
  $("#listaUsuarios").innerHTML = lista.length ? lista.map((u, i) => {
    const bloqueado = u.rol === "maestro" || u.id === yo.id || (yo.rol !== "maestro" && RANGO[u.rol] >= RANGO.admin);
    const opciones = ["invitado", "capturador", ...(yo.rol === "maestro" ? ["admin"] : [])]
      .map((k) => `<option value="${k}" ${k === u.rol ? "selected" : ""}>${ROLES[k]}</option>`).join("");
    return `<div class="usr ${u.activo ? "" : "inactivo"}" data-id="${u.id}" style="animation-delay:${Math.min(i, 12) * 40}ms">
      <div class="avatar">${esc(iniciales(u.nombre))}</div>
      <div class="quien"><b>${esc(u.nombre)}${u.id === yo.id ? " (tú)" : ""}${u.totp_activo ? '<span class="chip chip2fa">🔐 2FA</span>' : ""}</b><small>${esc(u.email)}</small></div>
      <div class="fechas">Alta: ${esc(u.creado || "—")}<br>Último acceso: ${esc(u.ultimo_acceso || "—")}</div>
      <div class="rolcel">${bloqueado ? `<span class="rol-tag rol-${u.rol}">${u.rol === "maestro" ? "👑 " : ""}${ROLES[u.rol]}</span>` : `<select data-rol>${opciones}</select>`}</div>
      <div class="acc">${bloqueado ? "" : `<button class="tog ${u.activo ? "on" : ""}" data-activo title="${u.activo ? "Desactivar" : "Activar"} cuenta"></button>
        ${u.totp_activo ? '<button data-reset2fa title="Reiniciar 2FA (teléfono perdido)">↺</button>' : ""}
        <button class="del" data-borrar title="Eliminar cuenta">🗑</button>`}</div></div>`;
  }).join("") : `<div class="vacio"><p>No hay usuarios con esos filtros.</p></div>`;
}
async function cambiarUsuario(id, cambios, msg) {
  try { await api("/api/usuarios/" + id, jsonOpt("PUT", cambios)); toast(msg, "ok"); }
  catch (e) { toast(e.message, "error"); }
  await contarPendientes(); pintarUsuarios();
}
$("#listaUsuarios").addEventListener("change", (e) => {
  if (!e.target.matches("[data-rol]")) return;
  const id = e.target.closest(".usr").dataset.id;
  cambiarUsuario(id, { rol: e.target.value }, `Rol cambiado a ${ROLES[e.target.value]}`);
});
$("#listaUsuarios").addEventListener("click", async (e) => {
  const fila = e.target.closest(".usr"); if (!fila) return;
  const u = usuarios.find((x) => x.id === Number(fila.dataset.id));
  if (e.target.matches("[data-activo]")) cambiarUsuario(u.id, { activo: !u.activo }, u.activo ? "Cuenta desactivada" : "Cuenta activada");
  if (e.target.matches("[data-reset2fa]") && confirm(`¿Reiniciar la verificación en 2 pasos de ${u.nombre}? Podrá entrar solo con su contraseña y volver a configurarla.`))
    cambiarUsuario(u.id, { reset2fa: true }, "2FA reiniciado");
  if (e.target.matches("[data-borrar]") && confirm(`¿Eliminar la cuenta de ${u.nombre}? Los expedientes no se borran.`)) {
    try { await api("/api/usuarios/" + u.id, { method: "DELETE" }); toast("Cuenta eliminada", "ok"); } catch (err) { toast(err.message, "error"); }
    await contarPendientes(); pintarUsuarios();
  }
});
$("#uTexto").addEventListener("input", pintarUsuarios);
$("#uRol").addEventListener("change", pintarUsuarios);
$$("[data-rolstat]").forEach((el) => el.onclick = () => { $("#uRol").value = $("#uRol").value === el.dataset.rolstat ? "" : el.dataset.rolstat; pintarUsuarios(); });
setInterval(() => yo && RANGO[yo.rol] >= RANGO.admin && contarPendientes(), 60000);

// ---------- mi cuenta: contraseña y 2FA ----------
function pintarCuenta() {
  $("#cuentaCont").innerHTML = `
    <section><h3>${esc(yo.nombre)}</h3><p class="nota">${esc(yo.email)}<br><span class="rol-tag rol-${yo.rol}">${yo.rol === "maestro" ? "👑 " : ""}${ROLES[yo.rol]}</span></p></section>
    <section><h3>Verificación en 2 pasos</h3>
      <div class="estado2fa"><span class="tog ${yo.totp ? "on" : ""}" style="pointer-events:none"></span>${yo.totp ? "Activa" : "Desactivada"}</div>
      <div id="zona2fa">${yo.totp
        ? `<p class="nota">Para desactivarla escribe un código actual de tu app.</p>
           <form id="fDes2fa" class="fila"><label class="campo"><input name="codigo" inputmode="numeric" maxlength="6" required placeholder=" "><span>Código de 6 dígitos</span></label><button class="btn btn-rojo">Desactivar</button></form>`
        : `<p class="nota">Protege tu cuenta con un código de Google Authenticator, Microsoft Authenticator o similar.${RANGO[yo.rol] >= RANGO.admin ? " <b>Recomendado para administradores.</b>" : ""}</p>
           <button class="btn btn-oro" id="act2fa">Activar 2FA</button>`}</div></section>
    <section><h3>Cambiar contraseña</h3>
      <form id="fPass">
        <label class="campo"><input name="actual" type="password" required autocomplete="current-password" placeholder=" "><span>Contraseña actual</span></label>
        <label class="campo"><input name="nueva" type="password" required minlength="8" autocomplete="new-password" placeholder=" "><span>Nueva contraseña (mín. 8)</span></label>
        <button class="btn btn-azul">Guardar contraseña</button></form></section>`;
  $("#fPass").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/mi-password", jsonOpt("PUT", Object.fromEntries(new FormData(e.target)))); e.target.reset(); toast("Contraseña actualizada", "ok"); }
    catch (err) { toast(err.message, "error"); }
  };
  $("#fDes2fa")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api("/api/2fa/desactivar", jsonOpt("POST", Object.fromEntries(new FormData(e.target)))); yo.totp = false; toast("2FA desactivado", "ok"); actualizarYo(); }
    catch (err) { toast(err.message, "error"); }
  });
  $("#act2fa")?.addEventListener("click", async () => {
    let d;
    try { d = await api("/api/2fa/iniciar", { method: "POST" }); } catch (err) { return toast(err.message, "error"); }
    $("#zona2fa").innerHTML = `<p class="nota"><b>1.</b> Escanea este código QR con tu app autenticadora:</p><div class="qr" id="qr"></div>
      <p class="nota">¿No puedes escanear? Escribe esta clave en la app:</p><div class="secreto">${esc(d.secreto.match(/.{1,4}/g).join(" "))}</div>
      <p class="nota"><b>2.</b> Escribe el código que muestra la app:</p>
      <form id="fConf2fa" class="fila"><label class="campo"><input name="codigo" inputmode="numeric" maxlength="6" required placeholder=" " autocomplete="one-time-code"><span>Código de 6 dígitos</span></label><button class="btn btn-oro">Confirmar</button></form>`;
    if (window.QRCode) new QRCode($("#qr"), { text: d.uri, width: 180, height: 180, colorDark: "#002e5d" });
    else $("#qr").innerHTML = '<p class="nota">No se pudo cargar el generador de QR; usa la clave de abajo.</p>';
    $("#fConf2fa").onsubmit = async (e) => {
      e.preventDefault();
      try { await api("/api/2fa/confirmar", jsonOpt("POST", Object.fromEntries(new FormData(e.target)))); yo.totp = true; toast("Verificación en 2 pasos activada 🔐", "ok"); actualizarYo(); }
      catch (err) { toast(err.message, "error"); }
    };
  });
}
function actualizarYo() { $("#yoRol").textContent = ROLES[yo.rol] + (yo.totp ? " · 2FA ✓" : ""); pintarCuenta(); }
$("#btnCuenta").onclick = () => { pintarCuenta(); $("#cuenta").classList.add("on"); };
$("#cerrarCuenta").onclick = () => $("#cuenta").classList.remove("on");
$("#cuenta").onclick = (e) => e.target.id === "cuenta" && $("#cuenta").classList.remove("on");

// ---------- arranque ----------
(async () => {
  try { await entrarApp(); } catch { mostrarLogin(); }
  setTimeout(() => $("#loader").classList.add("fuera"), 450);
})();
