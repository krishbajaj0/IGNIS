# Ignis

Ignis is a collaborative code editor split into two independent npm applications:

Code execution runs inside disposable Docker containers via `POST /api/terminal/execute` (never on the API host). Docker Desktop must be installed and running for the Run button to execute programs; if Docker is missing or stopped, the backend returns HTTP `503` (`RUNNER_UNAVAILABLE`).

### One-Time Docker Image Pulls (Windows)

```powershell
docker pull node:20-alpine
docker pull node:22-alpine
docker pull python:3.12-alpine
docker pull eclipse-temurin:21-jdk-alpine
docker pull gcc:14
docker pull golang:1.23-alpine
docker pull alpine:3.20
```

- `frontend/` — React + TypeScript + Vite client (port `5173` in development)
- `backend/` — Express + Socket.IO + Mongoose API and WebSocket server (port `4000` by default)

## Prerequisites

- Node.js (with npm)
- MongoDB (local or remote URI for `MONGODB_URI`)

## Environment Setup

Copy `backend/.env.example` to `backend/.env` and fill in your values:

- `MONGODB_URI` — MongoDB connection string
- `JWT_SECRET` — secret used to sign and verify JWT tokens
- `PORT` — backend server port (defaults to `4000`)
- `CLIENT_ORIGIN` — allowed frontend origin (defaults to `http://localhost:5173`)

Do not place secrets in `VITE_*` variables. The backend loads `backend/.env` automatically whether started from `backend/` or via a root convenience script.

## Install Dependencies

Each app has its own `package.json` and `package-lock.json` and can be installed independently:

```bash
# Backend
cd backend
npm ci

# Frontend
cd frontend
npm ci
```

Or from the repository root:

```bash
npm run install:all
```

## Run Locally (Two Terminals)

**Terminal 1 — Backend (port 4000):**

```bash
cd backend
npm run dev
```

**Terminal 2 — Frontend (port 5173):**

```bash
cd frontend
npm run dev
```

Open `http://localhost:5173`. In development, Vite proxies `/api` and `/socket.io` (including WebSocket upgrades) to `http://localhost:4000`.

### Root Convenience Scripts

- `npm run dev:backend` / `npm run server:dev` — start backend with watch mode
- `npm run server` — start backend (`node server.js`)
- `npm run dev` / `npm run dev:frontend` — start Vite dev server
- `npm run build` — build `frontend/` into `frontend/dist/`
- `npm run typecheck` — run `tsc -p tsconfig.app.json --noEmit` in `frontend/`
- `npm run lint` — run ESLint in `frontend/`
- `npm run test` — run Vitest in `frontend/`

## Production Notes

The Vite dev proxy only applies during local development (`npm run dev`). In production, serve the built `frontend/dist/` static assets behind a **same-origin reverse proxy** (for example Nginx, Caddy, or a load balancer) that routes:

- `/api/*` → backend server (`http://127.0.0.1:4000`)
- `/socket.io/*` → backend server with WebSocket upgrade headers (`Upgrade` / `Connection`)
- all other routes → `index.html` (SPA fallback)
