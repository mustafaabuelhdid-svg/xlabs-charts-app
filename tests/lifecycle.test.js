'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const start = (dir, port) => { const p = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), DATA_DIR: dir, ADMIN_EMAIL: 'a@test.local', ADMIN_PASSWORD: 'Testpass123' }, stdio: ['ignore', 'pipe', 'pipe'] }); p.log = ''; p.stdout.on('data', (d) => (p.log += d)); p.stderr.on('data', (d) => (p.log += d)); return p; };
const up = async (port) => { for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://localhost:${port}/healthz`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 200)); } throw new Error('server did not start'); };
const exited = (p) => new Promise((r) => p.on('exit', (code) => r(code)));

test('SIGTERM shuts down cleanly (exit 0) and a restart on the same DB logs no schema errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xl-life-')); const port = 4800 + Math.floor(Math.random() * 150);
  try {
    const a = start(dir, port); await up(port); a.kill('SIGTERM'); assert.equal(await exited(a), 0); assert.match(a.log, /shutting down/);
    const b = start(dir, port); await up(port); b.kill('SIGTERM'); await exited(b);
    assert.doesNotMatch(b.log, /schema change failed|Error/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a forged first x-forwarded-for entry does not dodge the login rate limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xl-rl-')); const port = 4950 + Math.floor(Math.random() * 100); const s = start(dir, port);
  try {
    await up(port); let last = 0;
    for (let i = 0; i < 14; i++) { const r = await fetch(`http://localhost:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `9.9.9.${i}, 5.5.5.5` }, body: JSON.stringify({ email: 'n@test.local', password: 'wrongwrong1' }) }); last = r.status; }
    assert.equal(last, 429);
  } finally { s.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});
