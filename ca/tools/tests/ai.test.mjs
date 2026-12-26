/**
 * CA.AI 纯逻辑单测（不依赖 Android）
 * 运行：node --test tools/tests/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AI_PATH = path.resolve(__dirname, '../../modules/CA.AI.js');

/** 在隔离的 vm 上下文中加载 CA.AI 模块（返回对象字面量） */
function loadAI(extraGlobals = {}) {
	const src = fs.readFileSync(AI_PATH, 'utf-8');
	const sandbox = { console, ...extraGlobals };
	return vm.runInNewContext(src, sandbox);
}

test('parseResponse: 标准 JSON', () => {
	const ai = loadAI();
	const r = ai.parseResponse('{"action":"command","command":"/give @s diamond 1","explanation":"给一颗钻石"}');
	assert.equal(r.action, 'command');
	assert.equal(r.command, '/give @s diamond 1');
	assert.equal(r.explanation, '给一颗钻石');
	assert.equal(r.structured, true);
});

test('parseResponse: ```json 代码块包裹', () => {
	const ai = loadAI();
	const r = ai.parseResponse('当然可以：\n```json\n{"action":"command","command":"give @s diamond 1"}\n```\n希望有帮助');
	assert.equal(r.action, 'command');
	assert.equal(r.command, '/give @s diamond 1', '应自动补上斜杠');
});

test('parseResponse: 前后带说明文字的 JSON', () => {
	const ai = loadAI();
	const r = ai.parseResponse('好的，结果是 {"action":"answer","explanation":"这条命令用于传送"} 以上。');
	assert.equal(r.action, 'answer');
	assert.equal(r.explanation, '这条命令用于传送');
});

test('parseResponse: question 与 options', () => {
	const ai = loadAI();
	const r = ai.parseResponse('{"action":"question","question":"要给谁效果？","options":["自己","所有玩家"]}');
	assert.equal(r.action, 'question');
	assert.equal(r.question, '要给谁效果？');
	assert.deepEqual(Array.from(r.options), ['自己', '所有玩家']);
});

test('parseResponse: 缺少 action 时按字段推断', () => {
	const ai = loadAI();
	assert.equal(ai.parseResponse('{"command":"/kill @e[type=zombie]"}').action, 'command');
	assert.equal(ai.parseResponse('{"question":"目标是谁？"}').action, 'question');
	assert.equal(ai.parseResponse('{"explanation":"说明文字"}').action, 'answer');
});

test('parseResponse: command 在 commands 里时取第一条', () => {
	const ai = loadAI();
	const r = ai.parseResponse('{"action":"command","commands":["say a","say b"]}');
	assert.equal(r.command, '/say a');
	assert.deepEqual(Array.from(r.commands), ['/say b']);
});

test('parseResponse: 纯文本命令', () => {
	const ai = loadAI();
	const r = ai.parseResponse('/time set day');
	assert.equal(r.action, 'command');
	assert.equal(r.command, '/time set day');
	assert.equal(r.structured, false);
});

test('parseResponse: 纯文本回答', () => {
	const ai = loadAI();
	const r = ai.parseResponse('这条命令会让所有玩家进入旁观模式。');
	assert.equal(r.action, 'answer');
	assert.equal(r.explanation, '这条命令会让所有玩家进入旁观模式。');
});

test('parseResponse: 非法 JSON 不抛异常', () => {
	const ai = loadAI();
	const r = ai.parseResponse('{action: command, bad json');
	assert.equal(r.action, 'answer');
	assert.equal(typeof r.explanation, 'string');
});

test('detectScene: 识别纠错与生成', () => {
	const ai = loadAI();
	assert.equal(ai.detectScene('/give @s diamond'), 'fix');
	assert.equal(ai.detectScene('give @s diamond 1'), 'fix');
	assert.equal(ai.detectScene('给我一把带锋利 5 的钻石剑'), 'generate');
	assert.equal(ai.detectScene('把天气改成晴天'), 'generate');
	assert.equal(ai.detectScene(''), 'generate');
});

test('buildRequest: URL 拼接与请求头', () => {
	const ai = loadAI();
	const conf = { apiKey: 'sk-abc', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', timeout: 1000 };
	const req = ai.buildRequest([{ role: 'user', content: 'hi' }], conf);
	assert.equal(req.url, 'https://api.deepseek.com/chat/completions');
	assert.equal(req.headers.Authorization, 'Bearer sk-abc');
	assert.match(req.headers['Content-Type'], /application\/json/);
	const body = JSON.parse(req.body);
	assert.equal(body.model, 'deepseek-chat');
	assert.equal(body.stream, false);
	assert.deepEqual(body.messages, [{ role: 'user', content: 'hi' }]);

	// 已经带 /chat/completions 或 /v1 的地址
	assert.equal(ai.chatUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
	assert.equal(ai.chatUrl('https://x.cn/chat/completions'), 'https://x.cn/chat/completions');
	assert.equal(ai.chatUrl('https://x.cn/'), 'https://x.cn/chat/completions');
});

test('buildRequest: extra 覆盖 max_tokens', () => {
	const ai = loadAI();
	const req = ai.buildRequest([], { apiKey: 'k', baseUrl: 'https://a.b', model: 'm' }, { max_tokens: 8 });
	assert.equal(JSON.parse(req.body).max_tokens, 8);
});

test('buildSystemPrompt: 包含版本、指令清单、场景与 JSON 约束', () => {
	const ai = loadAI();
	const ctx = {
		versionText: '26.70（基岩版 26.70 / 26.71 至深寒意）',
		commands: ['give', 'summon', 'tp'],
		current: '/give @s diamon',
		hint: '未知物品',
	};
	const s = ai.buildSystemPrompt('fix', ctx);
	assert.match(s, /26\.70/);
	assert.match(s, /give、summon、tp/);
	assert.match(s, /\/give @s diamon/);
	assert.match(s, /未知物品/);
	assert.match(s, /JSON/);
	assert.match(s, /action/);
	assert.match(s, /检查并纠正命令/);
});

test('buildSystemPrompt: generate 与 explain 场景不同', () => {
	const ai = loadAI();
	const g = ai.buildSystemPrompt('generate', {});
	const e = ai.buildSystemPrompt('explain', {});
	assert.match(g, /把需求变成指令/);
	assert.match(g, /question/);
	assert.match(e, /解释命令/);
});

test('buildUserMessage: 包含场景与用户输入', () => {
	const ai = loadAI();
	const m = ai.buildUserMessage('给我一把剑', 'generate', { current: '/gi', hint: '找不到命令' });
	assert.match(m, /生成指令/);
	assert.match(m, /\/gi/);
	assert.match(m, /找不到命令/);
	assert.match(m, /给我一把剑/);
});

test('buildMessages: 历史按顺序拼接，且不重复最后一条用户消息', () => {
	const ai = loadAI();
	const history = [
		{ role: 'user', content: '我想要一把剑' },
		{ role: 'assistant', content: '{"action":"question","question":"什么材质？"}' },
		{ role: 'user', content: '钻石的' },
	];
	const msgs = ai.buildMessages('钻石的', 'generate', {}, history);
	assert.equal(msgs[0].role, 'system');
	assert.equal(msgs.length, 4, 'system + 前两轮 + 本次 user');
	assert.equal(msgs[1].content, '我想要一把剑');
	assert.equal(msgs[2].role, 'assistant');
	assert.match(msgs[3].content, /用户输入：钻石的/);
});

test('parseApiError: 常见状态码中文提示', () => {
	const ai = loadAI();
	assert.match(ai.parseApiError(401, '{"error":{"message":"Invalid API key"}}'), /401/);
	assert.match(ai.parseApiError(401, '{"error":{"message":"Invalid API key"}}'), /Invalid API key/);
	assert.match(ai.parseApiError(402, '{}'), /余额不足/);
	assert.match(ai.parseApiError(429, '{}'), /频繁/);
	assert.match(ai.parseApiError(503, 'busy'), /503/);
	assert.match(ai.parseApiError(418, 'teapot'), /HTTP 418/);
});

test('request: 正常响应解析出 content', () => {
	const ai = loadAI();
	ai._httpPostJson = () => ({
		status: 200,
		body: JSON.stringify({
			choices: [{ message: { role: 'assistant', content: '{"action":"answer","explanation":"ok"}' } }],
			usage: { total_tokens: 10 },
		}),
	});
	const r = ai.request({ url: 'u', headers: {}, body: '', timeout: 1 });
	assert.deepEqual(r.content, '{"action":"answer","explanation":"ok"}');
	assert.equal(r.usage.total_tokens, 10);
});

test('request: HTTP 错误转为中文 Error', () => {
	const ai = loadAI();
	ai._httpPostJson = () => ({ status: 401, body: '{"error":{"message":"Authentication Fails"}}' });
	assert.throws(() => ai.request({ url: 'u', headers: {}, body: '' }), /API Key 无效或未填写/);
});

test('request: 非 JSON 响应报错', () => {
	const ai = loadAI();
	ai._httpPostJson = () => ({ status: 200, body: '<html>gateway</html>' });
	assert.throws(() => ai.request({ url: 'u', headers: {}, body: '' }), /无法解析/);
});

test('request: 网络异常映射', () => {
	const ai = loadAI();
	ai._httpPostJson = () => { throw new Error('java.net.SocketTimeoutException: timeout'); };
	assert.throws(() => ai.request({ url: 'u', headers: {}, body: '' }), /请求超时/);
	ai._httpPostJson = () => { throw new Error('java.net.UnknownHostException: api.deepseek.com'); };
	assert.throws(() => ai.request({ url: 'u', headers: {}, body: '' }), /无法连接服务器/);
});

test('formatReply: 生成/纠错/提问三种展示', () => {
	const ai = loadAI();
	const commandText = ai.formatReply({
		action: 'command', command: '/give @s diamond 1', commands: ['/give @p diamond 1'],
		explanation: '给你钻石', issues: ['diamond 拼写错误'], question: '', options: [],
	});
	assert.match(commandText, /建议指令：\n\/give @s diamond 1/);
	assert.match(commandText, /diamond 拼写错误/);
	assert.match(commandText, /备选：\n\/give @p diamond 1/);
	assert.match(commandText, /给你钻石/);

	const questionText = ai.formatReply({
		action: 'question', question: '给谁？', options: ['自己', '所有人'], explanation: '', command: '', commands: [], issues: [],
	});
	assert.match(questionText, /给谁？/);
	assert.match(questionText, /自己 \/ 所有人/);

	const answerText = ai.formatReply({ action: 'answer', explanation: '这条命令会传送到坐标', command: '', commands: [], issues: [], options: [], question: '' });
	assert.equal(answerText, '这条命令会传送到坐标');
});

test('send: 未配置 Key 时不发请求并提示', () => {
	const calls = [];
	const ai = loadAI({
		CA: { settings: {} },
		Common: { toast: (m) => calls.push(['toast', m]), showOperateDialog: (l) => calls.push(['dialog', l]) },
	});
	let requested = false;
	ai._httpPostJson = () => { requested = true; return { status: 200, body: '{}' }; };
	const ok = ai.send('给我一把剑');
	assert.equal(ok, false);
	assert.equal(requested, false);
	assert.equal(calls[0][0], 'dialog');
});

test('send → _handleReply: 成功的请求写入历史并解析', () => {
	const uiQueue = [];
	const ai = loadAI({
		CA: { settings: { aiApiKey: 'sk-test', aiSendContext: false } },
		Common: { toast: () => {} },
		G: { ui: (f) => f() },
		Threads: { run: (f) => f() },
	});
	ai._httpPostJson = () => ({
		status: 200,
		body: JSON.stringify({ choices: [{ message: { content: '{"action":"question","question":"给谁效果？","options":["自己","所有人"]}' } }] }),
	});
	const ok = ai.send('我想加个夜视效果');
	assert.equal(ok, true);
	assert.equal(ai.history.length, 2);
	assert.equal(ai.history[0].role, 'user');
	assert.equal(ai.history[1].role, 'assistant');
	assert.equal(ai.last.action, 'question');
	assert.equal(ai.last.question, '给谁效果？');
	assert.equal(ai.busy, false);
});

test('send → _handleReply: 请求失败时移除本轮用户消息', () => {
	const ai = loadAI({
		CA: { settings: { aiApiKey: 'sk-test', aiSendContext: false } },
		Common: { toast: () => {} },
		G: { ui: (f) => f() },
		Threads: { run: (f) => f() },
	});
	ai._httpPostJson = () => ({ status: 401, body: '{"error":{"message":"bad key"}}' });
	assert.equal(ai.send('给我一把剑'), true);
	assert.equal(ai.history.length, 0, '失败后历史中不应留下本次消息');
	assert.equal(ai.busy, false);
});

test('clear 清空历史', () => {
	const ai = loadAI({ Common: { toast: () => {} } });
	ai.history = [{ role: 'user', content: 'x' }];
	ai.last = { action: 'answer' };
	ai.clear();
	assert.equal(ai.history.length, 0);
	assert.equal(ai.last, null);
});

test('collectContext: 使用当前版本库与输入框内容', () => {
	const ai = loadAI({
		CA: {
			settings: { aiSendContext: true },
			Library: { versionPacks: { '26.70': {} }, versionPackInfo: () => ({ id: '26.70', name: '基岩版 26.70 / 26.71（至深寒意）' }) },
			cmd: { getText: () => '/give @s diamon' },
			IntelliSense: {
				prompt: ['/give @s diamon \n未知物品'],
				library: { commands: { give: { description: '给予物品' }, summon: { description: '召唤' }, tp: { alias: 'teleport' }, '?': { description: '帮助' } } },
			},
		},
	});
	const ctx = ai.collectContext();
	assert.equal(ctx.versionId, '26.70');
	assert.match(ctx.versionText, /至深寒意/);
	assert.equal(ctx.current, '/give @s diamon');
	assert.match(ctx.hint, /未知物品/);
	assert.deepEqual(Array.from(ctx.commands), ['give', 'summon']);
});
