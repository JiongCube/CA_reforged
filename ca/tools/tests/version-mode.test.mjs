/**
 * 命令版本模式（CA.Library）单测
 * 运行：node --test tools/tests/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_PATH = path.resolve(__dirname, '../../modules/CA.Library.js');

function loadLibrary({ settings = {}, gameVersion = '1.26.60.4' } = {}) {
	const src = fs.readFileSync(LIB_PATH, 'utf-8');
	const sandbox = {
		console,
		getMinecraftVersion: () => gameVersion,
	};
	sandbox.CA = { settings, IntelliSense: {}, Library: null };
	const lib = vm.runInNewContext(src, sandbox);
	sandbox.CA.Library = lib;
	lib.versionPacks = {
		'26.70': { versionInfo: { mode: '26.70', shortName: '至深寒意', mcName: '基岩版 26.70 / 26.71（至深寒意）', description: '26.70 命令库', updatedAt: '2026-12-26' } },
		'1.21': { versionInfo: { mode: '1.21', shortName: '棘巧试炼', mcName: '基岩版 1.21.x', description: '1.21 经典命令库', updatedAt: '2026-10-25' } }
	};
	lib.inner = { default: lib.versionPacks['26.70'] };
	lib.cache = { default: { data: {}, mode: 0 } };
	return { lib, sandbox };
}

test('pickVersionForGame: 1.21.x → 1.21', () => {
	const { lib } = loadLibrary();
	for (const v of ['1.21', '1.21.0', '1.21.100', '1.21.132', '1.21.90.25']) {
		assert.equal(lib.pickVersionForGame(v), '1.21', v);
	}
});

test('pickVersionForGame: 26.x / 1.26.x → 26.70', () => {
	const { lib } = loadLibrary();
	for (const v of ['26.0', '26.60', '26.71', '1.26.60.4', '1.26.70.26', '27.0', '1.27.0']) {
		assert.equal(lib.pickVersionForGame(v), '26.70', v);
	}
});

test('pickVersionForGame: 无法识别时回退到最新', () => {
	const { lib } = loadLibrary();
	for (const v of ['*', '', 'abc', null, undefined, '0.0']) {
		assert.equal(lib.pickVersionForGame(v), '26.70', String(v));
	}
});

test('resolveVersionMode: auto 跟随游戏版本', () => {
	let l = loadLibrary({ gameVersion: '1.21.100' }).lib;
	assert.equal(l.resolveVersionMode(), '1.21');
	l = loadLibrary({ gameVersion: '1.26.60.4' }).lib;
	assert.equal(l.resolveVersionMode(), '26.70');
	l = loadLibrary({ gameVersion: '*' }).lib;
	assert.equal(l.resolveVersionMode(), '26.70');
});

test('resolveVersionMode: 固定模式优先；非法模式回退 auto', () => {
	const { lib } = loadLibrary({ settings: { commandVersionMode: '1.21' }, gameVersion: '1.26.60.4' });
	assert.equal(lib.resolveVersionMode(), '1.21');
	lib.versionPacks['1.21'].versionInfo.mode = '1.21';
	// 不存在的模式 → 回退 auto → 26.70
	lib.versionPacks['999'] = undefined;
	delete lib.versionPacks['26.70']; // 让 fallback 验证：auto 找不到 26.70 时返回 order[0]=26.70 但仍回退
	lib.versionPacks['26.70'] = { versionInfo: { mode: '26.70', shortName: '至深寒意' } };
	const l2 = loadLibrary({ settings: { commandVersionMode: 'nope' }, gameVersion: '1.26.60.4' }).lib;
	assert.equal(l2.resolveVersionMode(), '26.70');
});

test('applyVersionMode: 切换 inner.default 并清理缓存；相同版本时不动缓存', () => {
	const { lib, sandbox } = loadLibrary({ settings: { commandVersionMode: '1.21' } });
	assert.equal(lib.versionMode, null);
	const id = lib.applyVersionMode();
	assert.equal(id, '1.21');
	assert.equal(lib.versionMode, '1.21');
	assert.equal(lib.inner.default, lib.versionPacks['1.21']);
	assert.equal('default' in lib.cache, false, '切换版本后应清掉 default 缓存');

	// 缓存其它库条目不应被清空
	lib.cache.other = { data: {}, mode: 0 };
	lib.cache.default = { data: { stale: true }, mode: 0 };
	assert.equal(lib.applyVersionMode(), '1.21');
	assert.ok(lib.cache.default, '版本未变化时不清缓存');
	assert.ok(lib.cache.other, '其它库缓存保留');

	// 切回 26.70
	sandbox.CA.settings.commandVersionMode = '26.70';
	assert.equal(lib.applyVersionMode(), '26.70');
	assert.equal(lib.inner.default, lib.versionPacks['26.70']);
	assert.equal('default' in lib.cache, false);
});

test('versionModeName / versionPackInfo: 自动与固定', () => {
	const auto = loadLibrary({ gameVersion: '1.21.100', settings: {} }).lib;
	assert.equal(auto.versionModeName(), '自动 → 1.21 · 棘巧试炼');
	const info = auto.versionPackInfo();
	assert.equal(info.id, '1.21');
	assert.equal(info.auto, true);
	assert.equal(info.gameVersion, '1.21.100');

	const fixed = loadLibrary({ gameVersion: '1.26.60.4', settings: { commandVersionMode: '1.21' } }).lib;
	assert.equal(fixed.versionModeName(), '1.21 · 棘巧试炼');
	assert.equal(fixed.versionPackInfo().auto, false);
});

test('versionPackList: 按 versionPackOrder 输出元数据', () => {
	const { lib } = loadLibrary();
	const list = lib.versionPackList();
	assert.deepEqual(Array.from(list.map((x) => x.id)), ['26.70', '1.21']);
	assert.equal(list[0].shortName, '至深寒意');
	assert.match(list[0].description, /26\.70/);
});

test('模块导出完整性：initLibrary 开头会调用 applyVersionMode', () => {
	const src = fs.readFileSync(LIB_PATH, 'utf-8');
	const idx = src.indexOf('initLibrary: function');
	assert.ok(idx > 0);
	const seg = src.slice(idx, idx + 600);
	assert.match(seg, /this\.applyVersionMode\(\)/);
	assert.match(src, /versionPacks: null/);
});
