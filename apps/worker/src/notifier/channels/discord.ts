import { toDiscord } from '@watchdog/core';
import { postJson } from '@watchdog/probe';
import { fromResponse, providerTimeoutMs, type Sender } from './types';

export type DiscordConfig = { webhookUrl: string };

/** Mentions are never parsed: a monitor named "@everyone" must not ping a whole server. */
export const sendDiscord: Sender<DiscordConfig> = async (out, config, deps) => {
  const url = deps.fakeProvidersUrl
    ? `${deps.fakeProvidersUrl}/discord${new URL(config.webhookUrl).pathname}`
    : config.webhookUrl;
  return fromResponse(await postJson(url, toDiscord(out.message), { timeoutMs: providerTimeoutMs(deps) }, deps.probe));
};
