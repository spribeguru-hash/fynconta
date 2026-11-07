# FynConta

Dashboard local para consultar extractos bancarios en PDF de Bancolombia, Nequi y BBVA. El esquema PostgreSQL de conciliación se administra mediante migraciones SQL versionadas.

## Estructura

```text
FynConta/
├── app/                         # API FastAPI y parsers por banco
├── database/schema.sql          # Migración SQL inicial del esquema fynconta
├── database/0002_reconciliation_data.sql # Campos adicionales para conciliación
├── database/0003_user_accounts.sql # Cuentas y separación de datos por usuario
├── database/0004_accounting_engine.sql # Catálogo PUC, reglas CE/CI y comprobantes
├── database/0005_chart_account_details.sql # Metadatos PUC y marcas tributarias
├── frontend/                    # Next.js 16, React 19 y Tailwind CSS 4
│   └── src/app/                  # Dashboard y ruta proxy /api/upload
├── Plus_Jakarta_Sans/            # Archivos de la tipografía suministrada
├── static/                       # Interfaz anterior servida por FastAPI
└── render.yaml                 # Servicios web de API y dashboard
```

## Iniciar en Windows

Abre dos terminales PowerShell en `C:\Users\Gool\Desktop\FynConta`.

**Terminal 1 — API de extracción:**

```powershell
cd C:\Users\Gool\Desktop\FynConta
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**Terminal 2 — frontend Next.js:**

```powershell
cd C:\Users\Gool\Desktop\FynConta\frontend
npm install
npm run dev
```

Visita <http://127.0.0.1:3000>. FastAPI mantiene su documentación en <http://127.0.0.1:8000/docs>. El proxy de Next usa `http://127.0.0.1:8000` por defecto; se puede cambiar con `FYNCONTA_API_URL`.

La primera visita muestra el inicio de sesión. Cada persona puede crear su cuenta con correo y contraseña (mínimo 10 caracteres); no se solicita código ni enlace de verificación. Las sesiones duran 7 días y se guardan en una cookie `HttpOnly`. No existe recuperación de contraseña por correo todavía.

## Despliegue en Render

`render.yaml` define dos servicios web en Ohio: FastAPI (`fynconta-api`) y Next.js (`fynconta-dashboard`). El dashboard usa registro e inicio de sesión; la API valida un token interno. Configura estos secretos:

- API: `DATABASE_URL` (con SSL requerido) y `FYNCONTA_BACKEND_TOKEN`.
- Dashboard: el mismo `FYNCONTA_BACKEND_TOKEN`. Para firmar sesiones con una clave independiente, configura también el mismo `FYNCONTA_SESSION_SECRET` en ambos servicios; si se omite, se usa el token interno.

La API aplica las migraciones pendientes al arrancar. No se incluyen `.env` ni extractos PDF en el repositorio; `.gitignore` los excluye.

## PostgreSQL

Configura `DATABASE_URL` y `DATABASE_SSLMODE=require` en el `.env` de la raíz. Con el VPN apagado y conexión externa habilitada en Render, ejecuta desde la carpeta raíz del proyecto:

```powershell
npm run db:migrate:status
npm run db:migrate
npm run db:migrate:status
```

El comando `upgrade` aplica las migraciones pendientes de forma transaccional y las registra en `fynconta.schema_migrations`. Es seguro repetirlo. Las tablas se crean dentro del esquema aislado `fynconta`; no elimina ni modifica tablas de otros esquemas. La migración de usuarios conserva los extractos anteriores sin asignarlos a una persona automáticamente; para seguridad, quedan fuera de las cuentas nuevas hasta una asignación administrativa.

## Reglas y cuentas PUC

En `/accounting`, cada usuario puede importar su catálogo PUC desde XLSX y editar nombre, categoría, naturaleza, tesorería, marca tributaria, retención y estado; el código queda fijo para conservar referencias contables. Esta es una configuración que usan las acciones `Conciliar todo` y `Generar asientos` dentro del flujo de conciliación, no un paso separado del trabajo diario. La importación Aliaddo reconoce `Cuenta`, `Nombre`, `Naturaleza`, `Tesoreria`, `Es para impuesto?` y `Para certificado retencion?`. También se configuran terceros y el vínculo cuenta bancaria ↔ cuenta PUC. Las reglas se definen por glosa y sentido: débitos generan CE y créditos generan CI. Sólo reglas con cuenta, tercero, fecha y flujo válidos generan un asiento balanceado; los casos incompletos quedan pendientes de revisión. Los comprobantes conservan vínculo único con el movimiento bancario para evitar duplicados. Los documentos quedan registrados en FynConta; la integración con software contable externo/DIAN requiere sus APIs y credenciales autorizadas.

Para cruzar registros internos, importa un CSV con columnas `Fecha`, `Descripción` y `Valor` firmado (débitos negativos, créditos positivos), o `Fecha`, `Descripción`, `Débito` y `Crédito`. `Referencia`/`Documento` es opcional. La conciliación compara cuenta, valor y fecha (±3 días); si hay más de un candidato equivalente, lo deja pendiente para revisión manual. Los ajustes bancarios quedan como propuestas pendientes; no se contabilizan sin aprobación.

## Incluye

- Diseño responsive de ancho completo, con Plus Jakarta Sans local.
- Encabezados y rótulos de resumen propios del PDF seleccionado.
- Búsqueda, paginación, exportación CSV y Excel `.xlsx`.
- Verificación de extracción: cobertura de páginas, encabezado, resumen, conteo cuando el PDF lo informa, secuencia de saldos y cuadre con el saldo final.
- Sin base de datos no hay cruce contra contabilidad interna; por eso la app informa la conciliación contable como no configurada y no marca el extracto como “conciliado”.
- PDF de hasta 25 MB; no se guarda el archivo.

Los PDF escaneados todavía requieren OCR. Revisa los datos contra el documento original, especialmente cuando el banco cambie el diseño del extracto.

## Frontend

Instalado con Next.js 16.4.5, React 19.3, Tailwind CSS 4.3, Lucide React y ExcelJS. La versión de producción se comprueba con:

```powershell
cd C:\Users\Gool\Desktop\FynConta\frontend
npm run build
```
