import { realpathSync } from 'node:fs';
import { normalize, resolve } from 'node:path';

/**
 * 把同一个目录的不同写法折叠成可比较的规范形式：展开 Windows 8.3 短名（RUNNER~1）、
 * 解析符号链接，再统一分隔符与大小写。仅用于比较，不用于回写配置。
 *
 * GitHub Windows Runner 的 TEMP 会是短名，而 realpath 得到长名；直接字符串比较会把
 * 同一棵工作树当成两棵，导致 runners.json 与 evidence_worktrees 命中失败。
 */
export function canonicalPath(value: string): string {
  let out = value;
  try {
    out = realpathSync.native(resolve(value));
  } catch {
    // 键可能指向已删除的目录，保留原文继续比较。
  }
  return process.platform === 'win32' ? normalize(out).toLowerCase() : normalize(out);
}

export function samePath(a: string, b: string): boolean {
  return canonicalPath(a) === canonicalPath(b);
}
