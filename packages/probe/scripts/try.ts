// Probe a URL from the terminal: pnpm --filter @watchdog/probe try <url> [--allow-private]
// Compare with: curl -s -o /dev/null -w 'dns %{time_namelookup} connect %{time_connect} ...' <url>
import { SAFE_TARGET_POLICY } from '@watchdog/core';
import { createProbeDeps, probeHttp } from '../src/index';

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--'));
if (!url) {
  console.error('usage: pnpm --filter @watchdog/probe try <url> [--allow-private]');
  process.exit(2);
}
const allowPrivate = args.includes('--allow-private');
const deps = createProbeDeps({
  policy: { ...SAFE_TARGET_POLICY, allowPrivateTargets: allowPrivate, allowAnyPort: allowPrivate },
  userAgent: 'WatchdogBot/1.0 (try script)',
  nodeEnv: process.env.NODE_ENV,
});

const result = await probeHttp({ url, method: 'GET', timeoutMs: 10_000, followRedirects: true, maxRedirects: 5 }, deps);
const round = (o: object) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 10) / 10 : v]));

if (result.ok) {
  const { statusCode, httpVersion, finalUrl, remoteAddress, timings, tls, redirects, body } = result;
  const summary = { bytes: body.bytes.length, truncated: body.truncated, wireBytes: body.wireBytes };
  const out = {
    ok: true,
    statusCode,
    httpVersion,
    finalUrl,
    remoteAddress,
    timings: round(timings),
    tls,
    redirects,
    body: summary,
  };
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(JSON.stringify({ ...result, timings: round(result.timings) }, null, 2));
}
