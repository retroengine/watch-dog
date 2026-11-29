import type { RequestHandler } from 'express';

/**
 * Better Auth finds the client IP only from X-Forwarded-For, never the socket. Overwrite that header with
 * Express's req.ip, which honours `trust proxy` (exactly one proxy, Caddy), so both agree on the client
 * and a client can't hand Better Auth a spoofed list. Without an IP, Better Auth would put every client
 * in one shared rate-limit bucket, letting one attacker lock everyone out of sign-in.
 */
export const forwardClientIp: RequestHandler = (req, _res, next) => {
  if (req.ip) req.headers['x-forwarded-for'] = req.ip;
  else delete req.headers['x-forwarded-for'];
  next();
};
