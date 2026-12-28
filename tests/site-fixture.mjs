// Serve the real page with an explicitly local-only test API and matching CSP.
// Never let a synthetic browser harness contact the configured production API.
import assert from 'node:assert/strict';

export function localPage(html, apiOrigin = '') {
  assert(!apiOrigin || /^http:\/\/127\.0\.0\.1:\d+$/.test(apiOrigin));
  const meta = [...html.matchAll(/<meta name="cratetrail-api" content="([^"]*)">/g)];
  const csp = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  assert.equal(meta.length, 1, 'one API configuration');
  assert.equal(csp.length, 1, 'one production CSP');
  const connect = csp[0][1].split(';').map(d => d.trim()).filter(d => d.startsWith('connect-src '));
  assert.deepEqual(connect, ["connect-src 'self'" + (meta[0][1] ? ' ' + meta[0][1] : '')]);
  const policy = csp[0][1].replace(connect[0], "connect-src 'self'" + (apiOrigin ? ' ' + apiOrigin : ''));
  return html.replace(meta[0][0], '<meta name="cratetrail-api" content="' + apiOrigin + '">')
    .replace(csp[0][0], '<meta http-equiv="Content-Security-Policy" content="' + policy + '">');
}
