import type { Capability } from '@forge-foundation/core';
import { backupCapability, type BackupService } from '@forge-foundation/backup';
import { z } from 'zod';
import { inData, type FoundationSettings } from './foundation.ts';

export const settings = z
  .strictObject({
    /** Folder inside the data folder. */
    dir: z.string().min(1).default('backups'),
    /** The newest backups to keep, always. */
    keep: z.number().int().min(1).default(7),
    /** Beyond `keep`, delete only backups older than this. */
    maxAgeDays: z.number().positive().default(30),
  })
  .prefault({});

type Needs = FoundationSettings & { backup: z.output<typeof settings> };

export const backupDir = (all: Needs) => inData(all, all.backup.dir);

export function create(all: Needs): Capability<BackupService> {
  const { keep, maxAgeDays } = all.backup;
  return backupCapability({ dir: backupDir(all), retention: { keep, maxAgeDays } });
}
