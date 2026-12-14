# Wick collaboration relay

The editor is a static web app, so collaboration needs a separately hosted Node.js WebSocket relay. This relay replaces PeerJS and keeps room state in memory; no Supabase or other database is used. Rooms disappear when the server restarts, and the room creator must stay connected.

## Run locally

Install the relay's small, separate dependency set, then start it from the repository root:

```sh
npm install --prefix server
npm run collaboration-server
```

The editor defaults to `wss://wick-editor-1.onrender.com/collaboration`. To use the local relay instead, set `REACT_APP_COLLABORATION_SERVER_URL=ws://localhost:3001/collaboration` before running `npm start`.

## Deploy

Deploy the `server/` directory as a Node.js service (Node 18 or newer) with WebSocket support and expose its HTTP port. Put TLS in front of it so the public endpoint uses `wss://`, then build the editor with:

```sh
REACT_APP_COLLABORATION_SERVER_URL=wss://your-host.example/collaboration npm run build
```

The server reads `PORT` (or `COLLABORATION_PORT`) and binds to `0.0.0.0`. `GET /healthz` provides a health check. Set `COLLABORATION_ALLOWED_ORIGINS` to a comma-separated list of editor origins to restrict browser connections. If omitted, the relay accepts WebSocket upgrades from any origin; use an allowlist for a public deployment.

The editor defaults to the Render relay URL above. Set `REACT_APP_COLLABORATION_SERVER_URL` at build time only if you host a different relay. The relay holds rooms only in process memory, limits rooms to five animators, and requires the shared room password. Use a strong password and deploy only behind TLS.

## Test

```sh
npm run test:collaboration
```
