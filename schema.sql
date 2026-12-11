-- Opcional: la API crea estas tablas sola la primera vez. Sirve para crearlas a mano:
-- npx wrangler d1 execute archivoss --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS carreras(id INTEGER PRIMARY KEY, nombre TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS alumnos(id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, cuenta TEXT UNIQUE,
  carrera_id INTEGER NOT NULL REFERENCES carreras(id), generacion TEXT NOT NULL, dependencia TEXT,
  estatus TEXT NOT NULL DEFAULT 'En proceso', creado TEXT);
CREATE TABLE IF NOT EXISTS documentos(id INTEGER PRIMARY KEY,
  alumno_id INTEGER NOT NULL REFERENCES alumnos(id) ON DELETE CASCADE, tipo TEXT NOT NULL, ruta TEXT NOT NULL,
  original TEXT, bytes INTEGER, fecha TEXT);
CREATE INDEX IF NOT EXISTS idx_alumnos_filtro ON alumnos(carrera_id, generacion);
CREATE INDEX IF NOT EXISTS idx_docs_alumno ON documentos(alumno_id);
