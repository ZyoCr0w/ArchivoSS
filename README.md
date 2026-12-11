# ArchivoSS · Archivo de Servicio Social

Universidad Autónoma de Sinaloa · Facultad de Informática Culiacán
Desarrollado en **LIDATFIC** (Laboratorio de Innovación, Desarrollo Académico y Tecnológico de la FIC).

Sistema web para capturar, escanear, almacenar y consultar expedientes de Servicio Social,
organizados por **carrera → generación → alumno**.

## Arquitectura

| Parte | Dónde | Nombre |
|---|---|---|
| Interfaz (`public/`) | Cloudflare Worker con archivos estáticos | `archivoss` |
| API (`src/api.js`, entrada `src/worker.js`) | Mismo Worker, rutas `/api/*` | `archivoss` |
| Datos (alumnos, carreras, usuarios, índice de documentos) | Cloudflare D1 | `archivoss` → binding `DB` |
| Archivos PDF/imágenes | Cloudflare R2 | `archivoss` → binding `ARCHIVOS` |
| Escáner | Agente local en la PC del escáner (`escaner-local/`) | `http://localhost:3001` |

La configuración vive en `wrangler.jsonc`. D1 y R2 se enlazan por nombre: si ya existen se usan, si no, `wrangler deploy` los crea.
Las tablas se crean solas en el primer uso. Los documentos van en R2 porque D1 no admite archivos grandes.

## Puesta en marcha en Cloudflare (una sola vez)

1. Workers & Pages → **Create** → **Import a repository** → GitHub `ZyoCr0w/ArchivoSS`.
2. Project name `archivoss` · Build command vacío · Deploy command `npx wrangler deploy` → **Deploy**.
3. En el Worker → **Settings → Variables and Secrets → Add** → tipo *Secret*, nombre `SESSION_SECRET`, valor: cadena larga aleatoria.
4. Abre la URL `https://archivoss.<tu-subdominio>.workers.dev` y **crea de inmediato** la cuenta con `bd.rios23@info.uas.edu.mx`
   (ese correo recibe automáticamente el rol de Administrador maestro).

Cada `git push` a `main` vuelve a desplegar solo.

## Usuarios y roles

| Rol | Puede |
|---|---|
| **Invitado** | Nada: cualquiera que se registra queda en espera hasta que lo aprueben |
| **Capturador y Observador** | Capturar, escanear, subir, editar y consultar expedientes |
| **Administrador** | Todo lo anterior + panel de usuarios: aprobar invitados, desactivar/eliminar cuentas, reiniciar 2FA |
| **Administrador maestro** | Todo, incluido nombrar o quitar administradores. Solo `bd.rios23@info.uas.edu.mx`; no se puede modificar |

Contraseñas con PBKDF2-SHA256 (100 000 iteraciones). Los cambios de rol aplican al instante.

**Verificación en 2 pasos (TOTP):** cada usuario la activa en *Mi cuenta* escaneando un QR con
Google Authenticator, Microsoft Authenticator, Authy, etc. Si alguien pierde su teléfono, un administrador
la reinicia desde el panel de usuarios (botón ↺).

## Escáner (local)

En la PC que tiene el escáner conectado:

1. Copia la carpeta `escaner-local/`.
2. Doble clic en `iniciar_escaner.bat` (instala Node.js si falta).
   O `escaner_al_iniciar_windows.bat` para que arranque oculto con Windows.
3. Abre la página: en **Capturar** aparece "Escáner listo".

Usa el servicio WIA de Windows (HP, Epson, Canon, Brother, etc.). Solo acepta peticiones de
`archivoss.*.workers.dev`, `*.archivoss.pages.dev` y `localhost`; para un dominio propio define la variable `ESCANER_ORIGEN=https://tu-dominio`.
La primera vez Chrome/Edge pueden pedir permiso de "dispositivos de la red local": acéptalo.

## Desarrollo local (opcional)

```bash
cp .dev.vars.ejemplo .dev.vars
npx wrangler dev
```
