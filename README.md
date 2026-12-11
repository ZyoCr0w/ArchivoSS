# ArchivoSS · Archivo de constancias de Servicio Social

Universidad Autónoma de Sinaloa · Facultad de Informática Culiacán
Desarrollado en **LIDATFIC** (Laboratorio de Innovación, Desarrollo Académico y Tecnológico de la FIC).

Sistema web para capturar, escanear, almacenar y consultar expedientes de Servicio Social,
organizados por **carrera → generación → alumno**.

## Arquitectura

| Parte | Dónde | Nombre |
|---|---|---|
| Interfaz (`public/`) | Cloudflare Pages | `archivoss` |
| API (`functions/api/`) | Pages Functions (worker) | `archivoss` |
| Datos (alumnos, carreras, índice de documentos) | Cloudflare D1 | `archivoss` → binding `DB` |
| Archivos PDF/imágenes | Cloudflare R2 | `archivoss` → binding `ARCHIVOS` |
| Escáner | Agente local en la PC del escáner (`escaner-local/`) | `http://localhost:3001` |

> Los documentos van en R2 porque D1 no admite archivos grandes (filas de ~2 MB máx). D1 guarda solo los datos e índices.
> Las tablas se crean solas en el primer uso (no hace falta correr `schema.sql`).

## Puesta en marcha en Cloudflare (una sola vez)

1. **D1:** Storage & Databases → D1 → *Create* → nombre `archivoss`.
2. **R2:** R2 Object Storage → *Create bucket* → nombre `archivoss`.
3. **Pages:** Workers & Pages → *Create* → Pages → *Connect to Git* → repo `ArchivoSS`.
   - Project name: `archivoss`
   - Framework preset: *None* · Build command: *(vacío)* · Build output directory: `public`
4. En el proyecto → **Settings → Bindings**:
   - D1 database: variable `DB` → `archivoss`
   - R2 bucket: variable `ARCHIVOS` → `archivoss`
5. **Settings → Variables and Secrets**: agrega `SESSION_SECRET` (tipo *Secret*, cadena larga aleatoria).
6. **Deployments → Retry deployment** para que tome bindings y secretos.
7. **Crea de inmediato la cuenta maestra:** entra a la página → *Crear cuenta* con `bd.rios23@info.uas.edu.mx`.
   Ese correo recibe automáticamente el rol de Administrador maestro.

Queda en `https://archivoss.pages.dev`. Cada `git push` a `main` vuelve a desplegar solo.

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
`*.archivoss.pages.dev` y `localhost`; para un dominio propio define la variable `ESCANER_ORIGEN=https://tu-dominio`.
La primera vez Chrome/Edge pueden pedir permiso de "dispositivos de la red local": acéptalo.

## Desarrollo local (opcional)

```bash
cp .dev.vars.ejemplo .dev.vars
npx wrangler pages dev public --d1 DB=archivoss --r2 ARCHIVOS=archivoss
```
