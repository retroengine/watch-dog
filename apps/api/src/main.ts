import { createApp } from './app';

const port = 3000;
const server = createApp().listen(port, () => console.log(`api listening on :${port}`));

function stop(signal: string) {
  console.log(`received ${signal}, shutting down`);
  // Stop accepting connections; the process exits once in-flight requests finish.
  server.close();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
