import assert from 'node:assert/strict';
import {readFile, realpath} from 'node:fs/promises';
import {isAbsolute, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import publicProfile from '../channels/public.json' with {type:'json'};

export const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const localProfiles = resolve(projectRoot, '.local/channels');
const npmName = /^(?:@[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9-]*$/;
const baseName = /^[a-z0-9][a-z0-9-]*$/;
const fields = {
  packageName: npmName,
  apiPrefix: /^\/api\/(?:[a-z0-9][a-z0-9-]*\/)+v1\/$/,
  dataDirectory: /^\.[a-z0-9][a-z0-9-]*$/,
  dataOwner: npmName,
  preferencePrefix: baseName,
  enginesDsh: /^(?=.*\d)[0-9a-z.\-<>~=^|* ]+$/,
};

export const titleLocales = Object.freeze(['en', 'zh-CN']);

function validate(profile, local = false) {
  assert(profile && typeof profile === 'object' && !Array.isArray(profile), 'INVALID_CHANNEL_PROFILE');
  const keys = Object.keys(fields);
  if (local && Object.hasOwn(profile, 'localeTitles')) {
    keys.push('localeTitles');
    const titles = profile.localeTitles;
    assert(titles && typeof titles === 'object' && !Array.isArray(titles), 'INVALID_CHANNEL_LOCALE_TITLES');
    assert.deepEqual(Object.keys(titles).sort(), [...titleLocales].sort(), 'INVALID_CHANNEL_LOCALE_TITLES');
    for (const locale of titleLocales) {
      const title = titles[locale];
      assert(typeof title === 'string' && title === title.trim() && title.length > 0 && title.length <= 128 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title), `INVALID_CHANNEL_LOCALE_TITLE: ${locale}`);
    }
    Object.freeze(titles);
  }
  assert.deepEqual(Object.keys(profile).sort(), keys.sort(), 'INVALID_CHANNEL_PROFILE_FIELDS');
  for (const [field, pattern] of Object.entries(fields)) {
    const value = profile[field];
    assert(typeof value === 'string' && value === value.trim() && value.length <= 128 && pattern.test(value), `INVALID_CHANNEL_FIELD: ${field}`);
  }
  return profile;
}

export const publicDistribution = Object.freeze(validate(publicProfile));

export async function loadDistribution(profilePath) {
  if (profilePath === undefined) return publicDistribution;
  const path = await realpath(resolve(projectRoot, profilePath));
  const profileFile = relative(localProfiles, path);
  assert(profileFile && !isAbsolute(profileFile) && !profileFile.split(/[\\/]/).includes('..') && profileFile.endsWith('.json'), 'CHANNEL_PROFILE_MUST_BE_IN_LOCAL_CHANNELS');
  const profile = validate(JSON.parse(await readFile(path, 'utf8')), true);
  for (const field of ['packageName', 'apiPrefix', 'dataDirectory', 'dataOwner', 'preferencePrefix']) {
    assert.notEqual(profile[field], publicDistribution[field], `CHANNEL_REUSES_PUBLIC_IDENTITY: ${field}`);
  }
  return Object.freeze(profile);
}

export function manifestFor(pkg, profile) {
  assert.equal(pkg.name, publicDistribution.packageName, 'PUBLIC_PACKAGE_NAME');
  assert.equal(pkg.engines?.dsh, publicDistribution.enginesDsh, 'PUBLIC_DSH_COMPATIBILITY');
  if (profile.packageName === publicDistribution.packageName) return pkg;
  const {repository: _repository, ...manifest} = pkg;
  return {
    ...manifest,
    name: profile.packageName,
    engines: {...pkg.engines, dsh: profile.enginesDsh},
    exports: {...pkg.exports, './cordis.patch.yml': './cordis.patch.yml', './package.json': './package.json'},
    files: pkg.files.flatMap(file => file === 'lib/*.js' ? ['lib/index.js', 'lib/client.js'] : [file]),
  };
}

export function patchFor(profile) {
  return `- insert:\n    - id: '${profile.packageName}'\n      name: '${profile.packageName}'\n`;
}

export function readmeFor(text, pkg, profile) {
  if (profile.packageName === publicDistribution.packageName) return text;
  const tarball = `${profile.packageName.replace(/^@/, '').replace('/', '-')}-${pkg.version}.tgz`;
  const sections = [
    ['版本与兼容范围', /^\*\*当前版本 [^\r\n]*\*\*[^\r\n]*$/gm, `**当前版本 ${pkg.version}。** 安装包包含 Windows x64 判分资源，要求 DSH \`${profile.enginesDsh}\`。`],
    ['安装', /^1\. 在 \[GitHub Releases\][^\r\n]*$/gm, `1. 获取本渠道提供的 \`${tarball}\`，在 DSH 插件管理中选「安装第三方插件」。安装后启用 \`${profile.packageName}\`。`],
    ['数据目录', /^- GitHub 发行版默认使用独立目录[^\r\n]*$/gm, `- 本发行版默认使用 \`~/${profile.dataDirectory}/\`，兼容同一渠道的历史数据；切换数据目录不会迁移或删除原记录。`],
  ];
  if (profile.localeTitles) {
    sections.push(['展示名', /^# Model Coordinates（模型坐标）$/gm, `# ${profile.localeTitles['zh-CN']}（${profile.localeTitles.en}）`]);
  }
  for (const [section, pattern, replacement] of sections) {
    assert.equal([...text.matchAll(pattern)].length, 1, `RELEASE_README_SECTION_NOT_FOUND_OR_AMBIGUOUS: ${section}`);
    text = text.replace(pattern, () => replacement);
  }
  return text;
}
