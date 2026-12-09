// Runs the API server (tsx watch, dev auth) and the Vite dev server together.
// Vite proxies /api to the API, so open the Vite URL.
import { spawn } from 'node:child_process';

const apiPort = process.env.API_PORT ?? '8787';
const procs = [
  spawn('npx', ['tsx', 'watch', '--clear-screen=false', 'server/main.ts'], {
    stdio: 'inherit',
    env: { ...process.env, AUTH_MODE: 'dev', HOST: '127.0.0.1', PORT: apiPort, WEB_ROOT: '', DATA_DIR: process.env.DATA_DIR ?? '.data' },
  }),
  spawn('npx', ['vite'], { stdio: 'inherit', env: { ...process.env, API_PORT: apiPort } }),
];

const stop = () => procs.forEach((p) => p.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
procs.forEach((p) => p.on('exit', (code) => { stop(); process.exitCode = code ?? 0; }));
