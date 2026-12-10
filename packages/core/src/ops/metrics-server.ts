import { createServer, type Server } from 'node:http';

/** What a prom-client Registry offers; core doesn't depend on prom-client itself. */
export type MetricsSource = { contentType: string; metrics(): Promise<string> };

/**
 * Serves GET /metrics on its own port (section M11 step 2): 9464 for the API, 9465 for the worker. That
 * port is never published by Compose or routed by Caddy; only Prometheus on the internal network reads it.
 */
export function serveMetrics(source: MetricsSource, port: number, host: string): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    source.metrics().then(
      (body) => res.writeHead(200, { 'Content-Type': source.contentType }).end(body),
      () => res.writeHead(500).end(),
    );
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
