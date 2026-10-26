/**
 * PM2: keeps the app and the worker running on the Windows VPS, restarts them
 * when they crash, and keeps their logs (C:\Users\<user>\.pm2\logs).
 *
 *   pm2 start deploy\windows\ecosystem.config.cjs     first start
 *   pm2 reload deploy\windows\ecosystem.config.cjs    after an update (deploy\windows\update.ps1)
 *   pm2 status | pm2 logs worker | pm2 restart worker
 *
 * Both run in the signed-in Windows session (not as services): the worker and
 * the sign-in buttons open Chrome windows for Flow / ChatGPT, which a Windows
 * service (session 0) cannot show. deploy\windows\setup.ps1 starts PM2 at log-on.
 *
 * Settings come from .env.local in the project folder (Next reads it in
 * production too; the worker is given it with --env-file).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- PM2 loads this file as CommonJS
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

module.exports = {
  apps: [
    {
      name: 'web',
      cwd: root,
      script: path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'),
      // Only this computer: Caddy in front takes the internet (HTTPS) and sets the caller's real address.
      args: 'start -p 3000 -H 127.0.0.1',
      interpreter: 'node',
      env: { NODE_ENV: 'production' },
      autorestart: true,
      max_restarts: 20,
      restart_delay: 3000,
      kill_timeout: 10000,
      time: true,
    },
    {
      name: 'worker',
      cwd: root,
      // tsx directly (not through npm), so stopping PM2 stops the real process and no old worker is left running.
      script: path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      args: '--env-file=.env.local scripts/worker.ts',
      interpreter: 'node',
      env: { NODE_ENV: 'production' },
      autorestart: true,
      max_restarts: 20,
      restart_delay: 5000,
      kill_timeout: 15000,
      treekill: true,
      time: true,
    },
  ],
};
