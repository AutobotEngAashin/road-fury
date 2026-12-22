# Deploying Road Fury (Live Production Setup)

Road Fury is deployed using a **100% Free-Tier, Zero-Cold-Start** global architecture:

1. **Real-Time WebSocket Multiplayer (`worker/index.ts`) -> Cloudflare Workers + SQLite Durable Objects**
   - Live Edge URL: `https://road-fury-mp.autobotengaashin.workers.dev`
   - Health Endpoint: `https://road-fury-mp.autobotengaashin.workers.dev/health`
   - WebSocket Endpoint: `wss://road-fury-mp.autobotengaashin.workers.dev/ws`
   - Uses per-room `GameRoom` SQLite Durable Objects with the **WebSocket Hibernation API** (milliseconds wake, zero 15-minute sleep delays, automatic zero-cost `ping`/`pong` keepalive) plus a lightweight `Matchmaker` DO for Quick Match.

2. **3D Game Frontend (`dist/`) -> GitHub Pages (with Cloudflare Pages / Custom Domain Ready)**
   - Live Game URL: `https://autobotengaashin.github.io/road-fury/`
   - Deployed from the `gh-pages` branch (re-publish anytime by building `dist/` and pushing to `gh-pages`, or connect the repo to Cloudflare Pages below for automatic push-to-deploy).
   - Connects automatically to `wss://road-fury-mp.autobotengaashin.workers.dev/ws` (or `ws://localhost:8080` during local dev).

---

## Optional: Connect a Custom Domain on Cloudflare Pages Anytime

When you buy or attach a custom domain (e.g. `roadfury.yourdomain.com`):

1. Open [dash.cloudflare.com](https://dash.cloudflare.com) -> **Workers & Pages** -> **Create** -> **Pages** -> **Connect to Git** -> select `AutobotEngAashin/road-fury`.
2. Build command: `npm run build` · Output directory: `dist` · Env var: `VITE_WS_URL=wss://road-fury-mp.autobotengaashin.workers.dev/ws`.
3. Attach your custom domain under **Custom domains** (Cloudflare provisions free SSL automatically, and `public/_headers` enables 1-year immutable caching for all 3D `.glb`, `.hdr`, and PBR assets).

## Optional Fallback: Docker / Render Node WebSocket Server

If you ever want to self-host the Node `ws` server (`server/index.ts`) separately, `Dockerfile` and `render.yaml` are included and ready out of the box.
