/**
 * CHelper → CA 命令定义转换库单测
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	tokenizeSyntaxLine, matchNodeSequence, parsePlaceholder, tokenToParams,
	convertCommand, diffCommand, patternSignature, cleanDesc, shortDesc,
} from '../lib/chelper-to-ca.mjs';
import { validateLibrary } from '../validate-library.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CH_DIR = path.resolve(__dirname, '../chelper/beta-26.70.26/command');
const chCmd = (name) => JSON.parse(fs.readFileSync(path.join(CH_DIR, name + '.json'), 'utf-8'));

const ctx = () => ({
	enums: new Set(['block', 'item', 'entity', 'effect', 'cameraPreset', 'cameraEasing', 'lootTable', 'entitySlot', 'gamerule_bool', 'fog', 'sound', 'location', 'feature', 'featureRule', 'inputPermission', 'music', 'biome']),
	allCommandNames: [{ name: 'give', description: '给予物品' }, { name: 'summon', description: '召唤实体' }],
	hasSchema: (s) => s === 'rawtext',
});

test('tokenizeSyntaxLine: 占位符内部的空格不拆分，支持后缀', () => {
	assert.deepEqual(tokenizeSyntaxLine('/weather <clear|rain|thunder> [duration: int]'), ['weather', '<clear|rain|thunder>', '[duration: int]']);
	assert.deepEqual(tokenizeSyntaxLine('/setblock <position: x y z> <tileName: Block> [replace|destroy|keep]'),
		['setblock', '<position: x y z>', '<tileName: Block>', '[replace|destroy|keep]']);
	assert.deepEqual(tokenizeSyntaxLine('/schedule delay add <function: filepath> <time: int>D [replace|append]'),
		['schedule', 'delay', 'add', '<function: filepath>', '<time: int>D', '[replace|append]']);
	assert.deepEqual(tokenizeSyntaxLine('/loot give <players: target> mine <pos: x y z> [<tool>|mainhand|offhand: string]'),
		['loot', 'give', '<players: target>', 'mine', '<pos: x y z>', '[<tool>|mainhand|offhand: string]']);
});

test('parsePlaceholder: 名称、类型、可选与后缀', () => {
	assert.deepEqual(parsePlaceholder('<players: target>'), { optional: false, inner: 'players: target', name: 'players', typeName: 'target', suffix: '', choices: [] });
	assert.deepEqual(parsePlaceholder('[pos: x y z]'), { optional: true, inner: 'pos: x y z', name: 'pos', typeName: 'x y z', suffix: '', choices: [] });
	const p = parsePlaceholder('<time: int>D');
	assert.equal(p.suffix, 'D');
	assert.equal(p.name, 'time');
	assert.equal(p.typeName, 'int');
	assert.equal(parsePlaceholder('<add|remove>').choices.length, 2);
});

test('shortDesc / cleanDesc: 清理句号与空白', () => {
	assert.equal(cleanDesc(' 指定目标。 '), '指定目标');
	assert.equal(shortDesc({ brief: '目标玩家', description: '很长很长' }), '目标玩家');
	assert.equal(shortDesc({ description: '第一段；第二段' }), '第一段');
	assert.equal(shortDesc(null), '');
});

test('matchNodeSequence: BLOCK 复合节点连带消费 <blockStates>', () => {
	const cmd = chCmd('setblock');
	const tokens = tokenizeSyntaxLine(cmd.syntax[0]);
	// tokens: [setblock, <position>, <tileName: Block>, <blockStates: block states>, [replace|destroy|keep]]
	const m = matchNodeSequence(cmd.node, tokens, 2);
	assert.equal(m.node.type, 'BLOCK');
	assert.equal(m.consumed, 2, '应连同 blockStates 一起消费');
	const m2 = matchNodeSequence(cmd.node, tokens, 1);
	assert.equal(m2.node.type, 'POSITION');
	assert.equal(m2.consumed, 1);
});

test('convertCommand(setblock): 方块参数拆成 string + status，状态占位符不重复', () => {
	const cmd = chCmd('setblock');
	const out = convertCommand('setblock', cmd, ctx());
	const p1 = out.patterns[Object.keys(out.patterns)[0]];
	assert.deepEqual(Array.from(p1.params.map((x) => x.type)), ['position', 'string', 'status', 'enum']);
	assert.equal(p1.params[1].suggestion, 'block');
	assert.equal(p1.params[2].subject, 'block');
	assert.equal(p1.params[2].optional, true);
	assert.equal(p1.params[3].optional, true);
});

test('convertCommand(weather): 选项占位符生成内联 enum，query 为字面量', () => {
	const out = convertCommand('weather', chCmd('weather'), ctx());
	const pats = Object.values(out.patterns);
	const set = pats.find((p) => p.params.length === 2);
	assert.equal(set.params[0].type, 'enum');
	assert.deepEqual(Object.keys(set.params[0].list).sort(), ['clear', 'rain', 'thunder']);
	assert.equal(set.params[1].type, 'uint');
	assert.equal(set.params[1].optional, true);
	const query = pats.find((p) => p.params.length === 1);
	assert.equal(query.params[0].type, 'plain');
	assert.equal(query.params[0].name, 'query');
});

test('convertCommand(permission): 新命令转换正确（set + selector + enum）', () => {
	const out = convertCommand('permission', chCmd('permission'), ctx());
	assert.equal(out.description, '管理玩家权限和操作员列表');
	const p = Object.values(out.patterns)[0];
	assert.deepEqual(Array.from(p.params.map((x) => x.type)), ['plain', 'selector', 'enum']);
	assert.equal(p.params[0].name, 'set');
	assert.deepEqual(Object.keys(p.params[2].list).sort(), ['member', 'operator', 'visitor']);
	assert.equal(p.params[2].optional, true);
});

test('convertCommand(party): 可变长字符串作为 text 末参数', () => {
	const out = convertCommand('party', chCmd('party'), ctx());
	const p = Object.values(out.patterns)[0];
	assert.equal(p.params.length, 1);
	assert.equal(p.params[0].type, 'text');
});

test('convertCommand(loot): NAMESPACE_ID 有 contents 时用 string+suggestion', () => {
	const out = convertCommand('loot', chCmd('loot'), ctx());
	const one = Object.values(out.patterns)[0];
	const tool = one.params[one.params.length - 1];
	assert.equal(tool.type, 'string');
	assert.equal(tool.optional, true);
	assert.deepEqual(Object.keys(tool.suggestion).sort(), ['mainhand', 'offhand']);
});

test('convertCommand(schedule): INTEGER_WITH_UNIT 生成带单位的 custom', () => {
	const out = convertCommand('schedule', chCmd('schedule'), ctx());
	let found = null;
	for (const p of Object.values(out.patterns)) {
		for (const x of p.params) if (x.type === 'custom') { found = x; break; }
		if (found) break;
	}
	assert.ok(found, '应存在 custom 类型参数');
	assert.ok(found.input);
	assert.ok(found.finish);
});

test('convertCommand(give): ITEM 拆成物品+数量+数据+组件', () => {
	const out = convertCommand('give', chCmd('give'), ctx());
	const p = Object.values(out.patterns)[0];
	assert.deepEqual(Array.from(p.params.map((x) => x.type)), ['selector', 'string', 'uint', 'int', 'json']);
	assert.equal(p.params[1].suggestion, 'item');
});

test('convertCommand(clear): ITEM_CLEAR 顺序为 物品+数据+数量', () => {
	const out = convertCommand('clear', chCmd('clear'), ctx());
	const p = Object.values(out.patterns)[0];
	assert.deepEqual(Array.from(p.params.map((x) => x.type)), ['selector', 'string', 'int', 'uint']);
});

test('convertCommand(tellraw): rawtext JSON 映射为 jsonPro', () => {
	const out = convertCommand('tellraw', chCmd('tellraw'), ctx());
	const p = Object.values(out.patterns)[0];
	const jp = p.params.find((x) => x.type === 'jsonPro');
	assert.ok(jp);
	assert.equal(jp.schema, 'rawtext');
});

test('convertCommand(help): COMMAND_NAME 生成全部指令名的 enum', () => {
	const out = convertCommand('help', chCmd('help'), ctx());
	const p = Object.values(out.patterns).find((x) => x.params.some((q) => q.type === 'enum' && q.list && q.list.give));
	assert.ok(p);
});

test('convertCommand: 每个生成的 pattern 都带 description 且参数名非空', () => {
	for (const name of ['weather', 'setblock', 'fill', 'teleport', 'time', 'camera', 'permission', 'loot', 'scoreboard']) {
		const out = convertCommand(name, chCmd(name), ctx());
		for (const [pid, pat] of Object.entries(out.patterns)) {
			assert.ok(pat.description, name + '/' + pid + ' 缺 description');
			for (const p of pat.params) {
				assert.ok(p.type, name + '/' + pid + ' 参数缺 type');
				if (p.type === 'plain') assert.ok(p.name, name + '/' + pid + ' plain 缺 name');
				else assert.ok(p.name !== undefined, name + '/' + pid + ' 参数缺 name');
			}
		}
	}
});

test('diffCommand: 相同签名的语法不重复追加', () => {
	const oldCmd = { patterns: { w: { description: 'x', params: [{ type: 'enum', list: { clear: '', rain: '', thunder: '' } }, { type: 'uint', optional: true, name: 't' }] } } };
	const diff = diffCommand('weather', chCmd('weather'), oldCmd, ctx());
	// 旧的 enum 无 name 但签名一致 → weather 的第一种语法应被去重；query 仍会追加
	assert.ok(!Object.values(diff.addedPatterns).some((p) => p.params[0].type === 'enum'), '相同签名应被跳过');
	assert.ok(Object.values(diff.addedPatterns).some((p) => p.params[0].type === 'plain'));
});

test('patternSignature: 字面量保留，其余归一为 <>', () => {
	assert.equal(patternSignature({ params: [{ type: 'selector' }, { type: 'plain', name: 'set' }, { type: 'uint', optional: true }] }), '<> L:set <>');
});

test('tokenToParams: 未知节点退化为 string，suggestion 校验只引用存在的枚举', () => {
	const params = tokenToParams('<thing: string>', { type: 'NORMAL_ID', ignoreError: true, description: '测试' }, ctx());
	assert.equal(params[0].type, 'string');
	assert.equal(params[0].suggestion, undefined, '无 key 的节点不强行引用枚举');

	const withKey = tokenToParams('<x: string>', { type: 'NORMAL_ID', key: 'notExistEnum', ignoreError: true }, ctx());
	assert.equal(withKey[0].suggestion, undefined, '不存在的枚举不附加 suggestion');
});

test('validateLibrary: 生成的 26.70 与 1.21 命令库均无结构错误', () => {
	const libDir = path.resolve(__dirname, '../../modules/builtinLibrarys');
	for (const f of ['default.json', 'versions/1.21.json']) {
		const lib = JSON.parse(fs.readFileSync(path.join(libDir, f), 'utf-8'));
		const r = validateLibrary(lib, { label: f });
		assert.deepEqual(r.errors, [], f + ' 结构错误: ' + r.errors.slice(0, 3).join(' | '));
	}
});

test('26.70 命令库包含 26.x 新增内容', () => {
	const lib = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../modules/builtinLibrarys/default.json'), 'utf-8'));
	for (const c of ['packstack', 'permission', 'party']) {
		assert.ok(lib.commands[c], '缺少新命令 ' + c);
	}
	assert.equal(lib.commands.ops.alias, 'permission');
	assert.ok(lib.commands.time.patterns.time_pause, '缺少 time pause 语法');
	assert.ok(lib.commands.camera.patterns.camera_fov_set, '缺少 camera fov_set 语法');
	assert.ok(lib.enums.controlScheme && lib.enums.music, '缺少 controlScheme/music 枚举');
	assert.ok('invisiblearmor' in lib.enums.gamerule_bool, '缺少 26.x 新游戏规则 invisibleArmor');
	assert.ok(lib.enums.block.pale_oak_planks && lib.enums.block.sulfur, '方块枚举未更新到 26.x');
	assert.equal(lib.versionInfo.mode, '26.70');
});

test('1.21 经典库保持 1.21 格局（不含 26.x 新命令）', () => {
	const lib = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../modules/builtinLibrarys/versions/1.21.json'), 'utf-8'));
	assert.equal(lib.commands.packstack, undefined);
	assert.equal(lib.commands.permission, undefined);
	assert.equal(lib.versionInfo.mode, '1.21');
	assert.equal(lib.versionInfo.shortName, '棘巧试炼');
});
