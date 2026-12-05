const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');

// Next's standalone server does not read .env files, yet `npm start` is the
// documented way to run this app after `cp .env.example .env.local`. Load that
// file here so the quick start works. A variable the environment already sets
// always wins, so a host that injects its own configuration is unaffected.
const envFile = path.join(root, '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^(['"])([\s\S]*)\1$/, '$2');
  }
}

process.env.PORT ||= '7860';
process.env.HOSTNAME = '0.0.0.0';
process.env.NODE_ENV = 'production';
const standalone = path.join(root, '.next/standalone');
if (fs.existsSync(path.join(standalone, 'server.js'))) {
  // Next standalone does not copy these assets automatically for a Node-service launch.
  for (const [from, to] of [['public', 'public'], ['.next/static', '.next/static']]) {
    const source = path.join(root, from);
    if (fs.existsSync(source)) fs.cpSync(source, path.join(standalone, to), { recursive: true, force: true });
  }
  require(path.join(standalone, 'server.js'));
} else {
  const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '-H', '0.0.0.0', '-p', process.env.PORT], { cwd: root, env: process.env, stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => process.exit(code || 0));
}
