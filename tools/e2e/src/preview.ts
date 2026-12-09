import { MAILPIT_URL, MOCK_URL, WEB_URL } from './config';
import { startStack } from './stack';

// pnpm --filter @watchdog/e2e preview: the end-to-end stack, left running to click around in.
// Emails land in Mailpit; Telegram, Discord and Slack go to the mock target. Ctrl+C stops everything.
const stop = await startStack({ fresh: false });
console.log(`
  Watchdog       ${WEB_URL}
  Emails         ${MAILPIT_URL}
  Mock target    ${MOCK_URL}  (monitor ${MOCK_URL}/site/shop; take it down with
                 curl -X POST ${MOCK_URL}/control/site/shop -H 'Content-Type: application/json' -d '{"state":"down"}')
  Fake Telegram  ${MOCK_URL}/fake/inbox?provider=telegram
`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stop();
    process.exit(0);
  });
}
