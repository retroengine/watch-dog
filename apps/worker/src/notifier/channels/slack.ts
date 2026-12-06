import { toSlack } from '@watchdog/core';
import { postJson } from '@watchdog/probe';
import { fromResponse, providerTimeoutMs, type Sender } from './types';

export type SlackConfig = { webhookUrl: string };

/** `&`, `<` and `>` are escaped, so names can't create mentions (`<!channel>`) or links. */
export const sendSlack: Sender<SlackConfig> = async (out, config, deps) => {
  const url = deps.fakeProvidersUrl
    ? `${deps.fakeProvidersUrl}/slack${new URL(config.webhookUrl).pathname}`
    : config.webhookUrl;
  return fromResponse(await postJson(url, toSlack(out.message), { timeoutMs: providerTimeoutMs(deps) }, deps.probe));
};
