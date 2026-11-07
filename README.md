# FynConta

Panel web para iniciar sesión y extraer datos de extractos PDF de Bancolombia, Nequi y BBVA. Conserva el historial de extracciones por usuario y permite consultar y exportar los movimientos en CSV o Excel.

## Componentes

- `frontend/`: panel web Next.js, registro, inicio de sesión e historial de extractos.
- `app/`: API FastAPI, autenticación, extracción PDF y acceso a PostgreSQL.
- `app/parsers.py`: lectores de extractos por banco.
- `database/`: migraciones PostgreSQL versionadas.
- `render.yaml`: despliegue del panel y la API en Render.

Después de extraer un PDF, la aplicación propone cuentas PUC y terceros para los movimientos. Puedes ajustar la cuenta, el tercero y el estado de cada movimiento, volver a clasificar el extracto o marcar todos sus movimientos como conciliados. “Conciliar todo” marca el estado de revisión; no cruza el extracto con un libro contable externo. La exportación genera comprobantes de doble partida en XLSX para Aliaddo, Siigo, World Office, Helisa o una plantilla universal, además de la descarga directa de los movimientos.

## Iniciar en Windows

Configura en el `.env` de la raíz `DATABASE_URL`, `DATABASE_SSLMODE=require`, `FYNCONTA_BACKEND_TOKEN` y `FYNCONTA_SESSION_SECRET`. El token y el secreto de sesión deben coincidir con los usados por el panel. Si no defines `FYNCONTA_SESSION_SECRET`, se utiliza el token interno para firmar sesiones.

Abre dos terminales PowerShell en `C:\Users\Gool\Desktop\FynConta`.

**Terminal 1 — API:**

```powershell
cd C:\Users\Gool\Desktop\FynConta
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**Terminal 2 — panel:**

```powershell
cd C:\Users\Gool\Desktop\FynConta\frontend
npm install
npm run dev
```

Visita <http://127.0.0.1:3000>. La API expone su documentación en <http://127.0.0.1:8000/docs>. El proxy usa `http://127.0.0.1:8000` de forma predeterminada; se puede cambiar con `FYNCONTA_API_URL`.

La primera visita muestra el inicio de sesión. Cada persona puede crear una cuenta con correo y contraseña de al menos 10 caracteres. Las sesiones duran 7 días y se guardan en una cookie `HttpOnly`. No hay verificación ni recuperación de contraseña por correo.

## Base de datos

Configura `DATABASE_URL` y `DATABASE_SSLMODE=require` en el `.env` de la raíz. Desde esa carpeta puedes consultar y aplicar migraciones:

```powershell
npm run db:migrate:status
npm run db:migrate
npm run db:migrate:status
```

Las tablas de usuarios y extractos guardados están dentro del esquema PostgreSQL `fynconta`. El PDF original no se conserva: se guarda el resultado extraído y una huella para detectar el mismo archivo. Los extractos antiguos sin propietario siguen fuera de las cuentas nuevas hasta que se asignen administrativamente.

## Extracción

- Admite archivos PDF de hasta 25 MB de Bancolombia, Nequi y BBVA.
- Muestra titular, cuenta, período, resumen y movimientos detectados.
- Revisa encabezado, cobertura de páginas, conteos, totales y secuencia de saldos cuando el extracto aporta esos datos.
- Sugiere cuentas PUC y terceros, y permite corregirlos y revisar el estado de cada movimiento.
- Permite buscar y paginar movimientos, marcar todo el extracto como conciliado, y exportar los asientos en XLSX para Aliaddo, Siigo, World Office, Helisa o formato universal. Los movimientos sin cuenta PUC o importe se muestran como excluidos antes de exportar.
- Puedes descargar también los datos extraídos en CSV o XLSX sin plantilla contable.
- Los PDF escaneados requieren OCR, que todavía no está integrado. Verifica los resultados contra el documento original, especialmente cuando el banco cambie el formato.

La interfaz usa Next.js 16, React 19, Tailwind CSS 4, ExcelJS y Plus Jakarta Sans local. La API usa FastAPI, PyMuPDF y PostgreSQL.
