#!/usr/bin/env node
/**
 * 方块状态包（states.json）更新工具
 *
 * 读取旧 states.json 与 CHelper 的 block.json（方块属性 + 属性说明），
 * 为旧包未覆盖的新方块补建分组：
 *   1. 属性集合与已有分组相同 → 直接把方块加入该分组的 context（复用现成 schema）。
 *   2. 否则新建分组：属性 schema 优先借用旧包同名属性，其次用 CHelper 的属性说明构造。
 *
 * 用法：node tools/build-states-26.mjs [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CA_DIR = path.resolve(__dirname, '..');
const LIB_DIR = path.join(CA_DIR, 'modules', 'builtinLibrarys');
const STATES_JSON = path.join(LIB_DIR, 'states.json');
const CH_BLOCK = path.join(__dirname, 'chelper', 'beta-26.70.26', 'id', 'block.json');
const CHECK_ONLY = process.argv.includes('--check');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf-8'));

function quoteKey(name) {
	return '"' + name + '"';
}

function schemaPropNames(group) {
	return Object.keys(group.schema || {}).map((k) => k.replace(/^"|"$/g, '')).sort();
}

function valueKey(v) {
	if (v === true) return 'true';
	if (v === false) return 'false';
	return String(v);
}

/** 旧包中「同名属性」的 schema 模板（取第一次出现的定义） */
function collectPropertyTemplates(groups) {
	const tpl = {};
	for (const g of groups) {
		for (const [k, v] of Object.entries(g.schema || {})) {
			const name = k.replace(/^"|"$/g, '');
			if (!(name in tpl) && v && v.list && Object.keys(v.list).length) tpl[name] = v;
		}
	}
	return tpl;
}

function buildPropertyInfo(blockJson) {
	const info = {};
	const desc = (blockJson.blockPropertyDescriptions || {});
	for (const item of desc.common || []) {
		if (!item || !item.propertyName) continue;
		info[item.propertyName] = {
			description: item.description || '',
			values: item.values || [],
		};
	}
	// block 级覆盖（针对个别方块）
	const blockOverrides = [];
	for (const item of desc.block || []) {
		if (!item || !item.blocks) continue;
		for (const b of item.blocks) blockOverrides.push({ block: b, properties: item.properties || [] });
	}
	return { info, blockOverrides };
}

function schemaForProperty(prop, blockName, oldTemplates, propInfo, blockOverrides) {
	const name = prop.name;
	// 1) 借用旧包同名属性（最完整，含值域与中文描述）
	if (oldTemplates[name]) {
		const copy = JSON.parse(JSON.stringify(oldTemplates[name]));
		const better = propInfo[name] && propInfo[name].description;
		if (better && (!copy.name || copy.name === '(待补充)' || copy.name === name)) copy.name = better;
		return copy;
	}

	// 2) CHelper 属性说明：common + 方块级覆盖
	let spec = propInfo[name];
	for (const o of blockOverrides) {
		if (o.block === blockName) {
			const hit = (o.properties || []).find((p) => p.propertyName === name);
			if (hit) spec = { description: hit.description || (spec && spec.description) || '', values: hit.values || [] };
		}
	}
	if (spec) {
		const list = {};
		for (const v of spec.values || []) {
			list[valueKey(v.valueName)] = String(v.description || '');
		}
		const valid = Array.isArray(prop.valid) && prop.valid.length ? prop.valid : null;
		if (!Object.keys(list).length && valid) {
			for (const v of valid) list[valueKey(v)] = '';
		}
		if (!Object.keys(list).length) {
			const dv = valueKey(prop.defaultValue);
			list[dv] = '[默认]';
		}
		return {
			name: spec.description || name,
			type: 'enum',
			list,
		};
	}

	// 3) 最后兜底：只给默认值
	const dv = valueKey(prop.defaultValue);
	return {
		name: name,
		type: 'enum',
		list: { [dv]: '[默认]' },
	};
}

function main() {
	const states = readJson(STATES_JSON);
	const chBlock = readJson(CH_BLOCK);
	const blockJson = { blockStateValues: chBlock.content.blockStateValues, blockPropertyDescriptions: chBlock.content.blockPropertyDescriptions };
	const groups = (states.states && states.states.block) || [];

	// 已覆盖方块
	const covered = new Set();
	const groupByProps = new Map();
	for (const g of groups) {
		g.context.forEach((b) => covered.add(b));
		const key = schemaPropNames(g).join('|');
		if (!groupByProps.has(key)) groupByProps.set(key, g);
	}

	const oldTemplates = collectPropertyTemplates(groups);
	const { info: propInfo, blockOverrides } = buildPropertyInfo(blockJson);

	let addedToExisting = 0;
	let newGroups = 0;
	let newBlocks = 0;
	const created = [];

	for (const blk of blockJson.blockStateValues) {
		if (!blk || !blk.name) continue;
		if (covered.has(blk.name)) continue;
		const props = blk.properties || [];
		if (!props.length) continue; // 无状态方块无需进入状态包
		newBlocks++;
		const sortedProps = [...props].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		const key = sortedProps.map((p) => p.name).join('|');
		if (groupByProps.has(key)) {
			groupByProps.get(key).context.push(blk.name);
			covered.add(blk.name);
			addedToExisting++;
			continue;
		}
		// 新建分组
		const schema = {};
		for (const p of sortedProps) {
			schema[quoteKey(p.name)] = schemaForProperty(p, blk.name, oldTemplates, propInfo, blockOverrides);
		}
		const g = {
			context: [blk.name],
			schema,
		};
		groups.push(g);
		groupByProps.set(key, g);
		covered.add(blk.name);
		newGroups++;
		created.push(blk.name);
	}

	const stamp = '2026-12-26';
	states.description = '感谢同为命令助手的CHelper开源了方块状态，本包进行了转换格式和补充。\n' +
		'同步至基岩版 26.70 / 26.71（至深寒意），新增方块状态由 CHelper 1.26.70.26 数据补全。\n' +
		'编译时间：' + stamp;
	states.version = [2, 0, 0];

	console.log('===== 方块状态包更新报告 =====');
	console.log('新方块（有状态）: ' + newBlocks + '，直接并入已有分组: ' + addedToExisting + '，新建分组: ' + newGroups);
	console.log('分组总数: ' + groups.length + '，覆盖方块: ' + covered.size);
	if (created.length) console.log('新建分组代表方块: ' + created.slice(0, 30).join(', ') + (created.length > 30 ? ' ...' : ''));

	if (!CHECK_ONLY) {
		fs.writeFileSync(STATES_JSON, JSON.stringify(states, null, 4) + '\n', 'utf-8');
		console.log('[write] ' + path.relative(CA_DIR, STATES_JSON));
	}
}

main();
