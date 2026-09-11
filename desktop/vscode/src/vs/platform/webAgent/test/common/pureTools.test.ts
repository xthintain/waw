/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 波1 纯函数工具族的单元断言（vscode mocha `suite`/`test` 惯例）。
// 主要覆盖「纯逻辑 + 注入式 handler」：
//   - misc trio: echo / calc / now
//   - web: searchSearxng（mock fetch）+ createWebSearchHandler 的空 query 分支 + createHttpFetchHandler
//   - session: normalizeSessionTitle / buildSessionTitleNudge / parseConversationSearchArgs
//   - plan/goal: 纯决策 + 提示词 + 摘要函数
// node 侧（KnowledgeGraphStore 落盘 / fs 围栏 / httpClient）见 ../node/pureNodeTools.test.ts。
import assert from 'assert';
import {
	createCalculatorHandler,
	createEchoHandler,
	createDatetimeHandler,
	echoTool,
	calculatorTool,
	datetimeTool,
} from '../../common/miscTools.js';
import {
	createHttpFetchHandler,
	createWebSearchHandler,
	searchSearxng,
	webSearchTool,
	httpFetchTool,
} from '../../common/webTools.js';
import {
	buildSessionTitleNudge,
	normalizeSessionTitle,
	parseConversationSearchArgs,
	setSessionTitleTool,
	searchConversationContextTool,
} from '../../common/sessionTools.js';
import {
	buildGoalContinuationPrompt,
	buildPlanContinuationPrompt,
	currentMustTodo,
	formatGoalStatusMessage,
	goalStatusLabel,
	inferPlanKind,
	mustCompleteAllDone,
	planSummaryForModel,
	parseUpdateGoalComplete,
	shouldContinueGoalPursuit,
	shouldContinuePlanPursuit,
	validateGoalObjective,
	validatePlanObjective,
	type PlanTodoItem,
	type SessionGoal,
	type SessionPlan,
} from '../../common/planGoalLogic.js';
import type { ToolContext } from '../../common/toolContract.js';

const EMPTY: ToolContext = { requestId: 'r', signal: new AbortController().signal };

suite('webAgent.pureTools.misc', () => {

	test('echo returns input text verbatim', async () => {
		const h = createEchoHandler();
		const r = await h({ text: 'hello 世界' }, EMPTY);
		assert.strictEqual(r.isError, undefined);
		assert.deepStrictEqual(r.content, [{ type: 'text', text: 'hello 世界' }]);
		assert.strictEqual(echoTool.name, 'misc::echo');
	});

	test('calc: add / sub / mul / div / div-by-zero / unknown-op', async () => {
		const h = createCalculatorHandler();
		assert.deepStrictEqual(await h({ a: 2, op: 'add', b: 3 }, EMPTY), { content: [{ type: 'text', text: '5' }] });
		assert.deepStrictEqual(await h({ a: 2, op: 'sub', b: 3 }, EMPTY), { content: [{ type: 'text', text: '-1' }] });
		assert.deepStrictEqual(await h({ a: 4, op: 'mul', b: 3 }, EMPTY), { content: [{ type: 'text', text: '12' }] });
		assert.deepStrictEqual(await h({ a: 7, op: 'div', b: 2 }, EMPTY), { content: [{ type: 'text', text: '3.5' }] });
		const dz = await h({ a: 1, op: 'div', b: 0 }, EMPTY);
		assert.strictEqual(dz.isError, true);
		assert.deepStrictEqual(dz.content, [{ type: 'text', text: 'division by zero' }]);
		const uo = await h({ a: 1, op: 'mod', b: 2 }, EMPTY);
		assert.strictEqual(uo.isError, true);
		assert.strictEqual((uo.content[0] as { text: string }).text, 'unknown op: mod');
		assert.strictEqual(calculatorTool.name, 'misc::calc');
	});

	test('now returns ISO date', async () => {
		const h = createDatetimeHandler();
		const before = Date.now();
		const r = await h({}, EMPTY);
		const text = (r.content[0] as { text: string }).text;
		assert.strictEqual(isNaN(Date.parse(text)), false);
		assert.ok(Date.parse(text) >= before - 1000);
		assert.strictEqual(datetimeTool.name, 'misc::now');
	});
});

suite('webAgent.pureTools.web', () => {

	test('searchSearxng maps results and clamps limit', async () => {
		const calls: string[] = [];
		const fetchImpl = async (url: string | URL | Request): Promise<Response> => {
			calls.push(String(url));
			return {
				ok: true,
				status: 200,
				json: async () => ({
					query: 'q',
					results: [
						{ title: 'a', url: 'http://a', content: 'long-content-that-gets'.repeat(60) },
						{ title: '', url: 'http://skip' },
						{ title: 'b', url: 'http://b', content: 'c2' },
						{ title: 'c', url: 'http://c' },
					],
				}),
			} as unknown as Response;
		};
		const resp = await searchSearxng('foo', { limit: 100, language: 'zh', fetchImpl, baseUrl: 'http://b' });
		assert.strictEqual(resp.query, 'q');
		assert.strictEqual(resp.count, 3); // 空 title 被过滤；limit 上限 20
		assert.strictEqual(resp.results[0].content!.length, 300); // content 截断到 300
		assert.ok(String(calls[0]).startsWith('http://b/search?q=foo'));
	});

	test('createWebSearchHandler: empty query is error', async () => {
		const h = createWebSearchHandler();
		const r = await h({ query: '   ' }, EMPTY);
		assert.strictEqual(r.isError, true);
		assert.deepStrictEqual(r.content, [{ type: 'text', text: JSON.stringify({ error: 'query is required' }, null, 2) }]);
		assert.strictEqual(webSearchTool.name, 'web::search');
	});

	test('createHttpFetchHandler trims body to BODY_LIMIT and prefixes status', async () => {
		const h = createHttpFetchHandler({
			get: async (url) => ({ status: 200, body: 'x'.repeat(5000) }),
		});
		const r = await h({ url: 'http://x' }, EMPTY);
		const text = (r.content[0] as { text: string }).text;
		assert.ok(text.startsWith('200\n'));
		assert.strictEqual(text.length, 2000 + 4); // '200\n' + 2000
		const err = await h({}, EMPTY);
		assert.strictEqual(err.isError, true);
		assert.strictEqual(httpFetchTool.name, 'web::fetch');
	});
});

suite('webAgent.pureTools.session', () => {

	test('normalizeSessionTitle collapses whitespace, enforces default & max len', () => {
		assert.deepStrictEqual(normalizeSessionTitle('  hello   world '), 'hello world');
		assert.deepStrictEqual(normalizeSessionTitle('新会话'), { error: 'title must not be the default placeholder' });
		assert.deepStrictEqual(normalizeSessionTitle(''), { error: 'title must not be empty' });
		assert.deepStrictEqual(normalizeSessionTitle(42 as unknown), { error: 'title must be a string' });
		const long = normalizeSessionTitle('a'.repeat(100));
		assert.strictEqual(typeof long, 'string');
		assert.strictEqual((long as string).length, 40);
	});

	test('buildSessionTitleNudge only when default title', () => {
		assert.ok(buildSessionTitleNudge('新会话') !== null);
		assert.ok(buildSessionTitleNudge(undefined) !== null);
		assert.strictEqual(buildSessionTitleNudge('我的会话'), null);
	});

	test('parseConversationSearchArgs normalizes enums & requires user/query', () => {
		const ctx: ToolContext = { requestId: 'r', signal: new AbortController().signal, userId: 'u', sessionId: 's' };
		const ok = parseConversationSearchArgs(
			{ query: '  foo  ', scope: 'all', source: 'llm', matchMode: 'any', roles: ['user'], includeArchived: true, limit: 10 },
			ctx,
		);
		assert.ok(ok.ok);
		if (!ok.ok) return;
		assert.strictEqual(ok.args.query, 'foo');
		assert.strictEqual(ok.args.scope, 'all');
		assert.strictEqual(ok.args.source, 'llm');
		assert.strictEqual(ok.args.includeArchived, true);
		assert.deepStrictEqual(ok.args.roles, ['user']);
		assert.strictEqual(ok.args.currentSessionId, 's');
		// 非法枚举回退 undefined
		const badScope = parseConversationSearchArgs({ query: 'q', scope: 'nope' }, ctx);
		assert.ok(badScope.ok && badScope.args.scope === undefined);
		// 缺 user / 空 query
		assert.strictEqual(parseConversationSearchArgs({ query: 'q' }, { requestId: 'r', signal: new AbortController().signal }).ok, false);
		const emptyQ = parseConversationSearchArgs({ query: '' }, ctx);
		assert.ok(!emptyQ.ok && emptyQ.error === 'query is required');
		assert.strictEqual(setSessionTitleTool.name, 'session::set_title');
		assert.strictEqual(searchConversationContextTool.name, 'session::search_context');
	});
});

suite('webAgent.pureTools.planGoal', () => {

	function makePlan(todos: Partial<PlanTodoItem>[]): SessionPlan {
		return {
			id: 'p1',
			sessionId: 's',
			kind: 'feature',
			title: 'T',
			objective: 'obj',
			status: 'active',
			planDir: '.waw/plans/p1',
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:00:00Z',
			todos: todos.map((t, i) => ({
				id: `t${i + 1}`,
				order: i + 1,
				title: `todo ${i + 1}`,
				mustComplete: true,
				status: t.status ?? 'pending',
				scaffoldStep: t.scaffoldStep,
				detailAnchor: `a${i + 1}`,
			})),
		};
	}

	test('plan: validate / kind inference / current item / all-done', () => {
		assert.strictEqual(validatePlanObjective('  x  '), 'x');
		assert.throws(() => validatePlanObjective(''));
		assert.strictEqual(inferPlanKind('fix the bug'), 'problem');
		assert.strictEqual(inferPlanKind('create project from zero'), 'project');
		assert.strictEqual(inferPlanKind('anything else'), 'feature');

		const plan = makePlan([{ status: 'in_progress' }, {}, {}]);
		assert.strictEqual(currentMustTodo(plan)!.id, 't1');
		assert.strictEqual(mustCompleteAllDone(plan.todos), false);
		assert.strictEqual(mustCompleteAllDone([{ status: 'completed' }, { status: 'skipped' }] as PlanTodoItem[]), true);

		const s = planSummaryForModel(plan);
		assert.strictEqual((s.plan as { mustCompleteProgress: string }).mustCompleteProgress, '0/3');
		const cur = (s.plan as { currentTodo: { id: string } }).currentTodo;
		assert.strictEqual(cur.id, 't1');
	});

	test('plan: shouldContinuePlanPursuit gates', () => {
		const plan = makePlan([{ status: 'in_progress' }, {}]);
		assert.strictEqual(shouldContinuePlanPursuit({ plan, iteration: 0, roundToolCalls: 1, aborted: false }).continue, true);
		assert.strictEqual(shouldContinuePlanPursuit({ plan: null, iteration: 0, roundToolCalls: 1, aborted: false }).continue, false);
		assert.strictEqual(shouldContinuePlanPursuit({ plan, iteration: 41, roundToolCalls: 1, aborted: false }).reason, 'max_iterations');
		assert.strictEqual(shouldContinuePlanPursuit({ plan, iteration: 1, roundToolCalls: 0, aborted: false }).reason, 'no_tool_calls');
	});

	test('plan: continuation prompt contains current todo', () => {
		const plan = makePlan([{ status: 'in_progress' }]);
		const p = buildPlanContinuationPrompt(plan);
		assert.ok(p.includes('<current_todo id="t1"'));
		assert.ok(p.includes('Progress: 0/1'));
	});

	test('goal: validate / labels / status message / continuation / parse complete', () => {
		assert.strictEqual(validateGoalObjective('  x '), 'x');
		assert.throws(() => validateGoalObjective(' '));

		const goal: SessionGoal = {
			objective: 'o',
			status: 'active',
			startedAt: 'x',
			updatedAt: 'x',
			tokensUsed: 5,
			timeUsedSeconds: 3,
			iterationCount: 1,
			tokenBudget: 10,
		};
		assert.strictEqual(goalStatusLabel(goal), '进行中');
		assert.strictEqual(goalStatusLabel({ ...goal, status: 'complete' }), '已达成');
		assert.ok(formatGoalStatusMessage(goal).includes('Token：5 / 10'));
		assert.ok(buildGoalContinuationPrompt(goal).includes('Tokens used: 5'));
		assert.ok(buildGoalContinuationPrompt(goal).includes('Tokens remaining: 5'));

		assert.strictEqual(parseUpdateGoalComplete({ isError: false, content: [{ type: 'text', text: JSON.stringify({ goal: { status: 'complete' } }) }] }), true);
		assert.strictEqual(parseUpdateGoalComplete({ isError: true, content: [{ type: 'text', text: 'no' }] }), false);

		assert.strictEqual(shouldContinueGoalPursuit({ goal, iteration: 0, roundToolCalls: 1, goalCompleted: false, aborted: false }).continue, true);
		assert.strictEqual(shouldContinueGoalPursuit({ goal, iteration: 0, roundToolCalls: 1, goalCompleted: true, aborted: false }).reason, 'complete');
		assert.strictEqual(shouldContinueGoalPursuit({ goal, iteration: 31, roundToolCalls: 1, goalCompleted: false, aborted: false }).reason, 'max_iterations');
	});
});
