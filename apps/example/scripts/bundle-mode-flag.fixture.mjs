// Exercise the real config functions and resolver wrappers, in fresh processes.
// Only Expo's base config and the generation commands (corpus, site content) are stubbed: no second build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
const require = createRequire(import.meta.url);
const app = dirname(dirname(fileURLToPath(import.meta.url)));
const flag = 'EXPO_PUBLIC_THREEGPU_BUNDLE_MODE';
if (!process.argv.includes('--child')) {
  for (const value of [undefined, '0', 'true', '1']) {
    const env = { ...process.env, EXPO_NO_DOTENV: '1' };
    if (value === undefined) delete env[flag]; else env[flag] = value;
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--child'], { env, stdio: 'inherit' });
  }
} else {
  const enabled = process.env[flag] === '1';
  const exported = require('../babel.config.js');
  const keys = [];
  const config = typeof exported === 'function' ? exported({ cache: { using(fn) { keys.push(fn); return fn(); } } }) : exported;
  assert.ok(keys.length, 'Babel cache must be keyed on the flag');
  const before = keys.map(fn => fn());
  const original = process.env[flag];
  process.env[flag] = enabled ? '0' : '1';
  assert.notDeepEqual(keys.map(fn => fn()), before, 'Babel cache does not track flag changes');
  if (original === undefined) delete process.env[flag]; else process.env[flag] = original;
  const plugins = (config.plugins ?? []).filter(p => String(Array.isArray(p) ? p[0] : p).includes('react-native-worklets'));
  assert.equal(plugins.length, enabled ? 1 : 0, 'explicit worklets plugin only in flagged config');
  if (enabled) {
    assert.equal(plugins[0][1].bundleMode, true);
    assert.equal(config.presets[0][1].worklets, false, 'disable Expo automatic plugin to avoid double compilation');
  }
  const babel = require('@babel/core');
  for (const filename of ['src/components/thread-stall-c-runtime.ts', '../../packages/d3/compat/corpus/notebooks/d3__brushable-scatterplot-matrix/module.js']) {
    const options = babel.loadOptions({ cwd: app, filename: join(app, filename), caller: {
      name: 'metro', bundler: 'metro', platform: 'ios', isDev: false, isServer: false, supportsStaticESM: true, supportsDynamicImport: true,
    } });
    const worklets = options.plugins.filter(plugin => plugin.key === 'worklets');
    assert.equal(worklets.length, 1, 'Expo must add exactly one Worklets plugin, including notebooks');
    assert.equal(worklets[0].options.bundleMode === true, enabled, 'effective plugin Bundle Mode option');
  }
  const skipped = [];
  const module = { exports: {} };
  const localRequire = createRequire(join(app, 'metro.config.js'));
  const base = () => ({ watchFolders: [], serializer: {}, resolver: { assetExts: [] }, transformer: { getTransformOptions: async () => ({ transform: { inlineRequires: false } }) } });
  runInNewContext(readFileSync(join(app, 'metro.config.js'), 'utf8'), {
    module, __dirname: app, process,
    require(name) {
      if (name === 'node:child_process') return { execFileSync(_node, [script]) { skipped.push(script); } };
      if (name === 'expo/metro-config') return { getDefaultConfig: base };
      return localRequire(name);
    },
  }, { filename: join(app, 'metro.config.js') });
  assert.deepEqual(skipped, [join(app, '../../packages/d3/compat/corpus/bundle.mjs'), join(app, 'scripts/site-content.mjs')],
    'corpus and site-content generation were each skipped exactly once');
  const metro = module.exports;
  const context = { originModulePath: join(app, 'src/components/thread-stall-panel-c.tsx'), resolveRequest: (_ctx, name) => ({ type: 'sourceFile', filePath: name }) };
  const resolve = name => metro.resolver.resolveRequest(context, name, 'ios').filePath;
  assert.equal(resolve('react-native').endsWith('/shims/reactNativeShim.js'), enabled, 'Bundle Mode RN resolver');
  assert.equal(resolve('react-native/Libraries/TurboModule/TurboModuleRegistry').endsWith('/shims/turboModuleRegistryShim.js'), enabled, 'Bundle Mode TurboModule resolver');
  assert.ok(resolve('three').endsWith('/three-compat.js'), 'three resolver survives composition');
  assert.equal(resolve('three/addons/loaders/GLTFLoader.js'), 'three/examples/jsm/loaders/GLTFLoader.js');
  const notebook = { ...context, originModulePath: join(app, '../../packages/d3/compat/corpus/notebooks/d3__brushable-scatterplot-matrix/module.js') };
  const mapped = metro.resolver.resolveRequest(notebook, '/@d3/color-legend.js?v=4&resolutions=4710d9b97a7416b3@315', 'ios');
  assert.ok(mapped.filePath.endsWith('/helper-stub.mjs'), 'mapped corpus helper still reaches its stub');
  assert.throws(() => metro.resolver.resolveRequest(notebook, '/@unmapped/helper.js', 'ios'), /helper import not mapped/, 'corpus helper guard survives composition');
  const options = await metro.transformer.getTransformOptions();
  assert.equal(options.transform.inlineRequires, enabled, 'Bundle Mode transform options');
  assert.equal(typeof metro.serializer.createModuleIdFactory, enabled ? 'function' : 'undefined');
  console.log(`ok  flag ${original ?? '<unset>'}: Babel cache, plugin, composed Metro resolver (corpus generation skipped)`);
}
