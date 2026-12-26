#!/usr/bin/env node
/**
 * 命令库结构校验器
 *
 * 用法：
 *   node tools/validate-library.mjs [文件...]
 *
 * 校验项：
 *   - 顶层必需字段（name / author / uuid / version / require）
 *   - commands.patterns.params 的 type 是否在命令助手支持的类型内
 *   - suggestion / enum.list 引用的枚举是否存在
 *   - jsonPro 引用的 schema 是否存在
 *   - subcommand 引用的主命令是否存在
 *   - 重复的 pattern 签名（提示级别，不算错误）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patternSignature } from './lib/chelper-to-ca.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CA_DIR = path.resolve(__dirname, '..');
const LIB_DIR = path.join(CA_DIR, 'modules', 'builtinLibrarys');

export const VALID_PARAM_TYPES = new Set([
	'int', 'uint', 'float', 'relative', 'position', 'selector', 'plain', 'enum',
	'string', 'text', 'status', 'json', 'jsonPro', 'jsonc', 'nbt', 'rawjson',
	'command', 'subcommand', 'custom',
	// 旧库遗留的宽松类型（matchParam 的 default 分支会按普通 token 处理）
	'bool', 'integerRange',
]);

export function validateLibrary(lib, opts = {}) {
	const errors = [];
	const warnings = [];
	const labels = opts.label || 'library';
	const err = (m) => errors.push(labels + ': ' + m);
	const warn = (m) => warnings.push(labels + ': ' + m);

	for (const f of ['name', 'author', 'uuid', 'description']) {
		if (typeof lib[f] !== 'string' || !lib[f]) err('缺少必需字段 ' + f);
	}
	if (!Array.isArray(lib.version) || !lib.version.length) err('version 必须是数组');
	if (!lib.commands || typeof lib.commands !== 'object') {
		err('缺少 commands');
		return { errors, warnings };
	}
	if (!lib.enums || typeof lib.enums !== 'object') err('缺少 enums');

	const enums = lib.enums || {};
	// 基础枚举值检查
	for (const [k, v] of Object.entries(enums)) {
		if (!v || typeof v !== 'object') err('枚举 ' + k + ' 不是对象/数组');
	}

	// JSONSchema 是 JSONC，简单判断 schema 名是否存在
	let schemaRaw = '';
	try { schemaRaw = fs.readFileSync(path.join(LIB_DIR, 'JSONSchema.json'), 'utf-8'); } catch (_) { /* ignore */ }
	const hasSchema = (s) => new RegExp('"' + String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"\\s*:\\s*\\{').test(schemaRaw);

	const commandNames = Object.keys(lib.commands);
	const seenSigs = [];

	for (const cname of commandNames) {
		const cmd = lib.commands[cname];
		if (!cmd || typeof cmd !== 'object') { err('命令 ' + cname + ' 不是对象'); continue; }
		if (cmd.alias) {
			if (!(cmd.alias in lib.commands)) err('命令 ' + cname + ' 的别名目标不存在: ' + cmd.alias);
			continue;
		}
		if (!cmd.patterns || typeof cmd.patterns !== 'object' || !Object.keys(cmd.patterns).length) {
			err('命令 ' + cname + ' 没有 patterns');
			continue;
		}
		if (typeof cmd.description !== 'string' || !cmd.description) warn('命令 ' + cname + ' 缺少描述');
		const sigs = new Map();
		for (const [pname, pat] of Object.entries(cmd.patterns)) {
			const where = '命令 ' + cname + ' / 模式 ' + pname;
			if (!pat || !Array.isArray(pat.params)) { err(where + ' 的 params 不是数组'); continue; }
			pat.params.forEach((p, i) => {
				const w = where + ' / 参数#' + i + '(' + (p && p.name) + ')';
				if (!p || typeof p !== 'object') { err(w + ' 不是对象'); return; }
				if (!VALID_PARAM_TYPES.has(p.type)) err(w + ' 的类型无效: ' + p.type);
				if (p.type === 'plain') {
					if (typeof p.name !== 'string' || !p.name) err(w + ' plain 参数缺少 name');
					if (p.name && /\s/.test(p.name)) err(w + ' plain 参数的 name 含空白: ' + p.name);
				}
				if (p.suggestion) {
					if (typeof p.suggestion === 'string') {
						if (!(p.suggestion in enums)) err(w + ' 的 suggestion 引用了不存在的枚举: ' + p.suggestion);
					} else if (typeof p.suggestion !== 'object') {
						err(w + ' 的 suggestion 类型无效');
					}
				}
				if (p.type === 'enum') {
					if (typeof p.list === 'string') {
						if (!(p.list in enums)) err(w + ' 引用了不存在的枚举: ' + p.list);
					} else if (!p.list || typeof p.list !== 'object') {
						err(w + ' 缺少 list');
					}
				}
				if (p.type === 'jsonPro' && p.schema && !hasSchema(p.schema)) {
					err(w + ' 引用了不存在的 JSONSchema: ' + p.schema);
				}
				if (p.type === 'subcommand' && p.mainCommand && !(p.mainCommand in lib.commands)) {
					err(w + ' 的 mainCommand 不存在: ' + p.mainCommand);
				}
				if (p.type === 'status' && !p.subject) warn(w + ' 的 status 缺少 subject');
				if (p.type === 'custom' && (!p.input || !p.finish)) err(w + ' 的 custom 缺少 input/finish 正则');
				if (p.type === 'text' && i !== pat.params.length - 1) warn(w + ' 的 text 类型不在末尾，可能吞掉后续参数');
				if (p.optional === undefined && p.type === 'plain' && p.name) { /* plain 必填正常 */ }
			});
			const sig = patternSignature(pat);
			if (sigs.has(sig)) warn(where + ' 与 ' + sigs.get(sig) + ' 的签名重复: ' + sig);
			else sigs.set(sig, pname);
			seenSigs.push(cname + ':' + sig);
		}
	}

	// 枚举引用检查
	if (Array.isArray(lib.idlist)) {
		for (const it of lib.idlist) {
			if (!it || !it.list || !(it.list in enums)) err('idlist 引用了不存在的枚举: ' + (it && it.list));
		}
	}
	return { errors, warnings };
}

function main() {
	const files = process.argv.slice(2);
	const list = files.length ? files : [
		path.join(LIB_DIR, 'default.json'),
		path.join(LIB_DIR, 'versions', '1.21.json'),
	];
	let failed = 0;
	for (const f of list) {
		const lib = JSON.parse(fs.readFileSync(f, 'utf-8'));
		const label = path.relative(CA_DIR, f);
		const r = validateLibrary(lib, { label });
		const nCmd = Object.keys(lib.commands || {}).length;
		const nPat = Object.values(lib.commands || {}).reduce((n, c) => n + Object.keys(c.patterns || {}).length, 0);
		console.log('── ' + label + ' | 命令 ' + nCmd + ' | 模式 ' + nPat + ' | 枚举 ' + Object.keys(lib.enums || {}).length);
		if (r.errors.length) {
			failed += r.errors.length;
			console.log('  ✗ 错误 ' + r.errors.length + ' 条：');
			for (const e of r.errors.slice(0, 40)) console.log('    - ' + e);
			if (r.errors.length > 40) console.log('    ... 还有 ' + (r.errors.length - 40) + ' 条');
		} else {
			console.log('  ✓ 无结构错误');
		}
		if (r.warnings.length) {
			console.log('  ! 提示 ' + r.warnings.length + ' 条：');
			for (const w of r.warnings.slice(0, 10)) console.log('    - ' + w);
			if (r.warnings.length > 10) console.log('    ... 还有 ' + (r.warnings.length - 10) + ' 条');
		}
	}
	if (failed) {
		console.error('\n校验失败：共 ' + failed + ' 条错误');
		process.exit(1);
	}
	console.log('\n所有命令库校验通过');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
