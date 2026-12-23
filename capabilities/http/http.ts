import type { Capability } from '@forge-foundation/core';
import { httpCapability, type HttpCapabilityOptions } from '@forge-foundation/http';
import { z } from 'zod';
import { server } from '../server.ts';

export const settings = z
  .strictObject({
    /** Keep a loopback address unless the network should reach this application. */
    host: z.string().default('127.0.0.1'),
    port: z.number().int().min(0).max(65_535).default(4310),
    /** Required when `host` is not a loopback address. */
    allowedHosts: z.array(z.string()).default([]),
  })
  .prefault({});

/** What `src/server.ts` provides. */
export type ServerExtension = Pick<HttpCapabilityOptions, 'uses' | 'routes' | 'authenticate' | 'policy' | 'staticDir' | 'staticAccess' | 'maxBodyBytes' | 'contentSecurityPolicy' | 'onRequest'>;

export function create(all: { http: z.output<typeof settings> }): Capability<any> {
  return httpCapability({ ...all.http, ...server });
}
