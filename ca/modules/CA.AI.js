/**
 * AI 助手（DeepSeek）模块
 *
 * 提供：
 *   1. DeepSeek Chat Completions API 调用（OpenAI 兼容格式，默认 https://api.deepseek.com）
 *   2. 结构化提示词与响应解析：生成指令 / 报错纠错 / 需求不明确时反问澄清（question）
 *   3. 聊天面板 UI：消息列表、快捷「纠错/解释当前命令」、结果一键插入输入框、选项快捷回复
 *   4. 设置项（API Key / 模型 / API 地址 / 上下文开关 / 测试连接）
 *
 * 设计要点：
 *   - 不自动修改用户的输入框：AI 给出建议命令后由用户点击「插入输入框」应用。
 *   - 所有网络请求在后台线程执行，UI 更新通过 G.ui 回到主线程。
 *   - 纯逻辑（提示词 / 响应解析 / 错误映射 / 请求构造）不依赖 Android，便于 Node 单测。
 */
({
	/* ================= 常量 ================= */
	DEFAULT_BASE_URL: "https://api.deepseek.com",
	DEFAULT_MODEL: "deepseek-chat",
	MODEL_LIST: [
		{ id: "deepseek-chat", name: "deepseek-chat（DeepSeek-V3，速度快，推荐）" },
		{ id: "deepseek-reasoner", name: "deepseek-reasoner（深度思考，推理更严谨）" }
	],
	MAX_HISTORY: 16,
	REQUEST_TIMEOUT: 90000,
	MAX_TOKENS: 1024,

	/* ================= 状态 ================= */
	history: [], // [{role:"user"|"assistant", content:"..."}]
	last: null, // 最近一次解析后的 AI 结果
	busy: false, // 是否正在请求
	ui: null, // 面板 UI 引用

	/* ================= 配置 ================= */
	getConfig: function () {
		var s = (typeof CA !== "undefined" && CA.settings) || {};
		return {
			apiKey: String(s.aiApiKey || "").trim(),
			baseUrl: String(s.aiBaseUrl || this.DEFAULT_BASE_URL).trim().replace(/\/+$/, ""),
			model: String(s.aiModel || this.DEFAULT_MODEL).trim(),
			sendContext: s.aiSendContext !== false,
			temperature: 0.2,
			timeout: this.REQUEST_TIMEOUT
		};
	},
	chatUrl: function (baseUrl) {
		var u = String(baseUrl || this.DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
		if (/\/chat\/completions$/i.test(u)) return u;
		return u + "/chat/completions";
	},

	/* ================= 提示词 ================= */
	detectScene: function (text) {
		var s = String(text || "").trim();
		if (!s) return "generate";
		if (/^\/[a-z?]/i.test(s)) return "fix";
		// 形如 "give @s diamond 1" 的裸命令（没有斜杠）也按纠错处理
		if (/^[a-z?][a-z0-9_]*\s+[^\u4e00-\u9fa5]/i.test(s) && /[@~^\[{]/.test(s)) return "fix";
		return "generate";
	},
	sceneName: function (scene) {
		return { fix: "纠错/检查命令", explain: "解释命令", generate: "生成指令" }[scene] || "生成指令";
	},
	/**
	 * 收集上下文：当前版本模式、输入框内容、内置解析器提示、可用指令列表
	 */
	collectContext: function () {
		var ctx = {
			current: "",
			hint: "",
			commands: [],
			versionId: "26.70",
			versionText: "26.70（基岩版 26.70 / 26.71 至深寒意）"
		};
		var conf;
		try { conf = this.getConfig(); } catch (e) { conf = { sendContext: true }; }
		try {
			if (typeof CA !== "undefined" && CA.Library && CA.Library.versionPacks) {
				var info = CA.Library.versionPackInfo();
				ctx.versionId = info.id;
				ctx.versionText = info.id + (info.name ? "（" + info.name + "）" : "");
			}
		} catch (e) { /* 使用默认版本文案 */ }
		try {
			if (typeof CA !== "undefined" && CA.cmd && CA.cmd.getText) {
				ctx.current = String(CA.cmd.getText() || "").trim();
			}
		} catch (e) { ctx.current = ""; }
		try {
			// 内置解析器对当前输入给出的错误/提示（取最后一条提示的最后一行）
			if (ctx.current && typeof CA !== "undefined" && CA.IntelliSense && CA.IntelliSense.prompt
				&& CA.IntelliSense.prompt.length && (!CA.settings || CA.settings.commandEngine !== "chelper")) {
				var pp = CA.IntelliSense.prompt[CA.IntelliSense.prompt.length - 1];
				var txt = String(pp || "");
				var lines = txt.split("\n");
				var msg = lines.length > 1 ? lines[lines.length - 1].trim() : "";
				if (msg && msg.length <= 200) ctx.hint = msg;
			}
		} catch (e) { /* 忽略解析器提示 */ }
		try {
			if (conf.sendContext && typeof CA !== "undefined" && CA.IntelliSense && CA.IntelliSense.library
				&& CA.IntelliSense.library.commands) {
				var lib = CA.IntelliSense.library;
				var names = [];
				for (var k in lib.commands) {
					if (!Object.prototype.hasOwnProperty.call(lib.commands, k)) continue;
					if (k === "?" || (lib.commands[k] && lib.commands[k].alias)) continue;
					names.push(k);
				}
				names.sort();
				ctx.commands = names;
			}
		} catch (e) { /* 忽略命令列表 */ }
		return ctx;
	},
	buildSystemPrompt: function (scene, ctx) {
		ctx = ctx || {};
		var lines = [];
		lines.push("你是「命令助手」App 内置的 Minecraft 基岩版（Bedrock Edition）命令专家，帮助中文玩家编写、纠错和解释命令。");
		lines.push("");
		lines.push("【当前环境】");
		lines.push("- 目标游戏：Minecraft 基岩版（Bedrock Edition）");
		lines.push("- 命令版本模式：" + (ctx.versionText || "未知"));
		if (ctx.commands && ctx.commands.length) {
			lines.push("- 当前命令库支持的指令（不要使用列表之外的指令）：" + ctx.commands.join("、"));
		}
		if (ctx.current) lines.push("- 用户输入框中的现有文本：" + ctx.current);
		if (ctx.hint) lines.push("- 内置解析器的检查提示：" + ctx.hint);
		lines.push("");
		lines.push("【基岩版命令要点】");
		lines.push("1. 指令以 / 开头，使用英文半角符号；坐标必须写全 x y z 三个值（如 ~ ~1 ~ 或 ^ ^ ^）。");
		lines.push("2. 目标选择器：@s（自己）、@p（最近玩家）、@a（所有玩家）、@r（随机玩家）、@e（所有实体）、@n（最近的非濒死实体），可带 [type=..., name=..., tag=..., c=...] 等参数。");
		lines.push("3. 方块状态用方括号，例如 setblock ~ ~ ~ oak_stairs [\"weirdo_direction\"=1]；物品组件/实体 NBT 用花括号，例如 give @s diamond_sword 1 0 {\"minecraft:enchantments\":{...}}。");
		lines.push("4. /execute 使用基岩版新语法（execute as <目标> at @s run <指令>）；不要使用仅 Java 版存在的命令或语法（如 /data、/attribute、/bossbar 等）。");
		lines.push("5. 只使用真实存在的方块/物品/实体/效果 ID；不确定的 ID 或数值不要编造。");
		lines.push("6. 只给出当前版本可用的完整指令；必要时给出 1-2 条备选。");
		lines.push("");
		if (scene === "fix") {
			lines.push("【本次任务：检查并纠正命令】用户给出的命令可能存在语法、参数、ID 或用法错误。请逐条列出发现的问题（issues），并给出修正后的完整命令（action=command）。如果信息不足以确定正确写法，可以用 action=question 向用户澄清。");
		} else if (scene === "explain") {
			lines.push("【本次任务：解释命令】用简短中文说明这条命令的作用和各个参数的含义，action=answer，不要输出新命令。");
		} else {
			lines.push("【本次任务：把需求变成指令】需求明确时，直接给出可执行的完整指令（action=command）。需求缺少关键信息时（例如没说目标实体、坐标、物品/效果名称、数量或时长等），不要猜测，action 用 question，只提出一个最关键、最简短的澄清问题，并可给出 2-4 个 options 供用户快速点选。");
		}
		lines.push("");
		lines.push("【输出格式】只输出一个严格的 JSON 对象，不要输出 markdown 代码块、解释段落或任何多余文字：");
		lines.push('{"action":"command|question|answer","command":"完整指令（action=command 时填写，以 / 开头）","commands":["备选指令（可选）"],"explanation":"简短中文说明","question":"向用户提出的问题（action=question 时填写）","options":["选项1","选项2"],"issues":["发现的问题（纠错时填写）"]}');
		lines.push("所有内容用中文；没有对应内容时省略该字段；command 必须是可直接在游戏聊天栏执行的完整指令。");
		return lines.join("\n");
	},
	buildUserMessage: function (text, scene, ctx) {
		ctx = ctx || {};
		var lines = [];
		lines.push("场景：" + this.sceneName(scene));
		if (ctx.current) lines.push("输入框中的命令：" + ctx.current);
		if (ctx.hint) lines.push("解析器提示：" + ctx.hint);
		lines.push("用户输入：" + String(text || "").trim());
		return lines.join("\n");
	},
	buildMessages: function (text, scene, ctx, history) {
		var messages = [{ role: "system", content: this.buildSystemPrompt(scene, ctx) }];
		var hist = Array.isArray(history) ? history : this.history;
		// 不包含刚加入的最后一条用户消息（避免重复）
		if (hist.length && hist[hist.length - 1].role === "user" && hist[hist.length - 1].content !== text) {
			hist = hist.slice(0, -1);
		} else if (hist.length && hist[hist.length - 1].role === "user") {
			hist = hist.slice(0, -1);
		}
		hist = hist.slice(Math.max(0, hist.length - this.MAX_HISTORY));
		for (var i = 0; i < hist.length; i++) {
			messages.push({ role: hist[i].role, content: hist[i].content });
		}
		messages.push({ role: "user", content: this.buildUserMessage(text, scene, ctx) });
		return messages;
	},

	/* ================= 请求构造 / 发送 ================= */
	buildRequest: function (messages, conf, extra) {
		var body = {
			model: conf.model || this.DEFAULT_MODEL,
			messages: messages,
			temperature: conf.temperature === undefined ? 0.2 : conf.temperature,
			max_tokens: this.MAX_TOKENS,
			stream: false
		};
		if (extra) {
			for (var k in extra) {
				if (Object.prototype.hasOwnProperty.call(extra, k)) body[k] = extra[k];
			}
		}
		return {
			url: this.chatUrl(conf.baseUrl),
			headers: {
				"Authorization": "Bearer " + (conf.apiKey || ""),
				"Content-Type": "application/json; charset=utf-8",
				"Accept": "application/json"
			},
			body: JSON.stringify(body),
			timeout: conf.timeout || this.REQUEST_TIMEOUT
		};
	},
	/**
	 * 执行 HTTP POST（Android 平台上走 java.net.HttpURLConnection）。
	 * 返回值：{status:number, body:string}；网络层异常直接 throw。
	 */
	_httpPostJson: function (url, headers, body, timeoutMs) {
		if (typeof java === "undefined" || !java || !java.net || !java.net.URL) {
			throw new Error("当前环境不支持网络请求");
		}
		var conn = new java.net.URL(String(url)).openConnection();
		conn.setConnectTimeout(15000);
		conn.setReadTimeout(timeoutMs || this.REQUEST_TIMEOUT);
		conn.setRequestMethod("POST");
		conn.setDoOutput(true);
		conn.setDoInput(true);
		conn.setUseCaches(false);
		for (var k in headers) {
			if (Object.prototype.hasOwnProperty.call(headers, k)) conn.setRequestProperty(k, String(headers[k]));
		}
		var os = conn.getOutputStream();
		os.write(new java.lang.String(String(body)).getBytes("UTF-8"));
		os.flush();
		os.close();
		var code = Number(conn.getResponseCode());
		var stream = null;
		try {
			stream = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
		} catch (e) { stream = null; }
		var text = "";
		if (stream) {
			var br = new java.io.BufferedReader(new java.io.InputStreamReader(stream, "UTF-8"));
			var lines = [], line;
			while ((line = br.readLine()) !== null) lines.push(String(line));
			try { br.close(); } catch (e) { }
			try { stream.close(); } catch (e) { }
			text = lines.join("\n");
		}
		try { conn.disconnect(); } catch (e) { }
		return { status: code, body: text };
	},
	/**
	 * 发送请求并解析响应正文；HTTP 错误转为带中文说明的 Error。
	 */
	request: function (req) {
		var res;
		try {
			res = this._httpPostJson(req.url, req.headers, req.body, req.timeout);
		} catch (e) {
			// 网络层异常（无网络、DNS 失败、超时等）
			var msg = String(e && e.message ? e.message : e);
			if (/timeout|timed out/i.test(msg)) throw new Error("请求超时，请检查网络后重试");
			if (/UnknownHost|Unable to resolve host|Name or service not known/i.test(msg)) throw new Error("无法连接服务器，请检查网络或 API 地址");
			throw new Error("网络请求失败：" + msg);
		}
		var code = Number(res && res.status || 0);
		var raw = String(res && res.body || "");
		if (code < 200 || code >= 300) {
			throw new Error(this.parseApiError(code, raw));
		}
		var data;
		try {
			data = JSON.parse(raw);
		} catch (e) {
			throw new Error("AI 返回了无法解析的数据：" + raw.slice(0, 120));
		}
		if (data && data.error) {
			throw new Error(this.parseApiError(code, raw));
		}
		var choice = data && data.choices && data.choices[0];
		var content = "";
		if (choice && choice.message) {
			if (typeof choice.message.content === "string") content = choice.message.content;
			else if (Array.isArray(choice.message.content)) {
				content = choice.message.content.map(function (x) { return x && x.text || ""; }).join("");
			}
			// 推理模型可能只给出 reasoning_content（极少见）：退而求其次
			if (!content && typeof choice.message.reasoning_content === "string") {
				content = choice.message.reasoning_content;
			}
		}
		if (!content) throw new Error("AI 没有返回内容，请稍后重试");
		return { content: content, raw: data, usage: data.usage || null };
	},
	parseApiError: function (status, body) {
		var code = Number(status) || 0;
		var detail = "";
		try {
			var j = JSON.parse(String(body || ""));
			if (j && j.error) detail = String(j.error.message || j.error.type || j.error || "");
			else if (j && j.message) detail = String(j.message);
		} catch (e) {
			detail = String(body || "").replace(/\s+/g, " ").slice(0, 200);
		}
		var map = {
			400: "请求格式有误（400）",
			401: "API Key 无效或未填写（401），请到 设置 → AI 助手 检查",
			402: "DeepSeek 账户余额不足（402），请充值后重试",
			403: "没有访问权限（403），请检查 API Key 与模型权限",
			404: "接口地址不存在（404），请检查 API 地址",
			422: "请求参数错误（422）",
			429: "请求过于频繁（429），请稍后再试",
			500: "DeepSeek 服务器内部错误（500），请稍后重试",
			502: "DeepSeek 服务网关异常（502），请稍后重试",
			503: "DeepSeek 服务繁忙（503），请稍后重试"
		};
		var msg = map[code] || ("请求失败（HTTP " + code + "）");
		if (detail) msg += "：" + detail;
		return msg;
	},

	/* ================= 响应解析 ================= */
	_tryJson: function (s) {
		try {
			var o = JSON.parse(s);
			if (o && typeof o === "object" && !Array.isArray(o)) return o;
		} catch (e) { }
		return null;
	},
	/**
	 * 把模型返回的文本解析成统一结构：
	 * {action, command, commands, explanation, question, options, issues, raw, structured}
	 * 兼容：纯 JSON、```json 代码块、前后带说明的 JSON、纯文本命令、纯文本回答
	 */
	parseResponse: function (content) {
		var raw = content === undefined || content === null ? "" : String(content);
		var text = raw.trim();
		var obj = this._tryJson(text);
		if (!obj) {
			var m = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
			if (m) obj = this._tryJson(m[1].trim());
		}
		if (!obj) {
			var a = text.indexOf("{"), b = text.lastIndexOf("}");
			if (a >= 0 && b > a) obj = this._tryJson(text.slice(a, b + 1));
		}
		if (obj) {
			var out = {
				action: String(obj.action || "").toLowerCase().trim(),
				command: typeof obj.command === "string" ? obj.command.trim() : "",
				commands: Array.isArray(obj.commands) ? obj.commands.map(function (x) { return String(x).trim(); }).filter(Boolean) : [],
				explanation: typeof obj.explanation === "string" ? obj.explanation.trim() : "",
				question: typeof obj.question === "string" ? obj.question.trim() : "",
				options: Array.isArray(obj.options) ? obj.options.map(function (x) { return String(x).trim(); }).filter(Boolean).slice(0, 6) : [],
				issues: Array.isArray(obj.issues) ? obj.issues.map(function (x) { return String(x).trim(); }).filter(Boolean).slice(0, 8) : [],
				raw: raw,
				structured: true
			};
			// 补全 command 开头的斜杠
			if (out.command && !/^\//.test(out.command) && /^[a-z?][a-z0-9_]*(\s|$)/i.test(out.command)) {
				out.command = "/" + out.command;
			}
			out.commands = out.commands.map(function (c) {
				return (!/^\//.test(c) && /^[a-z?][a-z0-9_]*(\s|$)/i.test(c)) ? "/" + c : c;
			});
			if (["command", "question", "answer"].indexOf(out.action) < 0) {
				out.action = out.command ? "command" : (out.question ? "question" : "answer");
			}
			if (out.action === "command" && !out.command && out.commands.length) {
				out.command = out.commands.shift();
			}
			if (out.action === "question" && !out.question && out.explanation) {
				out.question = out.explanation;
				out.explanation = "";
			}
			return out;
		}
		// 纯文本兜底
		if (/^\/[a-z?]/i.test(text)) {
			return {
				action: "command", command: text, commands: [], explanation: "", question: "",
				options: [], issues: [], raw: raw, structured: false
			};
		}
		return {
			action: "answer", command: "", commands: [], explanation: text || "（AI 没有返回内容）", question: "",
			options: [], issues: [], raw: raw, structured: false
		};
	},
	/** 把解析后的结果格式化成聊天气泡文本 */
	formatReply: function (p) {
		if (!p) return "（无结果）";
		var lines = [];
		if (p.action === "question") {
			lines.push(p.question || "能再补充一下你的需求吗？");
			if (p.options && p.options.length) {
				lines.push("");
				lines.push("可以直接回复：" + p.options.join(" / "));
			}
			if (p.explanation) { lines.push(""); lines.push(p.explanation); }
		} else if (p.action === "command") {
			if (p.command) lines.push("建议指令：\n" + p.command);
			else lines.push("（没有得到有效指令）");
			if (p.issues && p.issues.length) {
				lines.push("");
				lines.push("发现的问题：");
				for (var i = 0; i < p.issues.length; i++) lines.push("· " + p.issues[i]);
			}
			if (p.commands && p.commands.length) {
				lines.push("");
				lines.push("备选：");
				for (var j = 0; j < p.commands.length; j++) lines.push(p.commands[j]);
			}
			if (p.explanation) { lines.push(""); lines.push(p.explanation); }
		} else {
			lines.push(p.explanation || p.raw || "（无内容）");
			if (p.issues && p.issues.length) {
				lines.push("");
				lines.push("发现的问题：");
				for (var k = 0; k < p.issues.length; k++) lines.push("· " + p.issues[k]);
			}
		}
		return lines.join("\n");
	},

	/* ================= 发送流程 ================= */
	_showMissingKey: function () {
		Common.showOperateDialog([{
			text: "去设置 API Key",
			description: "在 设置 → AI 助手 中填写 DeepSeek API Key",
			onclick: function () {
				CA.showAISettings();
			}
		}, {
			text: "取消",
			onclick: function () { }
		}]);
	},
	_setBusy: function (busy) {
		this.busy = Boolean(busy);
		if (this.ui && this.ui.send) {
			try {
				this.ui.send.setText(this.busy ? "…" : "发送");
				this.ui.status.setText(this.busy ? "AI 正在思考…" : this._statusText());
			} catch (e) { /* 忽略 */ }
		}
	},
	_statusText: function () {
		var conf = this.getConfig();
		var parts = [];
		try {
			if (typeof CA !== "undefined" && CA.Library && CA.Library.versionModeName) {
				parts.push("版本 " + CA.Library.versionModeName());
			}
		} catch (e) { /* 忽略 */ }
		parts.push(conf.model);
		parts.push(conf.apiKey ? "DeepSeek 已配置" : "未配置 API Key（点此前往设置）");
		return parts.join(" · ");
	},
	/**
	 * 发送一条消息给 AI
	 * @param {string} text 用户输入
	 * @param {object} [options] {scene:"generate"|"fix"|"explain", silent:boolean}
	 * @returns {boolean} 是否已发起请求
	 */
	send: function (text, options) {
		options = options || {};
		var content = String(text === undefined || text === null ? "" : text).trim();
		if (!content) {
			if (!options.silent) Common.toast("请先输入内容");
			return false;
		}
		if (this.busy) {
			if (!options.silent) Common.toast("AI 正在思考中，请稍候…");
			return false;
		}
		var conf = this.getConfig();
		if (!conf.apiKey) {
			if (!options.silent) this._showMissingKey();
			return false;
		}
		var scene = options.scene || this.detectScene(content);
		var ctx = this.collectContext();
		var self = this;
		this.history.push({ role: "user", content: content, scene: scene, time: Date.now() });
		this._appendUser(content);
		this._setBusy(true);
		var messages = this.buildMessages(content, scene, ctx);
		var req = this.buildRequest(messages, conf);
		// AI 的 system/user 消息会携带上下文与指令列表
		Threads.run(function () {
			var result = null, error = null;
			try {
				result = self.request(req);
			} catch (e) {
				error = e;
			}
			G.ui(function () {
				self._handleReply(result, error, content, scene);
			});
		});
		return true;
	},
	_handleReply: function (result, error, userText, scene) {
		this.busy = false;
		if (error) {
			var msg = String(error && error.message ? error.message : error);
			this._setBusy(false);
			this._appendAssistant("请求失败：" + msg, null);
			// 失败的用户消息不保留在历史中，避免污染多轮上下文
			this.history.pop();
			return;
		}
		var parsed = this.parseResponse(result.content);
		parsed.scene = scene;
		parsed.time = Date.now();
		this.last = parsed;
		this.history.push({ role: "assistant", content: result.content });
		if (this.history.length > this.MAX_HISTORY * 2) {
			this.history = this.history.slice(this.history.length - this.MAX_HISTORY * 2);
		}
		this._setBusy(false);
		this._appendAssistant(this.formatReply(parsed), parsed);
	},
	/**
	 * 快捷动作：把当前输入框里的命令发给 AI 做纠错/解释
	 */
	_quickFix: function (scene) {
		var s = "";
		try { s = String(CA.cmd.getText() || "").trim(); } catch (e) { }
		if (!s) {
			Common.toast("输入框是空的，请先输入一条命令");
			return;
		}
		this.send(s, { scene: scene || "fix" });
	},
	_sendFromInput: function () {
		if (!this.ui || !this.ui.input) return;
		var s = "";
		try { s = String(this.ui.input.getText() || "").trim(); } catch (e) { }
		if (!s) {
			Common.toast("请先输入内容");
			return;
		}
		if (this.send(s)) {
			try { this.ui.input.setText(""); } catch (e) { }
		}
	},
	/** 清空对话记录与面板中的消息 */
	clear: function () {
		this.history = [];
		this.last = null;
		if (this.ui && this.ui.msgs) {
			try {
				this.ui.msgs.removeAllViews();
				this._appendWelcome();
			} catch (e) { erp(e); }
		}
		Common.toast("对话已清空");
	},
	/** 把 AI 给出的指令填入主输入框 */
	applyCommand: function (command) {
		if (!command) return;
		try {
			var c = String(command);
			CA.cmd.setText(c);
			CA.cmd.setSelection(c.length);
			if (CA.showGen && CA.showGen.activate) CA.showGen.activate(false);
			try {
				if (CA.settings.commandEngine === "chelper") CA.updateCHelperSuggest(c, c.length);
				else if (CA.settings.iiMode == 2 || CA.settings.iiMode == 3) CA.IntelliSense.proc(c, c.length);
			} catch (e) { /* 补全刷新失败不影响填入 */ }
			Common.toast("已填入输入框");
		} catch (e) {
			erp(e, true);
			Common.toast("无法填入输入框：" + e);
		}
	},
	/** 复制文本到剪贴板 */
	copyText: function (text) {
		try {
			Common.setClipboardText(String(text));
			Common.toast("已复制");
		} catch (e) { erp(e, true); }
	},
	_showMessageActions: function (parsed) {
		var self = this;
		var list = [];
		if (parsed.command) {
			list.push({
				text: "插入到输入框",
				description: parsed.command,
				onclick: function () { self.applyCommand(parsed.command); }
			});
			list.push({
				text: "复制指令",
				onclick: function () { self.copyText(parsed.command); }
			});
		}
		list.push({
			text: "复制全部内容",
			onclick: function () { self.copyText(self.formatReply(parsed)); }
		});
		list.push({ text: "取消", onclick: function () { } });
		Common.showOperateDialog(list);
	},
	/** 测试连接：发送一条极短的请求 */
	testConnection: function (callback) {
		var self = this, conf = this.getConfig();
		if (!conf.apiKey) {
			if (callback) callback("请先填写 DeepSeek API Key");
			return;
		}
		var req = this.buildRequest([
			{ role: "system", content: "你是连接测试助手。" },
			{ role: "user", content: "只回复：OK" }
		], conf, { max_tokens: 8, temperature: 0 });
		Threads.run(function () {
			var err = null;
			try {
				self.request(req);
			} catch (e) {
				err = String(e && e.message ? e.message : e);
			}
			G.ui(function () {
				if (callback) callback(err);
			});
		});
	},

	/* ================= 设置项 ================= */
	getSettingItems: function () {
		var self = this;
		var boolItem = function (id, name, description) {
			return {
				id: id,
				name: name,
				description: description,
				type: "boolean",
				get: function () { return CA.settings[this.id] !== false; },
				set: function (v) { CA.settings[this.id] = Boolean(v); }
			};
		};
		return [{
			type: "tag", name: "DeepSeek API"
		}, {
			name: "API Key",
			description: "在 platform.deepseek.com 创建；仅保存在本机配置中",
			type: "custom",
			get: function () {
				var k = String(CA.settings.aiApiKey || "").trim();
				if (!k) return "未设置";
				if (k.length <= 10) return "已设置（" + k.slice(0, 3) + "…）";
				return "已设置（" + k.slice(0, 5) + "…" + k.slice(-4) + "）";
			},
			onclick: function (fset) {
				Common.showInputDialog({
					title: "DeepSeek API Key",
					description: "在 https://platform.deepseek.com 的 API Keys 页面创建，形如 sk-xxxxxxxx。\n留空保存可清除已保存的 Key。",
					defaultValue: String(CA.settings.aiApiKey || ""),
					singleLine: true,
					inputType: G.InputType.TYPE_CLASS_TEXT | G.InputType.TYPE_TEXT_VARIATION_PASSWORD,
					callback: function (t) {
						CA.settings.aiApiKey = String(t || "").trim();
						CA.trySave();
						Common.toast(CA.settings.aiApiKey ? "API Key 已保存" : "已清除 API Key");
						if (fset) fset();
						return false;
					}
				});
			}
		}, {
			name: "模型",
			description: "deepseek-chat 速度快；deepseek-reasoner 先推理再回答，较慢",
			type: "custom",
			get: function () {
				var id = String(CA.settings.aiModel || self.DEFAULT_MODEL);
				for (var i = 0; i < self.MODEL_LIST.length; i++) {
					if (self.MODEL_LIST[i].id === id) return self.MODEL_LIST[i].name;
				}
				return id;
			},
			onclick: function (fset) {
				Common.showOperateDialog(self.MODEL_LIST.map(function (m) {
					return {
						text: m.name,
						onclick: function () {
							CA.settings.aiModel = m.id;
							CA.trySave();
							if (fset) fset();
						}
					};
				}));
			}
		}, {
			name: "API 地址",
			description: "默认 https://api.deepseek.com；也可填兼容 OpenAI 接口的地址",
			type: "custom",
			get: function () {
				return String(CA.settings.aiBaseUrl || self.DEFAULT_BASE_URL);
			},
			onclick: function (fset) {
				Common.showInputDialog({
					title: "API 地址",
					description: "填写 DeepSeek 或兼容 OpenAI 接口的服务地址。\n默认：https://api.deepseek.com",
					defaultValue: String(CA.settings.aiBaseUrl || self.DEFAULT_BASE_URL),
					singleLine: true,
					callback: function (t) {
						var v = String(t || "").trim();
						if (v && !/^https?:\/\//i.test(v)) v = "https://" + v;
						CA.settings.aiBaseUrl = v || self.DEFAULT_BASE_URL;
						CA.trySave();
						if (fset) fset();
						return false;
					}
				});
			}
		}, boolItem("aiSendContext", "随请求发送上下文", "附带当前命令版本与可用指令列表，让 AI 生成的指令更准确（推荐开启）"), {
			name: "测试连接",
			description: "向当前 API 地址发送一条极短的测试请求",
			type: "custom",
			get: function () {
				return String(CA.settings.aiApiKey || "").trim() ? "点击测试" : "请先填 Key";
			},
			onclick: function (fset) {
				Common.toast("正在测试连接…");
				self.testConnection(function (err) {
					if (err) Common.showTextDialog("连接失败：\n" + err);
					else Common.toast("连接成功，AI 可以使用了");
					if (fset) fset();
				});
			}
		}, {
			id: "aiShowEntry",
			name: "输入栏显示 AI 按钮",
			description: "关闭后仍可从主菜单与 /help 打开 AI 助手",
			type: "boolean",
			get: function () { return CA.settings.aiShowEntry !== false; },
			set: function (v) {
				CA.settings.aiShowEntry = Boolean(v);
				try {
					if (CA.aiBtn) CA.aiBtn.setVisibility(v ? G.View.VISIBLE : G.View.GONE);
				} catch (e) { /* 忽略 */ }
			}
		}, {
			type: "tag", name: "使用与隐私"
		}, {
			type: "text",
			get: function () {
				return "· AI 助手不会自动修改输入框，结果需点击「插入输入框」才会应用\n"
					+ "· API Key 会随「设置导出」一并导出，分享配置前请先清除\n"
					+ "· AI 生成的内容可能存在错误，重要指令请在游戏内验证";
			}
		}];
	},

	/* ================= 面板 UI ================= */
	show: function () {
		var self = this;
		G.ui(function () {
			try {
				if (self.ui && self.ui.popup && self.ui.popup.showing) return;
				self._buildPanel();
			} catch (e) { erp(e); }
		});
	},
	_buildPanel: function () {
		var self = this, ui = {};
		var root = new G.LinearLayout(ctx);
		root.setOrientation(G.LinearLayout.VERTICAL);
		Common.applyStyle(root, "message_bg");

		// —— 标题栏 ——
		var bar = new G.LinearLayout(ctx);
		bar.setOrientation(G.LinearLayout.HORIZONTAL);
		Common.applyStyle(bar, "bar_float");
		var title = new G.TextView(ctx);
		title.setText("AI 助手 · DeepSeek");
		title.setPadding(15 * G.dp, 12 * G.dp, 0, 12 * G.dp);
		title.setLayoutParams(new G.LinearLayout.LayoutParams(0, -1, 1.0));
		title.setGravity(G.Gravity.CENTER | G.Gravity.LEFT);
		Common.applyStyle(title, "textview_default", 3);
		bar.addView(title);
		var close = new G.TextView(ctx);
		close.setText("关闭");
		close.setGravity(G.Gravity.CENTER);
		close.setPadding(15 * G.dp, 12 * G.dp, 15 * G.dp, 12 * G.dp);
		close.setLayoutParams(new G.LinearLayout.LayoutParams(-2, -1));
		Common.applyStyle(close, "button_critical", 3);
		close.setOnClickListener(new G.View.OnClickListener({
			onClick: function (v) { try { ui.popup.exit(); } catch (e) { erp(e); } }
		}));
		bar.addView(close);
		root.addView(bar, new G.LinearLayout.LayoutParams(-1, -2));

		// —— 状态行（点击进入 AI 设置）——
		ui.status = new G.TextView(ctx);
		ui.status.setPadding(15 * G.dp, 6 * G.dp, 15 * G.dp, 4 * G.dp);
		ui.status.setLayoutParams(new G.LinearLayout.LayoutParams(-1, -2));
		Common.applyStyle(ui.status, "textview_prompt", 1);
		ui.status.setText(this._statusText());
		ui.status.setOnClickListener(new G.View.OnClickListener({
			onClick: function (v) {
				try {
					// 面板打开时点状态行：用操作菜单提供「打开设置 / 关闭」
					Common.showOperateDialog([{
						text: "AI 助手设置",
						description: "配置 API Key、模型与 API 地址",
						onclick: function () { CA.showAISettings(); }
					}, {
						text: "关闭面板",
						onclick: function () { try { ui.popup.exit(); } catch (e) { erp(e); } }
					}]);
				} catch (e) { erp(e); }
			}
		}));
		root.addView(ui.status);

		// —— 消息区 ——
		ui.scroll = new G.ScrollView(ctx);
		ui.scroll.setLayoutParams(new G.LinearLayout.LayoutParams(-1, 0, 1.0));
		ui.msgs = new G.LinearLayout(ctx);
		ui.msgs.setOrientation(G.LinearLayout.VERTICAL);
		ui.msgs.setPadding(10 * G.dp, 4 * G.dp, 10 * G.dp, 6 * G.dp);
		ui.scroll.addView(ui.msgs, new G.FrameLayout.LayoutParams(-1, -2));
		root.addView(ui.scroll);

		// —— 快捷按钮行 ——
		var quick = new G.LinearLayout(ctx);
		quick.setOrientation(G.LinearLayout.HORIZONTAL);
		quick.setPadding(10 * G.dp, 4 * G.dp, 10 * G.dp, 4 * G.dp);
		var addQuick = function (label, fn) {
			var b = new G.TextView(ctx);
			b.setText(label);
			b.setGravity(G.Gravity.CENTER);
			b.setPadding(5 * G.dp, 8 * G.dp, 5 * G.dp, 8 * G.dp);
			b.setLayoutParams(new G.LinearLayout.LayoutParams(0, -2, 1.0));
			Common.applyStyle(b, "button_reactive_auto", 1);
			b.setOnClickListener(new G.View.OnClickListener({
				onClick: function (v) { try { fn(); } catch (e) { erp(e); } }
			}));
			quick.addView(b);
		};
		addQuick("纠错当前命令", function () { self._quickFix("fix"); });
		addQuick("解释当前命令", function () { self._quickFix("explain"); });
		addQuick("清空对话", function () { self.clear(); });
		root.addView(quick, new G.LinearLayout.LayoutParams(-1, -2));

		// —— 输入行 ——
		var inputRow = new G.LinearLayout(ctx);
		inputRow.setOrientation(G.LinearLayout.HORIZONTAL);
		inputRow.setPadding(10 * G.dp, 2 * G.dp, 10 * G.dp, 8 * G.dp);
		ui.input = new G.EditText(ctx);
		ui.input.setHint("描述你想做什么，或粘贴一条出错的命令…");
		ui.input.setLayoutParams(new G.LinearLayout.LayoutParams(0, -2, 1.0));
		ui.input.setSingleLine(false);
		ui.input.setMaxLines(4);
		Common.applyStyle(ui.input, "edittext_default", 2);
		inputRow.addView(ui.input);
		ui.send = new G.TextView(ctx);
		ui.send.setText("发送");
		ui.send.setGravity(G.Gravity.CENTER);
		ui.send.setPadding(15 * G.dp, 10 * G.dp, 15 * G.dp, 10 * G.dp);
		ui.send.setLayoutParams(new G.LinearLayout.LayoutParams(-2, -2));
		Common.applyStyle(ui.send, "button_reactive_auto", 3);
		ui.send.setOnClickListener(new G.View.OnClickListener({
			onClick: function (v) { try { self._sendFromInput(); } catch (e) { erp(e); } }
		}));
		inputRow.addView(ui.send);
		root.addView(inputRow, new G.LinearLayout.LayoutParams(-1, -2));

		this.ui = ui;
		ui.popup = PopupPage.showDialog("ca.AI", root, -1, -1, false);
		ui.popup.on("exit", function () {
			self.ui = null;
		});

		// 恢复/初始化对话内容
		if (this.history.length) {
			for (var i = 0; i < this.history.length; i++) {
				var h = this.history[i];
				if (h.role === "user") {
					ui.msgs.addView(this._buildBubble("你：\n" + h.content, "user", null));
				} else {
					var p = this.parseResponse(h.content);
					this._addAssistantBubble(p, true);
				}
			}
			this._scrollToBottom(true);
		} else {
			this._appendWelcome();
		}
	},
	_buildBubble: function (text, role, parsed) {
		var self = this;
		var tv = new G.TextView(ctx);
		tv.setText(String(text));
		tv.setPadding(12 * G.dp, 8 * G.dp, 12 * G.dp, 8 * G.dp);
		tv.setLayoutParams(new G.LinearLayout.LayoutParams(-1, -2));
		Common.applyStyle(tv, role === "user" ? "textview_prompt" : "textview_default", 2);
		if (parsed && parsed.command) {
			tv.setOnClickListener(new G.View.OnClickListener({
				onClick: function (v) { try { self._showMessageActions(parsed); } catch (e) { erp(e); } }
			}));
		}
		return tv;
	},
	_scrollToBottom: function (after) {
		var ui = this.ui;
		if (!ui || !ui.scroll) return;
		var doScroll = function () {
			try { ui.scroll.fullScroll(G.View.FOCUS_DOWN); } catch (e) { /* 忽略 */ }
		};
		try {
			if (after) ui.scroll.post(doScroll);
			else doScroll();
		} catch (e) { /* 忽略 */ }
	},
	_appendWelcome: function () {
		var ui = this.ui;
		if (!ui || !ui.msgs) return;
		try {
			var tv = this._buildBubble(
				"AI：\n你好！我是 AI 助手（DeepSeek）。\n"
				+ "· 直接描述你想要的指令，例如「给自己一把锋利 5 的钻石剑」\n"
				+ "· 或粘贴一条报错的命令，我会帮你找出问题并给出修正\n"
				+ "· 需求不明确时我会先向你提问，回复即可继续\n"
				+ "· 生成结果后点击消息或按钮即可填入输入框", "assistant", null);
			ui.msgs.addView(tv);
		} catch (e) { erp(e); }
	},
	_appendUser: function (text) {
		var ui = this.ui;
		if (!ui || !ui.msgs) return;
		try {
			ui.msgs.addView(this._buildBubble("你：\n" + text, "user", null));
			this._scrollToBottom(true);
		} catch (e) { erp(e); }
	},
	_appendAssistant: function (formattedText, parsed) {
		var ui = this.ui;
		if (!ui || !ui.msgs) return;
		this._addAssistantBubble(parsed, false, formattedText);
	},
	/**
	 * 把一条 AI 回复加入面板（已存在时不重复添加）
	 */
	_addAssistantBubble: function (parsed, restoring, formattedText) {
		var self = this, ui = this.ui;
		if (!ui || !ui.msgs) return;
		try {
			var text = formattedText || (parsed ? this.formatReply(parsed) : "");
			var tv = this._buildBubble("AI：\n" + text, "assistant", parsed);
			ui.msgs.addView(tv);
			if (!restoring && parsed && parsed.command) {
				// 结果操作按钮行
				var row = new G.LinearLayout(ctx);
				row.setOrientation(G.LinearLayout.HORIZONTAL);
				row.setLayoutParams(new G.LinearLayout.LayoutParams(-1, -2));
				row.setPadding(0, 0, 0, 6 * G.dp);
				var mkBtn = function (label, fn) {
					var b = new G.TextView(ctx);
					b.setText(label);
					b.setGravity(G.Gravity.CENTER);
					b.setPadding(8 * G.dp, 6 * G.dp, 8 * G.dp, 6 * G.dp);
					b.setLayoutParams(new G.LinearLayout.LayoutParams(0, -2, 1.0));
					Common.applyStyle(b, "button_reactive_auto", 2);
					b.setOnClickListener(new G.View.OnClickListener({
						onClick: function (v) { try { fn(); } catch (e) { erp(e); } }
					}));
					row.addView(b);
				};
				mkBtn("插入输入框", function () { self.applyCommand(parsed.command); });
				mkBtn("复制指令", function () { self.copyText(parsed.command); });
				ui.msgs.addView(row);
			}
			if (!restoring && parsed && parsed.action === "question" && parsed.options && parsed.options.length) {
				// 澄清问题选项：点击即作为回复发送
				for (var i = 0; i < parsed.options.length; i++) {
					(function (opt) {
						var b = new G.TextView(ctx);
						b.setText("↳ " + opt);
						b.setPadding(15 * G.dp, 7 * G.dp, 15 * G.dp, 7 * G.dp);
						b.setLayoutParams(new G.LinearLayout.LayoutParams(-1, -2));
						b.setGravity(G.Gravity.CENTER | G.Gravity.LEFT);
						Common.applyStyle(b, "button_reactive_auto", 2);
						b.setOnClickListener(new G.View.OnClickListener({
							onClick: function (v) { try { self.send(opt); } catch (e) { erp(e); } }
						}));
						ui.msgs.addView(b);
					})(parsed.options[i]);
				}
			}
			this._scrollToBottom(true);
		} catch (e) { erp(e); }
	}
})
