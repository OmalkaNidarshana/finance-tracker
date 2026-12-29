// Starts the real server on a throwaway database.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');

const root = path.join(__dirname, '..');
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'anovex-test-'));

async function start(port, dir = tempDir(), env = {}) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: 'test', SESSION_SECRET: 'test', ADMIN_USERNAME: 'admin', APP_PASSWORD_HASH: bcrypt.hashSync('admin-pass', 4), ...env },
    stdio: 'pipe'
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://localhost:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(`${base}/api/me`); break; } catch (e) {
      if (i > 100 || child.exitCode !== null) throw new Error(`Server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  // A signed-in client: call(method, path, body) -> { status, data }
  async function login(username, password) {
    let cookie = '';
    const call = async (method, url, body, type = 'application/json') => {
      const res = await fetch(base + url, { method, headers: { 'Content-Type': type, cookie }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const raw = await res.text();
      let data; try { data = JSON.parse(raw); } catch (e) { data = raw; }
      return { status: res.status, data };
    };
    await call('POST', '/api/login', { username, password });
    return call;
  }
  const stop = () => new Promise((r) => { child.once('exit', r); child.kill(); });
  return { login, stop, base };
}

module.exports = { start, tempDir };
