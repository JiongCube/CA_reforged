#!/usr/bin/env node
/**
 * 命令库更新工具：把命令助手的内置命令库同步到指定 Minecraft 基岩版版本
 *
 * 用法：
 *   node tools/build-library-26.mjs [--check]
 *
 * 输入：
 *   - 现有 modules/builtinLibrarys/default.json        （作为 1.21 经典库的来源，首次运行会备份到 versions/1.21.json）
 *   - tools/chelper/beta-26.70.26/                      （chper 数据快照：command/*.json、id/*.json、manifest.json）
 * 输出：
 *   - modules/builtinLibrarys/default.json              （26.70 命令库，合并旧库的手写提示与 CHelper 最新语法）
 *   - modules/builtinLibrarys/versions/1.21.json        （1.21 经典库快照，带 versionInfo）
 *
 * 设计：
 *   1. 枚举（ID 表）以「旧库 ∪ CHelper 最新」合并，新的中文名覆盖旧的，旧键保留避免老命令失效。
 *   2. 命令以旧库手写内容为主；对每个命令，把 CHelper 中「旧库没有的新语法」按签名去重后追加。
 *   3. CHelper 独有的新命令（packstack / permission / party 等）整条转换生成。
 *   4. 结果写入带 versionInfo 的 JSON，供「命令版本模式」功能展示与切换。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	convertCommand, diffCommand, patternSignature, cleanDesc,
} from './lib/chelper-to-ca.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CA_DIR = path.resolve(__dirname, '..');
const LIB_DIR = path.join(CA_DIR, 'modules', 'builtinLibrarys');
const VERSIONS_DIR = path.join(LIB_DIR, 'versions');
const CH_DIR = path.join(__dirname, 'chelper', 'beta-26.70.26');
const DEFAULT_JSON = path.join(LIB_DIR, 'default.json');
const LEGACY_JSON = path.join(VERSIONS_DIR, '1.21.json');

const UPDATE_AT = '2026-12-26';
const args = new Set(process.argv.slice(2));
const CHECK_ONLY = args.has('--check');

/**
 * 人工核对后的「不追加」列表：
 * CHelper 的写法与旧库等价（或旧库更精确）时跳过，避免出现重复模式。
 */
const SKIP_NEW_PATTERNS = {
	reload: ['reload_form1'], // 旧库 reload 已有可选字面量 all
};

function readJson(p) {
	return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

function writeJson(p, obj) {
	fs.mkdirSync(path.dirname(p), { recursive: true });
	fs.writeFileSync(p, JSON.stringify(obj, null, 4) + '\n', 'utf-8');
}

function loadChelper() {
	const manifest = readJson(path.join(CH_DIR, 'manifest.json'));
	const dir = path.join(CH_DIR, 'command');
	const commands = {};
	for (const f of fs.readdirSync(dir)) {
		if (!f.endsWith('.json')) continue;
		const c = readJson(path.join(dir, f));
		const name = f.slice(0, -5);
		commands[name] = c;
	}
	const ids = {};
	const idDir = path.join(CH_DIR, 'id');
	for (const f of fs.readdirSync(idDir)) {
		if (!f.endsWith('.json')) continue;
		const c = readJson(path.join(idDir, f));
		ids[f.slice(0, -5)] = c;
	}
	return { manifest, commands, ids };
}

function idContentNames(idJson) {
	if (!idJson) return [];
	let content = idJson.content;
	if (content && !Array.isArray(content) && Array.isArray(content.blockStateValues)) {
		content = content.blockStateValues;
	}
	if (!Array.isArray(content)) return [];
	return content.filter((x) => x && typeof x.name === 'string');
}

/**
 * 修正旧库遗留的非标准参数写法：
 *   type:"enum" 但没有 list（只有 suggestion）→ 把 suggestion 提升为 list。
 * 否则补全器在 enum 分支会因找不到枚举表而抛异常。
 */
function normalizeLegacyParams(commands) {
	let fixed = 0;
	for (const cmd of Object.values(commands || {})) {
		if (!cmd || !cmd.patterns) continue;
		for (const pat of Object.values(cmd.patterns)) {
			for (const p of (pat && pat.params) || []) {
				if (p && p.type === 'enum' && !p.list && p.suggestion) {
					p.list = p.suggestion;
					delete p.suggestion;
					fixed++;
				}
			}
		}
	}
	return fixed;
}

function sortedObject(obj) {
	const out = {};
	for (const k of Object.keys(obj).sort()) out[k] = obj[k];
	return out;
}

// —— 枚举映射：CHelper id 文件 → CA enums 键 ——
const ENUM_MAP = [
	['item', 'item'],
	['effect', 'effect'],
	['enchantType', 'enchant'],
	['fog', 'fog'],
	['biome', 'biome'],
	['entitySlot', 'entitySlot'],
	['damageCause', 'damageCause'],
	['entityEvent', 'entityEvent'],
	['entityFamily', 'entityFamily'],
	['inputPermission', 'inputPermission'],
	['cameraPreset', 'cameraPreset'],
	['cameraEasing', 'cameraEasing'],
	['hudElement', 'hudElement'],
	['animation', 'animation'],
	['animationController', 'animationController'],
	['particleEmitter', 'particleEmitter'],
	['feature', 'feature'],
	['featureRule', 'featureRule'],
	['recipe', 'recipe'],
	['sound', 'sound'],
	['lootTable', 'lootTable'],
	['controlScheme', 'controlScheme'],
	['music', 'music'],
];

const stats = {
	enumsAdded: [],
	enumsRemoved: [],
	commandsAdded: [],
	commandsUpdated: {},
	patternTotal: 0,
};

/**
 * 合并一个枚举：旧库键保留；CHelper 的新值覆盖旧值（有中文时）；按字母排序
 */
function mergeEnum(oldObj, chelperEntries, { lowercaseKeys = false, stripQuotes = false } = {}) {
	const out = Array.isArray(oldObj) ? {} : { ...(oldObj || {}) };
	for (const { name, description } of chelperEntries) {
		let key = name;
		if (stripQuotes) key = key.replace(/^"(.*)"$/, '$1');
		if (lowercaseKeys) key = key.toLowerCase();
		const val = cleanDesc(description || '');
		if (!(key in out) || (val && val !== out[key])) {
			out[key] = val || out[key] || '';
		}
	}
	return sortedObject(out);
}

function buildEnums(oldLib, chIds) {
	const enums = { ...oldLib.enums };
	const added = {};
	const report = (name, before, after) => {
		stats.enumsAdded.push({ name, before, after, added: (after || 0) - (before || 0) });
	};

	// 普通枚举
	for (const [idFile, enumKey] of ENUM_MAP) {
		const names = idContentNames(chIds[idFile]);
		if (!names.length) continue;
		const before = enums[enumKey] ? Object.keys(enums[enumKey]).length : 0;
		const opts = {};
		if (enumKey === 'gamerule_bool' || enumKey === 'gamerule_int') opts.lowercaseKeys = true;
		if (enumKey === 'lootTable') opts.stripQuotes = true;
		enums[enumKey] = mergeEnum(enums[enumKey], names, opts);
		report(enumKey, before, Object.keys(enums[enumKey]).length);
	}

	// 方块：block.json 的 content.blockStateValues
	{
		const names = idContentNames(chIds.block);
		const before = enums.block ? Object.keys(enums.block).length : 0;
		enums.block = mergeEnum(enums.block, names);
		report('block', before, Object.keys(enums.block).length);
	}

	// 实体：CHelper 用命名空间格式（无前缀）；旧库同时保留 minecraft: 前缀别名
	{
		const names = idContentNames(chIds.entity);
		const before = enums.entity ? Object.keys(enums.entity).length : 0;
		const list = [];
		for (const n of names) {
			list.push(n);
			if (!n.name.startsWith('minecraft:')) {
				list.push({ name: 'minecraft:' + n.name, description: n.description });
			}
		}
		enums.entity = mergeEnum(enums.entity, list);
		report('entity', before, Object.keys(enums.entity).length);
	}

	// 游戏规则
	{
		const bools = idContentNames(chIds.gameRuleBoolean);
		const ints = idContentNames(chIds.gameRuleInteger);
		if (bools.length) {
			const before = enums.gamerule_bool ? Object.keys(enums.gamerule_bool).length : 0;
			enums.gamerule_bool = mergeEnum(enums.gamerule_bool, bools, { lowercaseKeys: true });
			report('gamerule_bool', before, Object.keys(enums.gamerule_bool).length);
		}
		if (ints.length) {
			const before = enums.gamerule_int ? Object.keys(enums.gamerule_int).length : 0;
			enums.gamerule_int = mergeEnum(enums.gamerule_int, ints, { lowercaseKeys: true });
			report('gamerule_int', before, Object.keys(enums.gamerule_int).length);
		}
	}

	// 结构（locate 命令用）：CHelper 的 structure.json 是新结构名；旧键保留
	{
		const names = idContentNames(chIds.structure);
		if (names.length) {
			const before = enums.location ? Object.keys(enums.location).length : 0;
			const list = [];
			for (const n of names) {
				list.push(n);
				const bare = n.name.replace(/^minecraft:/, '');
				if (bare !== n.name) list.push({ name: bare, description: n.description });
			}
			enums.location = mergeEnum(enums.location, list);
			report('location', before, Object.keys(enums.location).length);
		}
	}

	// 补齐 idlist 中引用的新表
	const idlist = [...(oldLib.idlist || [])];
	const addId = (name, list) => {
		if (!idlist.some((e) => e.list === list)) idlist.push({ name, list });
	};
	addId('控制方案', 'controlScheme');
	addId('音乐', 'music');
	addId('游戏模式', 'gamemode');
	addId('伤害类型', 'damageCause');

	return { enums, idlist };
}

function buildCommands(oldLib, chCmds, ctx) {
	const commands = {};
	const sigCache = {};
	for (const cname of Object.keys(oldLib.commands)) {
		commands[cname] = JSON.parse(JSON.stringify(oldLib.commands[cname]));
	}

	// 1) 已有命令：追加 CHelper 新语法
	for (const cname of Object.keys(oldLib.commands)) {
		if (cname === '?') continue; // 特殊命令（帮助）保持原样
		if (cname === 'execute') continue; // execute 是链式节点，保留手写模式（另行核对）
		const ch = chCmds[cname];
		if (!ch || cname.startsWith('_')) continue;
		const oldCmd = oldLib.commands[cname];
		if (oldCmd.alias) continue; // 别名命令不处理
		try {
			const diff = diffCommand(cname, ch, oldCmd, ctx);
			for (const pid of SKIP_NEW_PATTERNS[cname] || []) delete diff.addedPatterns[pid];
			diff.added = Object.keys(diff.addedPatterns).length;
			if (diff.added > 0) {
				Object.assign(commands[cname].patterns, diff.addedPatterns);
				stats.commandsUpdated[cname] = { added: diff.added, total: diff.total, patterns: Object.keys(diff.addedPatterns) };
			}
		} catch (e) {
			console.warn('[warn] 转换失败 ' + cname + ': ' + (e && e.message || e));
		}
	}

	// 2) 新命令：CHelper 有而旧库没有（且不是别名）
	const newNames = [];
	for (const cname of Object.keys(chCmds)) {
		if (cname in oldLib.commands) continue;
		const ch = chCmds[cname];
		const names = ch.name || [cname];
		// 文件名优先作为主命令名（如 permission 的 name 为 ["ops","permission"]）
		const primary = names.includes(cname) ? cname : names[0];
		if (primary !== cname) continue; // 别名，稍后统一处理
		const conv = convertCommand(cname, ch, ctx);
		commands[cname] = conv;
		newNames.push(cname);
	}
	// 别名：CHelper name 数组里的其余名字 → alias 到主命令（与旧库 daylock/tp/w 风格一致）
	for (const cname of Object.keys(chCmds)) {
		const ch = chCmds[cname];
		const names = ch.name || [];
		if (names.length < 2) continue;
		const primary = names.includes(cname) ? cname : names[0];
		for (const alias of names) {
			if (alias === primary) continue;
			if (alias in oldLib.commands) continue;
			commands[alias] = { alias: primary };
		}
	}
	stats.commandsAdded = newNames;
	return commands;
}

function main() {
	const oldLib = readJson(DEFAULT_JSON);
	if (!fs.existsSync(LEGACY_JSON)) {
		// 首次运行：把当前库作为 1.21 经典库快照保存
		const legacy = JSON.parse(JSON.stringify(oldLib));
		legacy.name = '命令库 · 1.21 经典（棘巧试炼）';
		legacy.version = [1, 3, 0];
		legacy.versionInfo = {
			mode: '1.21',
			shortName: '棘巧试炼',
			mcVersion: '1.21.x',
			mcName: '基岩版 1.21.x（1.21.0 – 1.21.132）',
			description: '命令助手 Reforged 0.3.0 内置命令库，覆盖 1.21 版本时代的命令与 ID。',
			dataSource: 'CA_reforged 0.3.0 default.json',
			updatedAt: '2026-10-25',
		};
		writeJson(LEGACY_JSON, legacy);
		console.log('[init] 已保存 1.21 经典库快照 → ' + path.relative(CA_DIR, LEGACY_JSON));
	}

	const legacyLib = readJson(LEGACY_JSON);
	const legacyFixed = normalizeLegacyParams(legacyLib.commands);
	if (legacyFixed) {
		legacyLib.description = String(legacyLib.description || '').replace(/\n?$/,'') +
			'\n（兼容性修正：补全了 ' + legacyFixed + ' 处缺少枚举表的参数定义）';
		writeJson(LEGACY_JSON, legacyLib);
		console.log('[fix] 1.21 经典库修正 ' + legacyFixed + ' 处参数定义');
	}
	const ch = loadChelper();
	const manifest = ch.manifest || {};
	const chVersion = manifest.version || '1.26.70.26';

	const { enums, idlist } = buildEnums(legacyLib, ch.ids);

	// 供转换器使用的上下文
	const allCommandNames = [];
	for (const cname of Object.keys(ch.commands)) {
		const c = ch.commands[cname];
		allCommandNames.push({ name: cname, description: cleanDesc(c.description || '') });
	}
	const schemaRaw = fs.readFileSync(path.join(LIB_DIR, 'JSONSchema.json'), 'utf-8');
	const hasSchema = (name) => new RegExp('"' + name + '"\\s*:\\s*\\{').test(schemaRaw);
	const ctx = {
		enums: new Set(Object.keys(enums)),
		allCommandNames,
		hasSchema,
	};

	const commands = buildCommands(legacyLib, ch.commands, ctx);
	normalizeLegacyParams(commands);
	const commandOrder = Object.keys(commands).sort();
	const orderedCommands = {};
	for (const k of commandOrder) orderedCommands[k] = commands[k];

	const lib = {
		$schema: legacyLib.$schema,
		$注释: legacyLib.$注释,
		name: '默认命令库 · 26.70（至深寒意）',
		author: 'projectXero & 南鸢晨星 & 社区维护',
		description: 'ID 枚举、方块/物品/实体与命令语法已同步到 Minecraft 基岩版 26.70 / 26.71（至深寒意）。\n' +
			'基础数据来自 1.21 手写库，26.x 语法与 ID 由 CHelper-Resource 数据自动转换合并。',
		uuid: legacyLib.uuid,
		require: [],
		version: [2, 0, 0],
		versionInfo: {
			mode: '26.70',
			shortName: '至深寒意',
			mcVersion: chVersion,
			mcName: '基岩版 26.70 / 26.71（至深寒意）',
			description: '基于 CHelper 1.26.70.26 数据生成的 26.x 命令库，包含 26.x 新增命令与新语法。',
			dataSource: 'CA_reforged 1.21 库 + CHelper-Resource beta/vanilla@1.26.70.26',
			updatedAt: UPDATE_AT,
		},
		idlist,
		enums,
		selectors: legacyLib.selectors,
		json: legacyLib.json,
		commands: orderedCommands,
	};

	if (CHECK_ONLY) {
		console.log('[check] 仅检查模式，不写入文件');
	} else {
		writeJson(DEFAULT_JSON, lib);
		console.log('[write] ' + path.relative(CA_DIR, DEFAULT_JSON));
	}

	// —— 报告 ——
	const totalPatterns = Object.values(orderedCommands).reduce((n, c) => n + Object.keys(c.patterns || {}).length, 0);
	stats.patternTotal = totalPatterns;
	console.log('\n===== 命令库 26.70 生成报告 =====');
	console.log('CHelper 数据版本: ' + chVersion + '（' + (manifest.name || '') + '）');
	console.log('枚举：');
	for (const e of stats.enumsAdded) {
		console.log('  ' + e.name.padEnd(18) + ' ' + String(e.before).padStart(5) + ' → ' + String(e.after).padStart(5) + '  (+' + e.added + ')');
	}
	console.log('新命令: ' + (stats.commandsAdded.join(', ') || '无'));
	console.log('追加语法:');
	for (const c of Object.keys(stats.commandsUpdated)) {
		console.log('  ' + c.padEnd(18) + ' +' + stats.commandsUpdated[c].added + '  ' + stats.commandsUpdated[c].patterns.join(', '));
	}
	console.log('命令总数: ' + Object.keys(orderedCommands).length + '，模式总数: ' + totalPatterns);
	if (!CHECK_ONLY) {
		fs.writeFileSync(path.join(__dirname, 'last-build-report.json'),
			JSON.stringify({ chVersion, updatedAt: UPDATE_AT, stats, commands: Object.keys(orderedCommands) }, null, 2));
	}
}

main();
