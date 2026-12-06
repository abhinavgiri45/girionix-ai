import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'fs'
import path from 'path'
import {
  executeOpenRouterChat,
  getOpenRouterPoolStatus,
  fetchOpenRouterModels,
  sanitizeErrorText
} from './shared/openrouterEngine.js'

// Custom robust file downloader middleware plugin
const downloadsMiddlewarePlugin = () => ({
  name: 'downloads-middleware-plugin',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = req.url || '';
      if (url.includes('/downloads/')) {
        let cleanFileName = decodeURIComponent(url.replace('/downloads/', '').split('?')[0]);
        const aliasMap = {
          'Girionix_AI_Titan_Setup.exe': 'Girionix_AI_Setup.exe',
          'Girionix_AI_Titan_Lite_Setup.exe': 'Girionix_AI_Setup.exe',
          'Girionix_AI_Titan_Linux.AppImage': 'Girionix_AI_Linux.AppImage',
          'Girionix_AI_Titan_Lite_Linux.AppImage': 'Girionix_AI_Linux.AppImage',
          'Girionix_AI_Titan.apk': 'Girionix_AI.apk',
          'Girionix_AI_Titan_Lite.apk': 'Girionix_AI.apk',
          'Girionix_AI_Titan_macOS.dmg': 'Girionix_AI_macOS.dmg',
          'Girionix_AI_Titan_Lite_macOS.dmg': 'Girionix_AI_macOS.dmg',
          'Girionix_AI_macOS.zip': 'Girionix_AI_macOS.dmg',
          'Girionix_AI_Titan_iOS.mobileconfig': 'Girionix_AI_iOS.mobileconfig',
          'Girionix_AI_Titan_Lite_iOS.mobileconfig': 'Girionix_AI_iOS.mobileconfig'
        };
        if (aliasMap[cleanFileName]) {
          cleanFileName = aliasMap[cleanFileName];
        }
        const filePath = path.join(process.cwd(), 'public', 'downloads', cleanFileName);

        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const stat = fs.statSync(filePath);
          const range = req.headers.range;

          res.setHeader('Content-Disposition', `attachment; filename="${cleanFileName}"`);
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'no-cache');

          // Determine MIME type
          if (cleanFileName.endsWith('.exe')) res.setHeader('Content-Type', 'application/vnd.microsoft.portable-executable');
          else if (cleanFileName.endsWith('.apk')) res.setHeader('Content-Type', 'application/vnd.android.package-archive');
          else if (cleanFileName.endsWith('.dmg')) res.setHeader('Content-Type', 'application/x-apple-diskimage');
          else if (cleanFileName.endsWith('.AppImage')) res.setHeader('Content-Type', 'application/x-executable');
          else if (cleanFileName.endsWith('.mobileconfig')) res.setHeader('Content-Type', 'application/x-apple-aspen-config');
          else res.setHeader('Content-Type', 'application/octet-stream');

          if (range) {
            const parts = range.replace(/bytes=/, "").split("-");
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
            const chunksize = (end - start) + 1;
            const fileStream = fs.createReadStream(filePath, { start, end });

            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Content-Length': chunksize,
            });
            fileStream.pipe(res);
            return;
          } else {
            res.setHeader('Content-Length', stat.size);
            res.writeHead(200);
            fs.createReadStream(filePath).pipe(res);
            return;
          }
        }
      }
      next();
    });
  }
});

// Server-side OpenRouter middleware for local Vite dev (`npm run dev`).
// Reads .env strictly on the Node.js server side and mirrors Cloudflare Pages Functions.
const openrouterDevApiPlugin = (serverEnv) => ({
  name: 'openrouter-dev-api-plugin',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const rawUrl = req.url || '';
      const pathname = rawUrl.split('?')[0];

      if (pathname === '/api/openrouter/status') {
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message: 'Method not allowed' } }));
          return;
        }
        try {
          const url = new URL(rawUrl, 'http://localhost');
          const verify = url.searchParams.get('verify') === 'true';
          const status = await getOpenRouterPoolStatus({ env: serverEnv, verify });
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(status));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: sanitizeErrorText(err?.message || 'Status error') }));
        }
        return;
      }

      if (pathname === '/api/openrouter/models') {
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message: 'Method not allowed' } }));
          return;
        }
        try {
          const result = await fetchOpenRouterModels({ env: serverEnv });
          res.statusCode = result.status;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(result.data));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message: sanitizeErrorText(err?.message || 'Model fetch error') } }));
        }
        return;
      }

      if (pathname === '/api/openrouter/chat') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message: 'Method not allowed' } }));
          return;
        }

        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', async () => {
          let payload;
          try {
            payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (_) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: { message: 'Invalid JSON body', category: 'invalid_request', httpStatus: 400 } }));
            return;
          }

          const abortCtrl = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) {
              abortCtrl.abort();
            }
          });

          try {
            const result = await executeOpenRouterChat({
              env: serverEnv,
              payload,
              signal: abortCtrl.signal,
              referer: req.headers.origin || req.headers.referer || 'http://localhost:3000'
            });

            if (!result.ok) {
              res.statusCode = result.status;
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Cache-Control', 'no-store');
              for (const [k, v] of Object.entries(result.headers || {})) {
                if (v) res.setHeader(k, v);
              }
              res.end(JSON.stringify(result.body));
              return;
            }

            if (result.isStream) {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
              res.setHeader('Cache-Control', 'no-cache, no-transform');
              res.setHeader('Connection', 'keep-alive');
              for (const [k, v] of Object.entries(result.headers || {})) {
                if (v) res.setHeader(k, v);
              }
              const reader = result.stream.getReader();
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (res.writableEnded || abortCtrl.signal.aborted) break;
                  res.write(Buffer.from(value));
                }
              } finally {
                try { reader.releaseLock(); } catch (_) {}
                if (!res.writableEnded) res.end();
              }
              return;
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            for (const [k, v] of Object.entries(result.headers || {})) {
              if (v) res.setHeader(k, v);
            }
            res.end(JSON.stringify(result.body));
          } catch (err) {
            if (abortCtrl.signal.aborted || err?.name === 'AbortError') {
              if (!res.writableEnded) res.end();
              return;
            }
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              error: {
                message: sanitizeErrorText(err?.message || 'Internal dev server error'),
                category: 'internal_error',
                httpStatus: 500
              }
            }));
          }
        });
        return;
      }

      next();
    });
  }
});

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  const geminiKey = env.VITE_GEMINI_API_KEY || env.GEMINI_API_KEY || env.VITE_GOOGLE_API_KEY || env.GOOGLE_API_KEY || '';
  const replicateToken = env.VITE_REPLICATE_API_TOKEN || env.REPLICATE_API_TOKEN || env.VITE_REPLICATE_TOKEN || env.REPLICATE_TOKEN || env.REPLICATE_API_KEY || '';
  const groqKey = env.VITE_GROQ_API_KEY || env.GROQ_API_KEY || env.VITE_GROQ_KEY || env.GROQ_KEY || '';
  const deepseekKey = env.VITE_DEEPSEEK_API_KEY || env.DEEPSEEK_API_KEY || '';
  const openaiKey = env.VITE_OPENAI_API_KEY || env.OPENAI_API_KEY || '';
  const anthropicKey = env.VITE_ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY || '';

  return {
    plugins: [react(), downloadsMiddlewarePlugin(), openrouterDevApiPlugin(env)],
    envPrefix: ['VITE_', 'GEMINI_', 'GOOGLE_', 'REPLICATE_', 'GROQ_', 'DEEPSEEK_', 'OPENAI_', 'ANTHROPIC_'],
    define: {
      'process.env.VITE_GEMINI_API_KEY': JSON.stringify(geminiKey),
      'process.env.GEMINI_API_KEY': JSON.stringify(geminiKey),
      'process.env.VITE_GOOGLE_API_KEY': JSON.stringify(geminiKey),
      'process.env.GOOGLE_API_KEY': JSON.stringify(geminiKey),
      'process.env.VITE_REPLICATE_API_TOKEN': JSON.stringify(replicateToken),
      'process.env.REPLICATE_API_TOKEN': JSON.stringify(replicateToken),
      'process.env.VITE_GROQ_API_KEY': JSON.stringify(groqKey),
      'process.env.GROQ_API_KEY': JSON.stringify(groqKey),
      'process.env.VITE_DEEPSEEK_API_KEY': JSON.stringify(deepseekKey),
      'process.env.DEEPSEEK_API_KEY': JSON.stringify(deepseekKey),
      'process.env.VITE_OPENAI_API_KEY': JSON.stringify(openaiKey),
      'process.env.OPENAI_API_KEY': JSON.stringify(openaiKey),
      'process.env.VITE_ANTHROPIC_API_KEY': JSON.stringify(anthropicKey),
      'process.env.ANTHROPIC_API_KEY': JSON.stringify(anthropicKey),
    },
    build: {
      emptyOutDir: false,
      chunkSizeWarningLimit: 2500
    },
    server: {
      port: 3000,
      open: false,
      watch: {
        ignored: ['**/public/downloads/**', '**/dist/**', '**/*.TMP']
      },
      proxy: {
        '/api/replicate': {
          target: 'https://api.replicate.com/v1',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/replicate/, ''),
          headers: {
            'Origin': 'https://api.replicate.com'
          }
        }
      }
    }
  };
})
