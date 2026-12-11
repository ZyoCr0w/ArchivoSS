// Agente local de escáner para ArchivoSS (Windows). La página (Cloudflare Pages) lo llama en http://localhost:3001.
// Usa WIA nativo de Windows vía PowerShell. Sin dependencias: solo Node.js.
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

const PORT = Number(process.env.ESCANER_PORT) || 3001;
const JPEG = "{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}";
// Solo estos orígenes pueden pedir escaneos (agrega tu dominio propio si usas uno)
const ORIGENES = [/^https:\/\/([a-z0-9-]+\.)?archivoss\.pages\.dev$/, /^https:\/\/archivoss\.[a-z0-9-]+\.workers\.dev$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
  ...(process.env.ESCANER_ORIGEN ? [new RegExp("^" + process.env.ESCANER_ORIGEN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$")] : [])];
let ocupado = false;

function powershell(script, timeout = 180000) {
  return new Promise((ok, mal) => {
    execFile("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        if (err) return mal(new Error((stderr || err.message).trim().split("\n").pop()));
        ok(stdout.trim());
      });
  });
}

async function listar() {
  const out = await powershell(`
    $dm = New-Object -ComObject WIA.DeviceManager
    $l = @(foreach ($d in $dm.DeviceInfos) { if ($d.Type -eq 1) {
      [pscustomobject]@{ id = $d.DeviceID; nombre = $d.Properties.Item('Name').Value } } })
    ConvertTo-Json -InputObject $l -Compress`, 20000);
  return out ? JSON.parse(out) : [];
}

// color: 1 = color, 2 = grises, 4 = blanco y negro
async function escanear(id, dpi, color) {
  const destino = path.join(os.tmpdir(), `ss_scan_${Date.now()}.jpg`);
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  await powershell(`
    $dm = New-Object -ComObject WIA.DeviceManager
    $info = $null; foreach ($d in $dm.DeviceInfos) { if ($d.DeviceID -eq ${q(id)}) { $info = $d } }
    if (-not $info) { throw 'El escaner ya no esta conectado' }
    $dev = $info.Connect(); $item = $dev.Items.Item(1)
    function SetP($propId, $v) { foreach ($p in $item.Properties) { if ($p.PropertyID -eq $propId) { try { $p.Value = $v } catch {} } } }
    SetP 6146 ${color}; SetP 6147 ${dpi}; SetP 6148 ${dpi}
    $img = $item.Transfer('${JPEG}')
    if ($img.FormatID -ne '${JPEG}') {
      $ip = New-Object -ComObject WIA.ImageProcess
      $ip.Filters.Add($ip.FilterInfos.Item('Convert').FilterID)
      $ip.Filters.Item(1).Properties.Item('FormatID').Value = '${JPEG}'
      $ip.Filters.Item(1).Properties.Item('Quality').Value = 85
      $img = $ip.Apply($img)
    }
    $img.SaveFile(${q(destino)})`);
  const datos = fs.readFileSync(destino);
  fs.rmSync(destino, { force: true });
  return datos;
}

http.createServer(async (req, res) => {
  const origen = req.headers.origin || "";
  if (origen && !ORIGENES.some((r) => r.test(origen))) { res.writeHead(403); return res.end("Origen no permitido"); }
  if (origen) res.setHeader("Access-Control-Allow-Origin", origen);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, "http://x");
  const json = (c, d) => { res.writeHead(c, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
  try {
    if (url.pathname === "/estado") return json(200, { ok: true, ocupado, escaners: await listar() });
    if (url.pathname === "/escanear" && req.method === "POST") {
      if (ocupado) return json(409, { error: "El escáner está ocupado con otro escaneo" });
      ocupado = true;
      try {
        const dpi = [150, 200, 300, 600].includes(Number(url.searchParams.get("dpi"))) ? Number(url.searchParams.get("dpi")) : 200;
        const color = [1, 2, 4].includes(Number(url.searchParams.get("color"))) ? Number(url.searchParams.get("color")) : 2;
        const img = await escanear(url.searchParams.get("id"), dpi, color);
        res.writeHead(200, { "Content-Type": "image/jpeg" });
        return res.end(img);
      } finally { ocupado = false; }
    }
    json(404, { error: "Ruta no encontrada" });
  } catch (e) {
    const msg = /0x80210006|busy/i.test(e.message) ? "El escáner está ocupado o apagado"
      : /0x80210003|paper|papel/i.test(e.message) ? "No hay hojas en el escáner"
      : /0x80210015|ComObject|WIA/i.test(e.message) ? "Windows no encontró el servicio de escáner (WIA)" : "No se pudo escanear: " + e.message;
    fs.appendFileSync(path.join(__dirname, "escaner-errores.log"), `[${new Date().toISOString()}] ${e.stack}\n`);
    json(500, { error: msg });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Agente de escaner ArchivoSS listo en http://localhost:${PORT} - deja esta ventana abierta`));
