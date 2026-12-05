/**
 * Configuration panel for the 正递归可达 R* card.
 *
 * The card binds an edge relation (two non-NULL same-type vertex columns) and
 * a seed relation (one source column). The request list is *only* the current
 * question: editing it never touches the edge or seed tables. An empty request
 * list means "ask every distinct source in the seed relation".
 */

import { useState } from 'react';
import { InputPort, ReachNode } from '../engine/plan';
import { AppState } from '../state/store';
import { cellLabel, parseCellInput, valueKeyOf } from '../engine/values';
import InputLinks from './InputLinks';

interface Props {
  state: AppState;
  node: ReachNode;
  onRoot: () => void;
  onRemove: () => void;
  onUpdate: (next: ReachNode) => void;
  onDisconnect: (port: InputPort) => void;
}

export default function ReachEditor({ state, node, onRoot, onRemove, onUpdate, onDisconnect }: Props) {
  const info = state.compiled.get(node.id);
  const edgeSchema = info?.inputSchemas.find((s) => s.port === 'edge')?.schema ?? [];
  const seedSchema = info?.inputSchemas.find((s) => s.port === 'seed')?.schema ?? [];
  const edgeFrom = edgeSchema.find((c) => c.key === node.edgeFromCol);
  const edgeTo = edgeSchema.find((c) => c.key === node.edgeToCol);
  const seedCol = seedSchema.find((c) => c.key === node.seedCol);
  const vertexType = edgeFrom?.type ?? seedCol?.type ?? 'int';

  // The latest run's report tells us the effective request set and the seed
  // table's distinct sources (the store re-runs synchronously on every edit).
  const report = state.full?.reachReports[node.id] ?? state.peek?.reachReports[node.id] ?? null;
  const effective = node.requests.length > 0 ? node.requests : report?.seedTableSources.map((v) => ({ key: v.key, label: v.label })) ?? [];
  const seedSources = report?.seedTableSources ?? [];

  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);

  const addRequest = () => {
    const raw = draft.trim();
    if (!raw) return;
    try {
      const cell = parseCellInput(raw, vertexType);
      if (cell.t === 'null') throw new Error('请求起点不能是 NULL');
      const req = { key: valueKeyOf(cell, vertexType), label: cellLabel(cell) };
      if (node.requests.some((r) => r.key === req.key)) {
        setDraftError(`起点 ${req.label} 已在请求列表中`);
        return;
      }
      onUpdate({ ...node, requests: [...node.requests, req] });
      setDraft('');
      setDraftError(null);
    } catch (e) {
      setDraftError(e instanceof Error ? e.message : String(e));
    }
  };

  const pinSeedAll = () => {
    onUpdate({ ...node, requests: seedSources.map((v) => ({ key: v.key, label: v.label })) });
  };
  const pinFirstSeed = () => {
    const first = seedSources[0];
    if (first) onUpdate({ ...node, requests: [{ key: first.key, label: first.label }] });
  };

  return (
    <div className="card-editor">
      <div className="editor-head">
        <h3>
          正递归可达 R* <span className="mono">{node.id}</span>
        </h3>
        <div className="editor-actions">
          <button className="mini" onClick={onRoot}>
            设为输出
          </button>
          <button className="mini danger" onClick={onRemove}>
            删除
          </button>
        </div>
      </div>

      <InputLinks node={node} ports={['edge', 'seed']} onDisconnect={onDisconnect} />
      {(edgeSchema.length === 0 || seedSchema.length === 0) && (
        <div className="banner warn">先连接边表（两个顶点列）与种子表（来源列）</div>
      )}

      <div className="field">
        <span>边表顶点列（两列都必须非 NULL、同型）</span>
        <div className="pair-add">
          <select
            value={node.edgeFromCol}
            onChange={(e) => onUpdate({ ...node, edgeFromCol: e.target.value })}
          >
            <option value="">from 列</option>
            {edgeSchema.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}（{c.type}）
              </option>
            ))}
          </select>
          <span>→</span>
          <select
            value={node.edgeToCol}
            onChange={(e) => onUpdate({ ...node, edgeToCol: e.target.value })}
          >
            <option value="">to 列</option>
            {edgeSchema.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}（{c.type}）
              </option>
            ))}
          </select>
        </div>
        {edgeFrom && edgeTo && edgeFrom.type !== edgeTo.type && (
          <div className="expr-error">两列类型不同：{edgeFrom.type} vs {edgeTo.type}</div>
        )}
      </div>

      <label className="field">
        <span>种子表来源列</span>
        <select value={node.seedCol} onChange={(e) => onUpdate({ ...node, seedCol: e.target.value })}>
          <option value="">选择种子列</option>
          {seedSchema.map((c) => (
            <option key={c.key} value={c.key}>
              {c.name}（{c.type}）
            </option>
          ))}
        </select>
        {seedCol && edgeFrom && seedCol.type !== edgeFrom.type && (
          <div className="expr-error">种子列 {seedCol.type} 与边顶点 {edgeFrom.type} 不同</div>
        )}
      </label>

      <label className="field">
        <span>计算组织（同一请求得到的集合完全相同，只是真实工作量不同）</span>
        <select
          value={node.strategy}
          onChange={(e) => onUpdate({ ...node, strategy: e.target.value as ReachNode['strategy'] })}
        >
          <option value="walk">逐请求源遍历（少做未问部分；多源重复访边）</option>
          <option value="closure">先建全图传递闭包再取源行（首问承担全部源/关系/见证空间）</option>
        </select>
      </label>
      <div className="hint">
        语义是<strong>去重集合并</strong>的定点迭代：种子自身以 0 步加入，每轮把已有关系接一条边后做并集，
        直到没有新关系；重边不增加重数，环不会产生无穷行。每条非种子结果都保留由真实边组成的有限见证，
        可在下方递归面板逐跳追查。
      </div>

      <div className="field">
        <span>当前提问的起点（只改请求，不编辑原边/种子表）</span>
        <div className="req-chips">
          {effective.length === 0 && <span className="hint">当前没有请求源（空种子或未添加起点）→ 结果为空</span>}
          {effective.map((r) => (
            <span key={r.key} className={`req-chip ${node.requests.length === 0 ? 'auto' : ''}`}>
              <span className="mono">{r.label}</span>
              <span className="type-pill">{vertexType}</span>
              {node.requests.length > 0 && (
                <button
                  className="mini danger"
                  title="从请求中移除（不影响边表）"
                  onClick={() => onUpdate({ ...node, requests: node.requests.filter((x) => x.key !== r.key) })}
                >
                  ✕
                </button>
              )}
            </span>
          ))}
        </div>
        <div className="pair-add">
          <input
            value={draft}
            spellCheck={false}
            placeholder={`输入 ${vertexType} 起点后回车/添加`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addRequest();
            }}
          />
          <button onClick={addRequest}>添加起点</button>
        </div>
        {draftError && <div className="expr-error">{draftError}</div>}
        <div className="chip-row">
          <button className="chip" onClick={pinFirstSeed} disabled={seedSources.length === 0}>
            只问种子表第一个（{seedSources[0]?.label ?? '—'}）
          </button>
          <button className="chip" onClick={pinSeedAll} disabled={seedSources.length === 0}>
            固化种子表全部 {seedSources.length} 源
          </button>
          <button className="chip" onClick={() => onUpdate({ ...node, requests: [] })}>
            恢复“请求=种子表全部”
          </button>
        </div>
        {node.requests.length === 0 && seedSources.length > 0 && (
          <div className="hint">
            未固化时请求自动等于种子表的 {seedSources.length} 个来源；点“固化”后可逐个删除，形成“先问一个、再轮流问许多”。
          </div>
        )}
      </div>

      <div className="hint scope-note">
        规则扩展仅限本卡的<strong>正可达</strong>运算：不支持否定递归、不支持任意脚本执行；
        结果是固定两列身份的只读派生表，可继续接筛选/投影/连接。
      </div>
      {info?.error && <div className="banner error">{info.error}</div>}
    </div>
  );
}
