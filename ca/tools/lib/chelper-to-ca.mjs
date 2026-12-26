/**
 * CHelper 命令定义 → 命令助手（CA）命令定义 转换库
 *
 * 数据来源：Yancey2023/CHelper 的 CHelper-Resource 生成的 command/*.json
 * 目标格式：命令助手 Reforged 的 library.commands（patterns → params）
 *
 * 设计原则：
 * - 只做「语法层」转换：字面量、参数类型、可选性、枚举值、ID 建议。
 * - 描述文本尽量取 CHelper 的 brief/description，便于在补全面板中显示。
 * - 遇到无法映射的节点类型时退化为 string，保证不会生成非法结构。
 */

/** CHelper 节点类型 → 默认枚举表（无法从 node.key 推断时的兜底） */
export const TYPE_ENUM_KEYS = {
	Effect: 'effect',
	Enchant: 'enchant',
	EntityType: 'entity',
	EntityEquipmentSlot: 'entitySlot',
	Biome: 'biome',
	HudElement: 'hudElement',
	DamageCause: 'damageCause',
	BoolGameRule: 'gamerule_bool',
	IntGameRule: 'gamerule_int',
	Easing: 'cameraEasing',
	features: 'feature',
	featureRules: 'featureRule',
	Feature: 'feature',
	FeatureRule: 'featureRule',
	permission: 'inputPermission',
	controlsScheme: 'controlScheme',
};

/** CHelper <占位名: 类型> 的占位名 → 枚举表（节点没写 key 时的兜底） */
const NAME_ENUM_KEYS = {
	fogId: 'fog',
	preset: 'cameraPreset',
	structure: 'location',
	sound: 'sound',
	trackName: 'music',
	rule: null, // 交给 typeName 判定
	enchantmentName: 'enchant',
};

const STRING_SUGGESTION_NAMES = {
	loot_table: 'lootTable',
	slotType: 'entitySlot',
	fogId: 'fog',
	sound: 'sound',
	trackName: 'music',
	preset: 'cameraPreset',
	structure: 'location',
	enchantmentName: 'enchant',
};

/** 去掉多余空白与末尾句号 */
export function cleanDesc(s) {
	if (!s) return '';
	return String(s).replace(/\s+/g, ' ').trim().replace(/[。.]+$/, '');
}

/** 取一段简短描述（优先 brief 或 description 的第一句） */
export function shortDesc(node) {
	if (!node) return '';
	if (node.brief) return cleanDesc(node.brief);
	if (!node.description) return '';
	const d = cleanDesc(node.description);
	const p = d.split(/[；;]/)[0];
	return p.length > 24 ? p.slice(0, 24) + '…' : p;
}

/**
 * 把一行 CHelper 语法切成 token。
 * 支持：<name: type>、[name: type]、<a|b>、[a|b]、<time: int>D 这类带后缀的占位符、
 * 以及 [<tool>|mainhand|offhand: string] 这类带竖线选项的占位符。
 * @param {string} line 形如 "/weather <clear|rain|thunder> [duration: int]"
 * @returns {string[]}
 */
export function tokenizeSyntaxLine(line) {
	const s = String(line || '').trim().replace(/^\/+/, '');
	const tokens = [];
	let i = 0;
	const n = s.length;
	while (i < n) {
		if (s[i] === ' ' || s[i] === '\t') { i++; continue; }
		if (s[i] === '<' || s[i] === '[') {
			const open = s[i];
			const close = open === '<' ? '>' : ']';
			let depth = 0;
			let j = i;
			for (; j < n; j++) {
				if (s[j] === open) depth++;
				else if (s[j] === close) {
					depth--;
					if (depth === 0) break;
				}
			}
			let k = j + 1;
			// 占位符后紧跟的单位后缀（如 D / S / T / L）
			while (k < n && s[k] !== ' ' && s[k] !== '\t') k++;
			tokens.push(s.slice(i, k));
			i = k;
		} else {
			let j = i;
			while (j < n && s[j] !== ' ' && s[j] !== '\t') j++;
			tokens.push(s.slice(i, j));
			i = j;
		}
	}
	return tokens;
}

/**
 * 找到 token 对应的 node。CHelper 的 node 键可能是复合键（用 | 连接多个占位符写法）。
 */
export function findNode(nodeMap, token) {
	if (!nodeMap) return null;
	if (Object.prototype.hasOwnProperty.call(nodeMap, token)) return nodeMap[token];
	for (const key of Object.keys(nodeMap)) {
		if (key.includes('|') && key.split('|').some((part) => part === token)) {
			return nodeMap[key];
		}
	}
	// 带单位后缀的占位符（<time: int>D）找不到时尝试去掉后缀
	const stripped = token.replace(/([>\]])([A-Za-z]+)$/, '$1');
	if (stripped !== token && Object.prototype.hasOwnProperty.call(nodeMap, stripped)) {
		return nodeMap[stripped];
	}
	return null;
}

/**
 * 在 token 序列中匹配 node 键。
 * CHelper 的 BLOCK / ITEM 节点会把「方块名+方块状态」「物品+数量+数据」合成一个节点，
 * 同时 node 键里用空格写出完整片段（用 | 与其他写法分隔）。
 * 例如 setblock 的 node 键：
 *   "<tileName: Block>|<tileName: Block> <blockStates: block states>"
 * 遇到这种键时，需要连带消费后续 token。
 * @returns {{node:object|null, consumed:number}}
 */
export function matchNodeSequence(nodeMap, tokens, index) {
	const token = tokens[index];
	if (!nodeMap) return { node: null, consumed: 1 };

	const tryParts = (key) => {
		let best = null;
		for (const part of key.split('|')) {
			const pt = tokenizeSyntaxLine(part);
			if (!pt.length || pt.length > tokens.length - index) continue;
			let ok = true;
			for (let k = 0; k < pt.length; k++) {
				if (pt[k] !== tokens[index + k]) { ok = false; break; }
			}
			if (ok && pt.length > 1 && (!best || pt.length > best.len)) {
				best = { len: pt.length, node: nodeMap[key] };
			}
		}
		return best;
	};

	// 1) 优先检查「多 token 复合写法」
	let best = null;
	for (const key of Object.keys(nodeMap)) {
		if (!key.includes('|') && !key.includes(' ')) continue;
		const r = tryParts(key);
		if (r && (!best || r.len > best.len)) best = r;
	}
	if (best) {
		// 只有 BLOCK / ITEM 这类复合节点才允许多消费 token
		const t = best.node && best.node.type;
		if (t === 'BLOCK' || t === 'ITEM') return { node: best.node, consumed: best.len };
		// 其它类型：只取 node，不额外消费
		return { node: best.node, consumed: 1 };
	}

	// 2) 单 token 匹配（支持复合键中的单 token 写法）
	const node = findNode(nodeMap, token);
	return { node, consumed: 1 };
}

/**
 * 解析占位符 token
 * @returns {{optional:boolean, inner:string, name:string, typeName:string, suffix:string, choices:string[]}}
 */
export function parsePlaceholder(token) {
	const optional = token.startsWith('[');
	let inner = token;
	let suffix = '';
	if (token.startsWith('<')) {
		const end = token.indexOf('>');
		inner = end >= 0 ? token.slice(1, end) : token.slice(1);
		suffix = end >= 0 ? token.slice(end + 1) : '';
	} else if (token.startsWith('[')) {
		const end = token.lastIndexOf(']');
		inner = end >= 0 ? token.slice(1, end) : token.slice(1);
		suffix = end >= 0 ? token.slice(end + 1) : '';
	}
	let name = inner;
	let typeName = '';
	const idx = inner.indexOf(':');
	if (idx >= 0) {
		name = inner.slice(0, idx).trim();
		typeName = inner.slice(idx + 1).trim();
	}
	// 选项占位符，如 <add|remove>、[replace|append]、[<tool>|mainhand|offhand: string]
	let choices = [];
	if (inner.includes('|')) {
		const choicePart = idx >= 0 ? inner.slice(0, idx) : inner;
		choices = choicePart.split('|').map((x) => x.trim()).filter(Boolean);
	}
	return { optional, inner, name, typeName, suffix, choices };
}

function contentsToEnumList(contents) {
	const list = {};
	for (const c of contents || []) {
		if (!c || typeof c.name !== 'string') continue;
		list[c.name] = cleanDesc(c.description || c.brief || '');
	}
	return list;
}

function isChoicePlaceholder(ph) {
	// 全部选项都是字面量时才是纯枚举；[<tool>|mainhand|offhand: string] 这种
	// 「任意值 + 建议」写法要按 string + suggestion 处理
	return ph.choices.length > 1 && ph.choices.every((c) => !c.startsWith('<'));
}

function literalSuggestion(ctx, node, ph) {
	// 顺序：node.key → node.id → 占位名映射 → 类型映射
	if (node && node.key) return node.key;
	if (node && node.id) return node.id;
	if (NAME_ENUM_KEYS[ph.name]) return NAME_ENUM_KEYS[ph.name];
	if (STRING_SUGGESTION_NAMES[ph.name]) return STRING_SUGGESTION_NAMES[ph.name];
	if (TYPE_ENUM_KEYS[ph.typeName]) return TYPE_ENUM_KEYS[ph.typeName];
	return null;
}

/**
 * 把一个占位符（可能展开成多个 CA 参数）转换为 CA 参数数组。
 * @param {string} token
 * @param {object|null} node
 * @param {object} ctx { enums:Set<string>, allCommandNames:Array<{name,description}>, isLast:boolean }
 * @returns {Array<object>}
 */
export function tokenToParams(token, node, ctx) {
	const ph = parsePlaceholder(token);
	const optional = ph.optional;
	const displayName = shortDesc(node) || (ph.name && !/\|/.test(ph.name) ? ph.name : '参数');
	const base = { name: displayName };
	if (node && node.description) base.description = cleanDesc(node.description);
	if (optional) base.optional = true;

	// —— 选项型占位符：<add|remove> / [replace|append] / <clear|rain|thunder> ——
	if (isChoicePlaceholder(ph) || (ph.typeName === '' && ph.choices.length > 1)) {
		const list = node && node.contents ? contentsToEnumList(node.contents) : {};
		if (!Object.keys(list).length) {
			for (const c of ph.choices) {
				if (!c.startsWith('<')) list[c] = '';
			}
		}
		if (Object.keys(list).length) {
			return [{ ...base, type: 'enum', list, name: base.name || '选项' }];
		}
		return [{ ...base, type: 'string' }];
	}

	const nodeType = node && node.type ? node.type : 'STRING';

	switch (nodeType) {
		case 'TEXT': {
			// 带尖/方括号的 TEXT 占位（如 [verbose: verbose]）→ 可选字面量
			const nm = (node && node.data && node.data.name) || ph.name;
			const p = { type: 'plain', name: nm };
			if (node && (node.description || node.brief)) p.prompt = shortDesc(node);
			if (optional) p.optional = true;
			return [p];
		}

		case 'TARGET_SELECTOR':
			return [{ ...base, type: 'selector' }];

		case 'POSITION':
			return [{ ...base, type: 'position' }];

		case 'INTEGER': {
			const isUnsigned = node && typeof node.min === 'number' && node.min >= 0;
			return [{ ...base, type: isUnsigned ? 'uint' : 'int' }];
		}

		case 'FLOAT':
			return [{ ...base, type: 'float' }];

		case 'RELATIVE_FLOAT':
			return [{ ...base, type: 'relative' }];

		case 'BOOLEAN': {
			const list = {
				true: cleanDesc(node.descriptionTrue || '开启'),
				false: cleanDesc(node.descriptionFalse || '关闭'),
			};
			return [{ ...base, type: 'enum', list, name: base.name }];
		}

		case 'BLOCK': {
			// 命令助手里方块参数拆成：方块ID（string + block 建议）+ 方块状态（status，可选）
			const params = [{ ...base, type: 'string', suggestion: 'block' }];
			if (!node || node.nodeBlockType !== 1) {
				params.push({
					type: 'status',
					name: '方块状态',
					subject: 'block',
					optional: true,
				});
			}
			return params;
		}

		case 'ITEM': {
			// <物品ID> <数量> <数据值> [物品组件] / clear: <物品ID> <数据值> <数量>
			const itemType = node && node.nodeItemType === 1 ? 'clear' : 'give';
			if (itemType === 'clear') {
				return [
					{ ...base, type: 'string', suggestion: 'item' },
					{ type: 'int', name: '数据值', optional: true },
					{ type: 'uint', name: '数量', optional: true },
				];
			}
			return [
				{ ...base, type: 'string', suggestion: 'item' },
				{ type: 'uint', name: '数量', optional: true },
				{ type: 'int', name: '数据值', optional: true },
				{ type: 'json', name: '物品组件', component: 'item_component', optional: true },
			];
		}

		case 'STRING': {
			// 可以含空格的字符串（消息类）且为最后一个参数时，用 text 吞掉整段
			if (node && node.canContainSpace && ctx.isLast) {
				return [{ ...base, type: 'text' }];
			}
			return [{ ...base, type: 'string' }];
		}

		case 'INTEGER_WITH_UNIT': {
			const suffix = ph.suffix || '';
			const unitClass = suffix ? '[' + suffix + suffix.toLowerCase() + ']' : '[DdSsTt]?';
			return [{
				...base,
				type: 'custom',
				vtype: '数值',
				suffix: suffix || '',
				input: suffix ? '^(\\+|-)?(\\d+(' + suffix + suffix.toLowerCase() + ')?)?' : '^(\\+|-)?(\\d+[DdSsTt]?)?',
				finish: suffix ? '^(\\+|-)?\\d+' + unitClass : '^(\\+|-)?\\d+[DdSsTt]?',
			}];
		}

		case 'JSON': {
			if (node && node.key === 'rawtext' && ctx.hasSchema && ctx.hasSchema('rawtext')) {
				return [{ ...base, type: 'jsonPro', schema: 'rawtext' }];
			}
			return [{ ...base, type: 'json' }];
		}

		case 'COMMAND_NAME': {
			const list = {};
			for (const c of ctx.allCommandNames || []) list[c.name] = c.description || '';
			if (Object.keys(list).length) return [{ ...base, type: 'enum', list, name: base.name || '命令' }];
			return [{ ...base, type: 'string' }];
		}

		case 'COMMAND':
			return [{ ...base, type: 'command' }];

		case 'NAMESPACE_ID':
		case 'NORMAL_ID':
		default: {
			// 有 contents 的枚举
			if (node && Array.isArray(node.contents) && node.contents.length) {
				const list = contentsToEnumList(node.contents);
				// ignoreError（允许任意值），或占位符里带 <tool> 这类“任意值 + 建议”写法时：
				// 用 string + 内联 suggestion；其余用严格 enum
				if (node.ignoreError || ph.inner.indexOf('<') >= 0) {
					return [{ ...base, type: 'string', suggestion: list }];
				}
				return [{ ...base, type: 'enum', list }];
			}
			// 无 contents：string + 建议表
			const key = literalSuggestion(ctx, node, ph);
			if (key && ctx.enums && ctx.enums.has(key)) {
				return [{ ...base, type: 'string', suggestion: key }];
			}
			return [{ ...base, type: 'string' }];
		}
	}
}

/**
 * 生成命令助手的 pattern 签名（用于去重）：
 * 字面量保留，其余参数统一为 <>，不含 optional 标记
 */
export function patternSignature(pattern) {
	return (pattern.params || []).map((p) => {
		if (p.type === 'plain') return 'L:' + String(p.name || '').toLowerCase();
		return '<>';
	}).join(' ');
}

/**
 * 把 CHelper 单个命令定义转换为 CA commands 条目。
 * @param {string} cmdName 命令名（用于生成 pattern id）
 * @param {object} chCmd CHelper command/*.json 的内容
 * @param {object} ctx { enums:Set, allCommandNames:Array, hasSchema:Function }
 * @returns {{description:string, patterns:object}}
 */
export function convertCommand(cmdName, chCmd, ctx) {
	const nodeMap = chCmd.node || {};
	const patterns = {};
	const usedIds = new Set();
	let idx = 0;

	for (const line of chCmd.syntax || []) {
		let tokens = tokenizeSyntaxLine(line);
		if (!tokens.length) continue;
		// 去掉行首命令名（CHelper 的 syntax 行以 /命令 开头）
		const cmdNames = (chCmd.name || [cmdName]).map((x) => x.toLowerCase());
		if (tokens.length && (tokens[0].startsWith('/') || cmdNames.includes(tokens[0].toLowerCase()))) {
			tokens = tokens.slice(1);
		} else {
			// 形如 "/? <...>" 的解析结果可能不同，按首个 token 是否为命令名再判断一次
			if (cmdNames.includes(tokens[0].toLowerCase())) tokens = tokens.slice(1);
		}
		if (!tokens.length) continue;

		const params = [];
		for (let i = 0; i < tokens.length; i++) {
			const t = tokens[i];
			const isPlaceholder = t.startsWith('<') || t.startsWith('[');
			if (!isPlaceholder) {
				// 字面量
				const node = nodeMap[t] || null;
				const prompt = shortDesc(node);
				const p = { type: 'plain', name: t };
				if (prompt) p.prompt = prompt;
				params.push(p);
				continue;
			}
			const matched = matchNodeSequence(nodeMap, tokens, i);
			const isLast = i + matched.consumed === tokens.length;
			params.push(...tokenToParams(t, matched.node, { ...ctx, isLast }));
			// BLOCK / ITEM 复合节点会连带吃掉后续占位符（如 <blockStates>），避免重复生成参数
			i += matched.consumed - 1;
		}

		// 生成 pattern id：命令名 + 字面量 + 序号
		const literals = params.filter((p) => p.type === 'plain').map((p) => p.name).join('_');
		let base = cmdName + '_' + (literals || ('form' + (idx + 1)));
		base = base.replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/_$/, '');
		if (!base || usedIds.has(base)) base = cmdName + '_' + (idx + 1);
		let pid = base;
		let n = 2;
		while (usedIds.has(pid)) pid = base + '_' + (n++);
		usedIds.add(pid);
		idx++;

		patterns[pid] = {
			description: cleanDesc(chCmd.description || cmdName),
			params,
		};
	}

	return {
		description: cleanDesc(chCmd.description || cmdName),
		patterns,
	};
}

/**
 * 把 CHelper 命令转换为「仅包含尚未被旧库覆盖的 pattern」的新增条目
 * @returns {{addedPatterns:object, total:number, added:number}}
 */
export function diffCommand(cmdName, chCmd, existingCmd, ctx) {
	const converted = convertCommand(cmdName, chCmd, ctx);
	const existingSigs = new Set();
	if (existingCmd && existingCmd.patterns) {
		for (const pn of Object.keys(existingCmd.patterns)) {
			existingSigs.add(patternSignature(existingCmd.patterns[pn]));
		}
	}
	const addedPatterns = {};
	let added = 0;
	for (const pid of Object.keys(converted.patterns)) {
		const p = converted.patterns[pid];
		const sig = patternSignature(p);
		if (existingSigs.has(sig)) continue;
		existingSigs.add(sig);
		// pattern id 冲突时重命名
		let npid = pid;
		let i = 2;
		while (existingCmd && existingCmd.patterns && (npid in existingCmd.patterns || npid in addedPatterns)) {
			npid = pid + '_' + (i++);
		}
		// 与已追加的 pattern 的重复 id 也要避开
		while (npid in addedPatterns) npid = pid + '_' + (i++);
		addedPatterns[npid] = p;
		added++;
	}
	return { addedPatterns, total: Object.keys(converted.patterns).length, added };
}
