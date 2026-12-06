/**
 * Reading an API response.
 *
 * A `fetch()` that lands on an error is not a JSON endpoint. A gateway timeout,
 * a platform 502, a maintenance page, a proxy that answered with HTML because the
 * upstream was slow — all of those are *text*, and `res.json()` on any of them
 * throws `SyntaxError: Unexpected token '<', "<html>…" is not valid JSON`. That
 * message is then what the page has to show, because there is nothing else to
 * show: it describes the parser, not the problem.
 *
 * So parsing is separated from judging:
 *
 *   - `readJson` never throws for a non-JSON body. It returns `{ data, text, type }`
 *     and the caller decides.
 *   - `readApi` is what a UI should call. It returns the body when the response is
 *     a successful JSON one, and otherwise throws an error written for a person:
 *     "The server did not answer in time", "…answered 502", "…did not answer with
 *     JSON". It also absorbs an aborted request into the same shape, because a
 *     cancelled load and a failed one both mean "no data", and only one of them
 *     deserves an apology on screen.
 *
 * Nothing here silences a failure. The point is that the sentence the viewer reads
 * describes what happened instead of leaking a parser's complaint.
 */

/** A response body read as JSON when it is JSON, and as text when it is not. */
export async function readJson(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return { data: null, text: '', type: '', empty: true };
  }
  const type = response.headers?.get?.('content-type') || '';
  if (!text.trim()) return { data: null, text: '', type, empty: true };
  // Content-Type is a hint, not a promise: some gateways send JSON as text/plain,
  // and some send an HTML error page labelled application/json. Look at the body
  // first character, then parse, and believe the parse.
  const looksJson = /^\s*[[{]/.test(text);
  if (!looksJson && !/json/i.test(type)) return { data: null, text, type, empty: false };
  try {
    return { data: JSON.parse(text), text, type, empty: false };
  } catch {
    return { data: null, text, type, empty: false };
  }
}

/** A sentence for a status code that is worth naming. */
export function describeStatus(status) {
  if (status === 401 || status === 403) return 'This session is not unlocked any more — sign in again.';
  if (status === 404) return 'That item is not in the catalogue any more.';
  if (status === 429) return 'Too many requests — wait a moment and try again.';
  if (status === 502 || status === 503 || status === 504) return `The server could not be reached right now (${status}). Try again in a moment.`;
  if (status >= 500) return `The server failed on this request (${status}). Try again in a moment.`;
  return '';
}

/**
 * The body of a successful JSON API response, or an error a person can read.
 *
 * `what` names the thing being loaded, for the message: `readApi(res, { what: 'the
 * Vault catalogue' })` → "The Vault catalogue is unavailable right now (502)."
 */
export async function readApi(response, { what = 'The data' } = {}) {
  const { data, empty, text } = await readJson(response);
  if (response.ok && data !== null && typeof data === 'object') return data;
  // An error body that *is* JSON is the most useful thing available: the API said
  // why. Use its words.
  const message = (data && typeof data === 'object' && (data.error || data.message)) || '';
  if (message) throw Object.assign(new Error(String(message)), { status: response.status, data });
  const named = describeStatus(response.status);
  if (named) throw Object.assign(new Error(named), { status: response.status });
  if (empty) throw Object.assign(new Error(`${what} came back empty. Try again.`), { status: response.status });
  // Not JSON, not an error status: something answered in the place of the API —
  // a login page, a gateway notice, a cached fragment. Say so, and never echo the
  // parser's complaint about the first character of that HTML.
  const kind = /html/i.test(text.slice(0, 200)) || /^\s*</.test(text) ? 'a web page' : 'an unexpected format';
  throw Object.assign(new Error(`${what} is unavailable right now — the server answered with ${kind} instead of data.`), { status: response.status, nonJson: true });
}

/** True when an error means "the load was cancelled", not "the load failed". */
export function isAbort(error) {
  return error?.name === 'AbortError' || error?.code === 20 || /aborted|abort/i.test(error?.message || '');
}
