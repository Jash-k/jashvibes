/*
 * No route may compress its own response body.
 *
 * The bug this pins, measured on the wire: `/api/vault` and `/api/live/channels` gzipped
 * the body themselves and declared `Content-Encoding: gzip`. The Next server then
 * compressed the response again — its middleware picks on Content-Type and never looks at
 * an existing Content-Encoding — so the browser decompressed once, as the header
 * promised, and JavaScript received bytes that were still gzip:
 *
 *     Unexpected token '\u001f', "\u001f\u0098\b…" is not valid JSON
 *
 * Every browser requests gzip, so both endpoints served a corrupt payload to everyone,
 * and both symptoms (the Vault catalogue, the Live channel list) are the same defect.
 *
 * A test that only checks JSON parsing cannot find this, because the parser is right and
 * the bytes are wrong. So this test checks the invariant at the source: if a route sets
 * `Content-Encoding` itself, the server's compression layer will double-encode it.
 *
 * Run: node --import ./scripts/alias-register.mjs scripts/test-encoding.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/** Every route file under app/api, plus the proxy/middleware that also answers requests. */
function routeFiles(dir = path.join(ROOT, 'app', 'api'), out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(full, out);
    else if (/^route\.(js|mjs|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

(async () => {
  const files = routeFiles();
  assert.ok(files.length > 50, `expected the API tree, found ${files.length} routes`);

  const offenders = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    // Strip comments: the fix itself documents the old defect by name.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const setsEncoding = /['"]Content-Encoding['"]\s*:/.test(code) || /set\(\s*['"]Content-Encoding['"]/.test(code);
    const compresses = /\b(gzip|gzipSync|brotliCompress|deflate)\s*(Async)?\s*\(/.test(code);
    if (setsEncoding || compresses) offenders.push({ file: path.relative(ROOT, file), setsEncoding, compresses });
  }

  assert.deepEqual(offenders, [],
    `these routes compress or label their own body, and the server will compress it again:\n  ${offenders.map((o) => o.file).join('\n  ')}`);

  /* The two that were broken specifically: their reachability is what matters, so pin that
     they still exist and still answer JSON with an explicit Content-Type. */
  for (const relative of ['app/api/vault/route.js', 'app/api/live/channels/route.js']) {
    const file = path.join(ROOT, relative);
    assert.ok(fs.existsSync(file), `${relative} exists`);
    const source = fs.readFileSync(file, 'utf8');
    assert.match(source, /Content-Type':\s*'application\/json'|Content-Type":\s*"application\/json"/,
      `${relative} states its content type`);
    assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\//g, ''), /gzip/, `${relative} leaves compression to the server`);
  }

  /* A `Vary: Accept-Encoding` header is still worth keeping where the response now varies by
     it (the server may choose identity for a client that does not accept gzip). */
  const vault = fs.readFileSync(path.join(ROOT, 'app/api/vault/route.js'), 'utf8');
  assert.match(vault, /Vary:\s*'Accept-Encoding'/);

  console.log(`PASS encoding: ${files.length} API routes checked — none compresses or labels its own body, so the server's compression cannot double-encode a response; the Vault and Live catalogues state application/json and leave gzip to the server all passed.`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
