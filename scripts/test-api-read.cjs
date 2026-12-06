/*
 * An HTTP failure must never reach the page as a JSON parse error.
 *
 * The bug this pins: `/vault`, `/live` and the watch funnel showed the literal text
 * `Unexpected token '<', "<html><bod…" is not valid JSON` in their error banner. That
 * is `res.json()` complaining about a gateway page — a 502, a timeout notice, a
 * maintenance splash — in the place where an API was expected. The viewer is told
 * what a JavaScript parser thinks of the first character of the HTML, which is
 * neither the problem nor anything they can act on.
 *
 * `lib/apiRead.js` is the one reader the UI uses. What is pinned here:
 *
 *   - a non-JSON body is reported as an unavailable service, in words, and the
 *     parser's complaint never reaches the message;
 *   - an error body that *is* JSON keeps the server's own sentence, which is better
 *     than anything generic;
 *   - a status worth naming (401/429/502) is named;
 *   - HTML mislabelled as application/json is still treated as HTML, and JSON
 *     mislabelled as text/plain is still read as JSON — gateways do both;
 *   - an empty body says so instead of "unexpected end of JSON input";
 *   - a cancelled request is recognisable as cancelled, so a cancelled load is not
 *     painted as a failure.
 *
 * Run: node --import ./scripts/alias-register.mjs scripts/test-api-read.cjs
 */
const assert = require('node:assert/strict');

const response = (body, { status = 200, type = 'application/json' } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? type : null) },
  text: async () => body,
  json: async () => JSON.parse(body),
});

(async () => {
  const { readApi, readJson, isAbort } = await import('../lib/apiRead.js');

  /* ── the exact bug ───────────────────────────────────────────────────────── */
  const gateway = '<html><head><title>502 Bad Gateway</title></head><body><h1>502</h1></body></html>';
  await assert.rejects(
    () => readApi(response(gateway, { status: 502, type: 'text/html' }), { what: 'The Vault catalogue' }),
    (error) => {
      assert.ok(!/Unexpected token|not valid JSON|JSON/.test(error.message),
        `the parser's complaint must not reach the viewer: "${error.message}"`);
      assert.match(error.message, /could not be reached|unavailable/i);
      assert.equal(error.status, 502);
      return true;
    },
  );

  // The same page served with a 200 and a JSON content-type — the nastiest case,
  // because the response looks successful.
  await assert.rejects(
    () => readApi(response(gateway, { status: 200 }), { what: 'The Live TV catalogue' }),
    (error) => {
      assert.ok(!/Unexpected token|not valid JSON/.test(error.message), error.message);
      assert.match(error.message, /The Live TV catalogue is unavailable/);
      assert.match(error.message, /a web page/);
      assert.equal(error.nonJson, true);
      return true;
    },
  );

  /* ── JSON that the server wrote on purpose wins ──────────────────────────── */
  const refusal = JSON.stringify({ error: 'The Vault is unavailable. Check upstream and database connectivity.' });
  await assert.rejects(
    () => readApi(response(refusal, { status: 502 })),
    (error) => {
      assert.equal(error.message, 'The Vault is unavailable. Check upstream and database connectivity.',
        'the API said why — use its words, not a generic sentence');
      return true;
    },
  );

  /* ── status codes worth naming ───────────────────────────────────────────── */
  for (const [status, pattern] of [[401, /not unlocked/i], [403, /not unlocked/i], [429, /Too many requests/i], [504, /could not be reached/i], [500, /failed on this request/i]]) {
    await assert.rejects(
      () => readApi(response('<html>nope</html>', { status, type: 'text/html' })),
      (error) => { assert.match(error.message, pattern, `status ${status} -> "${error.message}"`); return true; },
    );
  }

  /* ── mislabelled bodies are read by what they are ────────────────────────── */
  const jsonAsText = await readJson(response('{"ok":true}', { type: 'text/plain' }));
  assert.deepEqual(jsonAsText.data, { ok: true }, 'JSON labelled text/plain is still JSON');
  const htmlAsJson = await readJson(response('<html>', { type: 'application/json' }));
  assert.equal(htmlAsJson.data, null, 'HTML labelled application/json is still not JSON');

  // A server that answers 200 with a JSON `null` or an array is not an object body:
  // the API contract here is an object, and saying "empty" beats a downstream
  // `Cannot read properties of null`.
  await assert.rejects(() => readApi(response('null')), /came back empty|unavailable/i);
  const list = await readApi(response('[]'));
  assert.deepEqual(list, [], 'an array body parses (some routes answer with one)');

  /* ── nothing is silenced: a good response is returned intact ─────────────── */
  const payload = await readApi(response('{"movies":[{"id":"a"}],"count":1}'), { what: 'The Vault catalogue' });
  assert.equal(payload.movies[0].id, 'a');

  /* ── an empty body ───────────────────────────────────────────────────────── */
  await assert.rejects(
    () => readApi(response('', { status: 200 }), { what: 'The catalogue' }),
    (error) => { assert.match(error.message, /came back empty/i); assert.ok(!/JSON/.test(error.message)); return true; },
  );

  /* ── cancelled is not failed ─────────────────────────────────────────────── */
  assert.equal(isAbort(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })), true);
  assert.equal(isAbort(new DOMException('aborted', 'AbortError')), true);
  assert.equal(isAbort(new Error('The Vault catalogue is unavailable.')), false);

  console.log('PASS api read: a gateway page is reported as an unavailable service in words (never "Unexpected token"), the server\'s own JSON error is preferred, 401/429/502/504 are named, HTML-as-JSON and JSON-as-text are both read correctly, an empty body says so, and a cancelled request is distinguishable from a failed one — all passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
