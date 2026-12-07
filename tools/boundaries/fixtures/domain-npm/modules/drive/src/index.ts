import { tenancy } from '../../tenancy/src/index.ts';
import { File } from './domain/file.ts';
export const drive = { tenancy, File };
