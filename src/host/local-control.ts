import { randomBytes, randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const defaultPort = 46187;
export function replaceFile(file: string, value: string) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, value, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Do not rewrite a working credential or resurrect a deleted one from a stale connection file. */
export function localCredential(directory: string) {
  const file = join(directory, 'control-token');
  const replaced = existsSync(file);
  if (replaced) {
    const token = readFileSync(file, 'utf8').trim();
    if (/^[\x20-\x7e]{24,}$/.test(token)) return { token, replaced: false };
    copyFileSync(file, file + '.invalid-' + randomUUID(), constants.COPYFILE_EXCL);
  }
  const token = randomBytes(32).toString('hex');
  replaceFile(file, token);
  return { token, replaced: replaced || existsSync(join(directory, 'connection.json')) };
}

export function publishConnection(directory: string, url: string, token: string) {
  replaceFile(join(directory, 'connection.json'), JSON.stringify({ url, token }));
}

/** Only the implicit port may move. Explicit launch settings are a contract with the caller. */
export async function bindControl<T>(
  configured: string | undefined,
  listen: (port: number) => Promise<T>,
) {
  const port = z.coerce
    .number()
    .int()
    .min(0)
    .max(65535)
    .parse(configured ?? defaultPort);
  try {
    return { local: await listen(port), fallback: false };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
    if (configured !== undefined || !port)
      throw new Error(
        `本机控制端口 ${port} 无法使用，请检查 EMBODIED_PORT 或设为 0 自动选择空闲端口。`,
        { cause: error },
      );
    return { local: await listen(0), fallback: true };
  }
}

export function controlNotice(replaced: boolean, fallback: boolean) {
  const changes = [
    replaced && '原控制凭据不可用，已生成新凭据。',
    fallback && `默认端口 ${defaultPort} 不可用，本次已切换到空闲端口。`,
  ].filter(Boolean);
  return changes.length
    ? changes.join('') + '请重新复制本机接入地址或手动配置，更新已接入的 Agent。'
    : undefined;
}
