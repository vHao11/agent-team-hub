import type { CapabilityKind } from './types';

const limit = 2 * 1024 * 1024;
const excludedDirs = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', '.pytest_cache', '.mypy_cache', '.tox']);
const excludedNames = new Set(['.npmrc', '.pypirc', 'credentials', 'credentials.json', 'secrets.json', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']);

export interface SelectedPackage { files: Record<string, string>; skipped: string[]; source: 'browser' | 'local'; }
export interface PackagePreview { entry: string; packageName?: string; packageVersion?: string; dependencies: string[]; engines: string[]; dshPatch?: string; skillName?: string; }

function excluded(path: string) {
  const parts = path.toLowerCase().split('/');
  const name = parts[parts.length - 1];
  return parts.slice(0, -1).some(part => excludedDirs.has(part)) || name === '.env' || name.startsWith('.env.') || excludedNames.has(name) || /\.(pem|key|p12|pfx|keystore)$/.test(name);
}
function safePath(path: string) {
  return path.length <= 240 && path.length > 0 && !path.includes('\\') && !path.includes(':') && !path.startsWith('/') && path.split('/').every(part => part.length > 0 && part.length <= 100 && part !== '.' && part !== '..' && !/[\x00-\x1f\x7f<>"|?*]/.test(part) && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)) && !['teamhub-sha256sums.txt', '.teamhub-release.json'].includes(path.toLowerCase());
}
function prepare(files: Record<string, string>, skipped: string[], source: SelectedPackage['source']): SelectedPackage {
  const accepted: Record<string, string> = Object.create(null); const seen = new Set<string>();
  let bytes = 0;
  for (const [path, content] of Object.entries(files)) {
    if (excluded(path)) { skipped.push(path); continue; }
    if (!safePath(path)) throw new Error(`文件路径不安全：${path}`);
    const key = path.toLowerCase();
    if (seen.has(key)) throw new Error(`文件路径大小写冲突：${path}`);
    seen.add(key);
    if (typeof content !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)) throw new Error(`${path} 不是受支持的 UTF-8 文本文件。`);
    bytes += new TextEncoder().encode(content).length;
    accepted[path] = content;
  }
  if (!Object.keys(accepted).length || bytes === 0) throw new Error('没有可发布的非空文件。');
  if (Object.keys(accepted).length > 100 || bytes > limit) throw new Error('最多 100 个文件，UTF-8 内容合计不超过 2 MiB。');
  return { files: accepted, skipped, source };
}
export async function readBrowserFiles(selection: FileList): Promise<SelectedPackage> {
  const files: Record<string, string> = Object.create(null); const skipped: string[] = [];
  if (selection.length > 2000) throw new Error('选择的文件过多；请先在本机移除依赖或缓存目录，或使用本地打包命令。');
  let bytes = 0;
  for (const file of Array.from(selection)) {
    const path = file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name;
    if (excluded(path)) { skipped.push(path); continue; }
    if (!safePath(path)) throw new Error(`文件路径不安全：${path}`);
    if (Object.hasOwn(files, path)) throw new Error(`重复文件：${path}`);
    bytes += file.size;
    if (bytes > limit) throw new Error('文件内容合计不能超过 2 MiB。');
    try { files[path] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
    catch { throw new Error(`${path} 不是 UTF-8 文本，二进制文件及压缩包不能直接发布。`); }
  }
  return prepare(files, skipped, 'browser');
}
export async function readLocalPackage(file: File): Promise<SelectedPackage> {
  if (file.size > limit * 6) throw new Error('本地包文件过大。');
  let value: unknown;
  try { value = JSON.parse(await file.text()); } catch { throw new Error('无法解析本地打包文件。'); }
  if (!value || typeof value !== 'object' || !('format' in value) || value.format !== 'teamhub-local-files-v1' || !('files' in value) || !value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('请选择本地打包命令生成的 .teamhub.json 文件。');
  const skipped = 'excluded' in value && Array.isArray(value.excluded) ? value.excluded.filter((item): item is string => typeof item === 'string') : [];
  return prepare(value.files as Record<string, string>, skipped, 'local');
}
export function inspectPackage(kind: CapabilityKind, files: Record<string, string>): PackagePreview {
  if (kind === 'skill') {
    const content = files['SKILL.md'] || '';
    const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
    if (!frontmatter || !content.slice(frontmatter[0].length).trim()) throw new Error('Skill 根目录须包含带 YAML 头部和正文的 SKILL.md。');
    const name = /^name:[ \t]*["']?([a-z0-9]+(?:-[a-z0-9]+)*)["']?[ \t]*$/m.exec(frontmatter[1])?.[1];
    const description = /^description:[ \t]*(\S.*)$/m.exec(frontmatter[1])?.[1];
    if (!name || !description || name.length > 64) throw new Error('SKILL.md 需要有效的 name 和非空 description。');
    return { entry: 'SKILL.md', skillName: name, dependencies: [], engines: [] };
  }
  if (kind === 'plugin') {
    let pkg: Record<string, unknown>;
    try { pkg = JSON.parse(files['package.json']); } catch { throw new Error('插件根目录需要有效的 package.json。'); }
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg) || typeof pkg.name !== 'string' || !pkg.name.trim() || typeof pkg.version !== 'string' || typeof pkg.main !== 'string') throw new Error('package.json 需要 name、version 和 main。');
    const entry = pkg.main.replace(/^\.\//, '');
    if (!files[entry]?.trim()) throw new Error(`插件入口 ${entry} 未包含在所选文件中。`);
    const dependencies: string[] = []; const engines: string[] = [];
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'engines']) {
      const value = pkg[field];
      if (value === undefined) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some(v => typeof v !== 'string')) throw new Error(`package.json 的 ${field} 必须是字符串映射。`);
      for (const [name, version] of Object.entries(value)) (field === 'engines' ? engines : dependencies).push(`${field}: ${name} ${version}`);
    }
    let dshPatch: string | undefined;
    if (pkg.dsh !== undefined) {
      const dsh = pkg.dsh as { bundle?: { patch?: unknown } } | null;
      if (!dsh || typeof dsh !== 'object' || typeof dsh.bundle?.patch !== 'string') throw new Error('DSH 插件需要声明 dsh.bundle.patch。');
      dshPatch = dsh.bundle.patch.replace(/^\.\//, '');
      if (!files[dshPatch]?.trim()) throw new Error(`DSH bundle patch ${dshPatch} 未包含在所选文件中。`);
    }
    return { entry, packageName: pkg.name, packageVersion: pkg.version, dependencies, engines, dshPatch };
  }
  return { entry: '', dependencies: [], engines: [] };
}
