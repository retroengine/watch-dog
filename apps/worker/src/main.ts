const roles = (process.env.WORKER_ROLES ?? 'engine,notifier,jobs').split(',').map((r) => r.trim());
console.log(`worker starting roles: ${roles.join(', ')}`);

// Keeps the process alive until the real loops exist (M5 onward).
const timer = setInterval(() => {}, 60_000);

function stop(signal: string) {
  console.log(`received ${signal}, shutting down`);
  // Nothing else holds the event loop open, so clearing the timer lets the process exit.
  clearInterval(timer);
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
