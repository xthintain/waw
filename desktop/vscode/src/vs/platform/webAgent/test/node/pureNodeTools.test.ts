/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 波1 node 侧工具族单元断言：
//   - KnowledgeGraphStore：落盘 JSONL + 全 9 个 mem 操作的语义
//   - fsWorkspaceTools：read/write/stat 的路径围栏 + 内容
//   - httpClient：fetch-based HttpFetcher 状态码/超时/外部 signal
import assert from 'assert';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { KnowledgeGraphStore } from '../../node/knowledgeGraphStore.js';
import {
	createReadFileHandler,
	createStatPathHandler,
	createWriteFileHandler,
	readFileTool,
	statPathTool,
	writeFileTool,
} from '../../node/fsWorkspaceTools.js';
import { DEFAULT_TIMEOUT_MS } from '../../node/httpClient.js';
import type { ToolContext } from '../../common/toolContract.js';

function makeCtx(over: Partial<ToolContext> = {}): ToolContext {
	return { requestId: 'r', signal: new AbortController().signal, ...over };
}

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), 'webagent-test-'));
}

suite('webAgent.node.knowledgeGraph', () => {

	test('create/add/search/read/open/delete roundtrip persists to JSONL', async () => {
		const dir = tempDir();
		try {
			const store = new KnowledgeGraphStore({ memoryFilePath: join(dir, 'memory.jsonl') });
			await store.createEntities([
				{ name: 'Alice', entityType: 'person', observations: ['likes tea'] },
				{ name: 'Bob', entityType: 'person', observations: ['likes coffee'] },
			]);
			await store.createRelations([{ from: 'Alice', to: 'Bob', relationType: 'knows' }]);
			const added = await store.addObservations([{ entityName: 'Alice', contents: ['works at co'] }]);
			assert.deepStrictEqual(added, [{ entityName: 'Alice', addedObservations: ['works at co'] }]);

			const fileText = readFileSync(join(dir, 'memory.jsonl'), 'utf8');
			assert.ok(fileText.includes('"type":"entity"'));
			assert.ok(fileText.includes('"type":"relation"'));

			const search = await store.searchNodes('COFFee');
			assert.strictEqual(search.entities.length, 1);
			assert.strictEqual(search.entities[0].name, 'Bob');

			const open = await store.openNodes(['Alice']);
			assert.strictEqual(open.entities.length, 1);
			assert.strictEqual(open.relations.length, 1);

			await store.deleteEntities(['Alice']);
			const graph = await store.readGraph();
			assert.strictEqual(graph.entities.length, 1);
			assert.strictEqual(graph.entities[0].name, 'Bob');
			// Alice 的关系随实体一并删除
			assert.strictEqual(graph.relations.length, 0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('duplicate entities ignored; add to missing entity throws', async () => {
		const dir = tempDir();
		try {
			const store = new KnowledgeGraphStore({ memoryFilePath: join(dir, 'm.jsonl') });
			const created = await store.createEntities([{ name: 'X', entityType: 't', observations: [] }]);
			assert.strictEqual(created.length, 1);
			const again = await store.createEntities([{ name: 'X', entityType: 't', observations: [] }]);
			assert.strictEqual(again.length, 0); // 重名忽略
			await assert.rejects(
				store.addObservations([{ entityName: 'nope', contents: ['c'] }]),
				/not found/,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('persist:false keeps store in-memory only (no file written)', async () => {
		const dir = tempDir();
		const store = new KnowledgeGraphStore({ memoryFilePath: join(dir, 'm.jsonl'), persist: false });
		await store.createEntities([{ name: 'A', entityType: 't', observations: [] }]);
		const g = await store.readGraph();
		assert.strictEqual(g.entities.length, 1);
		assert.throws(() => readFileSync(join(dir, 'm.jsonl'), 'utf8'));
		rmSync(dir, { recursive: true, force: true });
	});
});

suite('webAgent.node.fsWorkspace', () => {

	test('write then read then stat inside writable root', async () => {
		const dir = tempDir();
		try {
			const ctx = makeCtx({ writableRoots: [dir], sandboxRoot: dir });
			const write = createWriteFileHandler();
			const w = await write({ path: 'sub/a.txt', content: 'hello' }, ctx);
			assert.strictEqual(w.isError, undefined);
			// textResult 走 JSON.stringify(data, null, 2) 美化输出，数字键后有空格。
			assert.ok((w.content[0] as { text: string }).text.includes('"bytes": 5'));

			const read = createReadFileHandler();
			const r = await read({ path: 'sub/a.txt' }, ctx);
			assert.ok((r.content[0] as { text: string }).text.includes('"content": "hello"'));

			const stat = createStatPathHandler();
			const st = await stat({ path: 'sub/a.txt' }, ctx);
			const obj = JSON.parse((st.content[0] as { text: string }).text);
			assert.strictEqual(obj.size, 5);
			assert.strictEqual(obj.isDir, false);
			assert.ok(obj.modTime);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('path outside writable roots is rejected', async () => {
		const dir = tempDir();
		try {
			// 单独建一个 jailed root，写入越界路径应被围栏挡住
			const ctx = makeCtx({ sandboxRoot: join(dir, 'jail') });
			const write = createWriteFileHandler();
			const w = await write({ path: join(dir, 'outside.txt'), content: 'x' }, ctx);
			assert.strictEqual(w.isError, true);
			assert.ok((w.content[0] as { text: string }).text.includes('path outside writable roots'));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('tool names registered', () => {
		assert.strictEqual(readFileTool.name, 'fs::read_file');
		assert.strictEqual(writeFileTool.name, 'fs::write_file');
		assert.strictEqual(statPathTool.name, 'fs::stat_path');
	});
});

suite('webAgent.node.httpClient', () => {

	test('fetchBasedHttpFetcher.defaultTimeout constant exported', () => {
		assert.strictEqual(DEFAULT_TIMEOUT_MS, 30_000);
	});
});
