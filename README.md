# Voice Reader

Aplicación web para subir documentos (PDF o texto plano) y escucharlos en voz alta,
generados con [edge-tts](https://github.com/rany2/edge-tts) (el motor de voces de
Microsoft Edge Read Aloud).

## Qué hace

- Sube un PDF o un `.txt` (arrastrando o seleccionando el archivo) y extrae su texto.
- El texto se trocea por párrafos/frases y se sintetiza **en paralelo** (varios
  fragmentos a la vez), no de golpe todo el documento, para que documentos largos
  no tarden una eternidad ni se queden "pillados" sin feedback.
- Reproducción tipo playlist: en cuanto el primer fragmento está listo, empieza a
  sonar sin esperar a que termine el resto. Barra de progreso con el estado real.
- **Subtítulos**: se resalta la frase que se está leyendo en cada momento,
  sincronizada con el audio (usa los timestamps que manda edge-tts por frase).
- **Tabla de contenidos automática**: detecta títulos/encabezados del documento y
  genera un índice navegable — se resalta la sección actual y se puede saltar a
  cualquier entrada con un clic.
- Controles para ir al fragmento anterior/siguiente, selector de voz (voces en
  español) y control de velocidad de lectura.

## Arquitectura

- **`backend/`** — FastAPI (Python, gestionado con [uv](https://docs.astral.sh/uv/)).
  Extrae texto de PDFs (`pypdf`), trocea el documento, y genera el audio con
  `edge-tts` mediante un modelo de "jobs" en memoria: cada fragmento se sintetiza
  en background con concurrencia limitada, y el frontend consulta el estado por
  polling.
- **`frontend/`** — Vite + React + TypeScript. Sube el archivo, muestra el texto
  extraído (editable), pide un job de síntesis y reproduce los fragmentos según
  van estando listos.

## Requisitos

- [uv](https://docs.astral.sh/uv/) (gestiona Python y las dependencias del backend)
- [pnpm](https://pnpm.io/) (gestiona las dependencias del frontend)

No hace falta instalar Python ni Node a mano: `uv` y `pnpm` se encargan.

## Arrancar en desarrollo

Un solo comando arranca backend y frontend juntos:

```bash
./dev.sh
```

La primera vez instala las dependencias del frontend si hace falta (`uv` hace
lo propio con el backend automáticamente). Abre <http://localhost:5173>.

Ctrl+C para parar ambos procesos limpiamente.

### Arrancar por separado (opcional)

```bash
# Backend (http://localhost:8123)
cd backend && uv run uvicorn app.main:app --reload --port 8123

# Frontend (http://localhost:5173)
cd frontend && pnpm dev
```

El frontend usa un proxy de Vite (`vite.config.ts`) para redirigir `/api/*` al
backend en el puerto 8123, así que en desarrollo solo necesitas abrir el puerto
del frontend.

## Notas

- Todo corre en local; el único servicio externo es el propio edge-tts (que habla
  con los servidores de Microsoft para generar el audio).
- Los "jobs" de síntesis se guardan en memoria del proceso del backend — al
  reiniciarlo se pierden, no hay persistencia en disco ni base de datos. Pensado
  para uso personal en local, no para producción multiusuario.
