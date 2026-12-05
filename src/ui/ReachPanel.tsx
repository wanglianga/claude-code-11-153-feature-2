/**
 * ReachPanel — the recursive reachability workspace for the R* card.
 *
 * It presents, side by side, the seed sources, the relations discovered so far
 * per fixed-point round (with an explicit "not converged yet" state), and the
 * exact edges that produced each fact. A selected result row opens the finite
 * real-edge witness chain with per-hop locate/delete in the edge table.
 *
 * The lower lab runs the required 512-chain / 128-source / dense-cross-edge
 * sequence through BOTH organizations and reports the engine's real counters
 * (edge visits, union merges, resident relations, witness recovery). The
 * organization never changes the returned set.
 */

import { useEffect, useState } from 'react';
import { AppState, getActions, getState } from '../state/store';
import { ExecResult } from '../engine/executor';
import { BagRow } from '../engine/schema';
import { cellLabel } from '../engine/values';
import { fmtInt, fmtMs } from './util';
import {
  ReachFact,
  ReachReport,
  ReachRecheck,
  ReachScriptReport,
  ReachRequest,
  ReachVertex,
  RawEdge,
  RawSeed,
  observeReachReport,
  runReachScript,
} from '../engine/reach';

/* ------------------------------------------------------------------ */
/* Witness trace (also reused by the generic row inspector)            */
/* ------------------------------------------------------------------ */

/**
 * Find the reach card row behind a result/downstream row. Follows `up` links
 * (filter/project) and also descends into join `parents` (a reach-derived
 * relation may feed one side of a join).
 */
export function findReachRow(row: BagRow): BagRow | null {
  const queue: BagRow[] = [row];
  const seen = new Set<number>();
  while (queue.length) {
    const cur = queue.shift()!;
    if (seen.has(cur.rid)) continue;
    seen.add(cur.rid);
    if (cur.reach) return cur;
    if (cur.up) queue.push(cur.up);
    if (cur.parents?.l) queue.push(cur.parents.l);
    if (cur.parents?.r) queue.push(cur.parents.r);
  }
  return null;
}

interface WitnessHandlers {
  onLocateEdge?: (tableId: string, rid: number) => void;
  onDeleteEdge?: (tableId: string, rid: number) => void;
}

export function ReachWitnessView({
  report,
  factKey,
  onLocateEdge,
  onDeleteEdge,
}: {
  report: ReachReport;
  factKey: string;
} & WitnessHandlers) {
  const fact: ReachFact | undefined = report.facts.get(factKey);
  const locate = onLocateEdge ?? ((t: string, r: number) => getActions().highlightData(t, r));
  const remove = onDeleteEdge ?? ((t: string, r: number) => getActions().deleteTableRow(t, r));
  if (!fact) {
    return <div className="hint">该关系不在当前报告中——它可能在删边重核后消失或改由其他路径到达。</div>;
  }
  const chain = report.witnessChain(factKey);
  return (
    <div className="reach-witness">
      <div className="witness-head">
        <span className="mono witness-pair">
          {fact.source.label} → {fact.node.label}
        </span>
        <span className={`status-pill ${fact.seed ? 'ok' : 'ok'}`}>
          {fact.seed ? '零步 · 种子自身' : `${fact.hops} 跳 · 真实边见证`}
        </span>
        <span className="hint">第 {fact.round} 轮定点发现</span>
      </div>
      {fact.seed ? (
        <div className="hint">种子以 0 步可达直接加入去重集合，不需要边；这是闭包的基例。</div>
      ) : (
        <ol className="witness-chain">
          {chain.map((e, i) => (
            <li key={e.id} className="witness-hop">
              <span className="hop-no">第 {i + 1} 跳</span>
              <span className="hop-edge mono">
                {cellLabel(e.from.cell)} → {cellLabel(e.to.cell)}
              </span>
              <span className="rid-tag">
                {e.base
                  ? `边表 ${getState().tables.find((t) => t.id === e.base!.tableId)?.alias ?? e.base.tableId} · 稳定行 #${e.base.rid}`
                  : e.edgeRef}
              </span>
              {e.base && (
                <>
                  <button className="mini" onClick={() => locate(e.base!.tableId, e.base!.rid)}>
                    在边表定位
                  </button>
                  <button className="mini danger" onClick={() => remove(e.base!.tableId, e.base!.rid)}>
                    删除此边
                  </button>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Witness for a grid row, resolving the report through producer/up/parents links. */
export function ReachRowWitness({ result, row }: { result: ExecResult; row: BagRow } & WitnessHandlers) {
  const reachRow = findReachRow(row);
  if (!reachRow?.reach) return null;
  // A downstream filter/project spreads the reach row (copying its `reach`
  // pointer) but rewrites `producer`; resolve the owning reach report by the
  // producer id first, then by the fact key across the plan's reach reports.
  const report =
    (reachRow.producer ? result.reachReports[reachRow.producer] : undefined) ??
    Object.values(result.reachReports).find((r) => r.facts.has(reachRow.reach!.factKey)) ??
    null;
  if (!report) return null;
  return <ReachWitnessView report={report} factKey={reachRow.reach.factKey} />;
}

/* ------------------------------------------------------------------ */
/* Main panel                                                          */
/* ------------------------------------------------------------------ */

const ROUND_FACT_CAP = 60;
const EDGE_CAP = 80;
const SCRIPT_EDGE_BUDGET = 4000;

export interface ReachPanelProps extends WitnessHandlers {
  state: AppState;
  result: ExecResult;
  selectedRow: BagRow | null;
  onSelectRow: (index: number | null) => void;
  onAddDenseEdges: () => void;
}

const toRequest = (v: ReachVertex): ReachRequest => ({ key: v.key, label: v.label });

export default function ReachPanel({
  state,
  result,
  selectedRow,
  onSelectRow,
  onLocateEdge,
  onDeleteEdge,
  onAddDenseEdges,
}: ReachPanelProps) {
  const nodeId = state.plan.rootId;
  const rootNode = nodeId ? state.plan.nodes.find((n) => n.id === nodeId) ?? null : null;
  const reachNode = rootNode?.kind === 'reach' ? rootNode : null;
  const report: ReachReport | null = reachNode ? result.reachReports[reachNode.id] ?? null : null;

  const [traceKey, setTraceKey] = useState<string | null>(null);
  const [recheck, setRecheck] = useState<ReachRecheck | null>(null);
  const [reveal, setReveal] = useState(0);
  const [log, setLog] = useState<ReachScriptReport[]>([]);
  // The multi-source script is heavy (it recovers witnesses for thousands of
  // facts), so it runs only when the student explicitly starts it — never on
  // every plan re-run. The displayed result stays labeled with its own graph.
  const [script, setScript] = useState<ReachScriptReport | null>(null);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [scriptRunning, setScriptRunning] = useState(false);

  // Observe the report actually on screen; a changed edge signature yields the
  // delete/insert re-check against the last shown report (tracker is global per
  // card and cleared when a demo/exercise is loaded).
  useEffect(() => {
    if (!report || !reachNode) return;
    const r = observeReachReport(reachNode.id, report);
    if (r) setRecheck(r);
  }, [report, reachNode]);

  const maxRound = report ? Math.max(0, report.rounds.length - 1) : 0;
  useEffect(() => {
    setReveal(report ? report.rounds.length - 1 : 0);
    setTraceKey(null);
  }, [report]);

  const selectedFactKey = selectedRow?.reach?.factKey ?? traceKey;

  const buildScript = (rep: ReachReport): ReachScriptReport => {
    const edges: RawEdge[] = rep.edges.map((e) => ({
      rowRid: e.rowRid,
      base: e.base,
      from: e.from.cell,
      to: e.to.cell,
    }));
    const seeds: RawSeed[] = rep.seedTableSources.map((v, i) => ({ rowRid: i + 1, cell: v.cell }));
    const stage1 = rep.requestedSources.slice(0, 1).map(toRequest);
    const stage2 = rep.seedTableSources.slice(0, 128).map(toRequest);
    // Always keep at least one stage; an empty request/seed list yields an
    // empty ledger (the fixed point still converges).
    const stages = stage1.length > 0 ? [stage1, stage2] : [stage2];
    return runReachScript({
      graphLabel: `当前图 · ${rep.edges.length} 边 / 本卡组织 ${rep.strategy === 'closure' ? '全闭包' : '逐源遍历'}`,
      edgeType: rep.type,
      edges,
      seeds,
      stages,
    });
  };

  const runScript = () => {
    if (!report) return;
    if (report.edges.length > SCRIPT_EDGE_BUDGET) {
      setScriptError(`当前图边数 ${fmtInt(report.edges.length)} 超过剧本预算 ${fmtInt(SCRIPT_EDGE_BUDGET)}；请载入内置 512 链示例。`);
      return;
    }
    setScriptError(null);
    setScriptRunning(true);
    // Yield one frame so the button can paint "计算中" before the synchronous
    // engine ledger runs (the script is pure local computation).
    setTimeout(() => {
      try {
        setScript(buildScript(report));
      } catch (e) {
        setScriptError(e instanceof Error ? e.message : String(e));
      } finally {
        setScriptRunning(false);
      }
    }, 30);
  };

  if (!reachNode) {
    return <div className="panel empty-panel">根卡片不是递归可达卡</div>;
  }
  if (result.error) {
    return (
      <div className="panel">
        <h4>正递归可达 <span className="mono">{reachNode.id}</span></h4>
        <div className="banner error">递归计算失败：{result.error}</div>
        <div className="hint">请检查边表两列是否都为非 NULL 同型顶点、种子列类型是否一致。</div>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="panel empty-panel">
        递归可达卡尚未产出报告
        <div className="hint">可在左栏点“完整执行”，或检查卡片的边表/种子连接与列选择。</div>
      </div>
    );
  }

  const c = report.counters;
  const visibleRounds = report.rounds.slice(0, reveal + 1);
  const cumulativeAfter = (r: number): number =>
    report.rounds.slice(0, r + 1).reduce((a, rd) => a + rd.added.length, 0);

  const openFact = (f: ReachFact): void => {
    setTraceKey(f.key);
    const idx = report.resultFacts.findIndex((x) => x.key === f.key);
    if (idx >= 0 && idx < result.rows.length) onSelectRow(idx);
  };

  const locate = onLocateEdge ?? ((t: string, r: number) => getActions().highlightData(t, r));
  const remove = onDeleteEdge ?? ((t: string, r: number) => getActions().deleteTableRow(t, r));

  return (
    <div className="reach-panel panel">
      <div className="rp-head">
        <h4>
          递归可达过程 <span className="mono">{reachNode.id}</span>
        </h4>
        <span className={`status-pill ${report.converged ? 'ok' : 'pending'}`}>
          {report.converged ? `已收敛 · ${c.rounds} 轮` : '未收敛'}
        </span>
        <span className="strategy-pill alt">
          本卡组织：{reachNode.strategy === 'closure' ? '先建全闭包再取源行' : '逐请求源遍历'}
        </span>
      </div>

      <div className="stat-strip">
        <Stat label="结果关系 (source,node)" value={fmtInt(report.resultFacts.length)} />
        <Stat label="集合内全部事实" value={fmtInt(report.facts.size)} />
        <Stat label="边访问" value={fmtInt(c.edgeVisits)} />
        <Stat label="闭包合并尝试" value={fmtInt(c.mergeAttempts)} />
        <Stat label="重复吸收" value={fmtInt(c.mergeDuplicates)} />
        <Stat label="去重新关系" value={fmtInt(c.newRelations)} />
        <Stat label="峰值驻留关系" value={fmtInt(c.residentPeak)} />
        <Stat label="见证链接驻留" value={fmtInt(c.witnessLinksResident)} />
        <Stat label="重边行" value={fmtInt(c.duplicateEdgeRows)} />
        <Stat label="计算耗时" value={fmtMs(c.elapsedMs)} />
      </div>

      {recheck && (
        <div className={`recheck-banner ${recheck.removed.length ? 'has-removed' : 'ok'}`}>
          <div className="recheck-title">
            边表编辑后的重核：新增边 {recheck.edgesAdded.length} · 删除边 {recheck.edgesRemoved.length} ·
            旧证据仍在 {recheck.keptEvidence} · 改走其他路 {recheck.rerouted.length} · 关系消失 {recheck.removed.length} ·
            新关系 {recheck.addedCount}
          </div>
          {recheck.edgesRemoved.length > 0 && (
            <div className="recheck-lines">
              删除的边：
              {recheck.edgesRemoved.slice(0, 8).map((e) => (
                <span key={e.id} className="edge-chip danger">
                  {cellLabel(e.from.cell)}→{cellLabel(e.to.cell)}
                  {e.base ? ` #${e.base.rid}` : ''}
                </span>
              ))}
            </div>
          )}
          {recheck.rerouted.length > 0 && (
            <div className="recheck-lines">
              见证消失但仍可达（已换有限边链）：
              {recheck.rerouted.slice(0, 6).map((r) => (
                <span key={r.key} className="edge-chip ok">
                  {r.label}（{r.oldHops}→{r.newHops} 跳）
                </span>
              ))}
            </div>
          )}
          {recheck.removed.length > 0 && (
            <div className="recheck-lines">
              不再可达：
              {recheck.removed.slice(0, 6).map((f) => (
                <span key={f.key} className="edge-chip danger">
                  {f.source.label}→{f.node.label}
                </span>
              ))}
            </div>
          )}
          <div className="hint">
            某一条见证消失不等于没有其他路：引擎用剩余边重新定点求并，为仍可达的关系恢复另一条真实边链。
          </div>
        </div>
      )}

      {selectedFactKey && (
        <div className="rp-witness-slot">
          <ReachWitnessView report={report} factKey={selectedFactKey} onLocateEdge={locate} onDeleteEdge={remove} />
        </div>
      )}

      <div className="round-nav">
        <span className="hint">定点轮次（去重并迭代）：</span>
        <button className="mini" onClick={() => setReveal(0)} disabled={reveal === 0}>
          种子轮 0
        </button>
        <button className="mini" onClick={() => setReveal((r) => Math.max(0, r - 1))} disabled={reveal === 0}>
          ← 上一轮
        </button>
        <span className="mono round-pos">
          第 {reveal} / {maxRound} 轮 · 累计 {fmtInt(cumulativeAfter(reveal))} 条
        </span>
        <button className="mini" onClick={() => setReveal((r) => Math.min(maxRound, r + 1))} disabled={reveal >= maxRound}>
          下一轮 →
        </button>
        <button className="mini" onClick={() => setReveal(maxRound)} disabled={reveal >= maxRound}>
          跳到收敛
        </button>
      </div>
      {reveal < maxRound && (
        <div className="banner warn">
          尚未收敛：当前三栏只展示到第 {reveal} 轮的集合，<strong>不能</strong>把它称作完整闭包；还有 {maxRound - reveal} 轮待迭代。
        </div>
      )}

      <div className="reach-cols">
        {/* Column 1: seeds */}
        <div className="reach-col">
          <div className="reach-col-head">
            种子 / 当前请求
            <span className="col-count">{report.requestedSources.length}</span>
          </div>
          <div className="reach-col-body">
            <div className="col-sub">本次请求源（零步加入）</div>
            {report.requestedSources.map((s) => (
              <div key={s.key} className="seed-row">
                <span className="mono">{s.label}</span>
                <span className="type-pill">{s.type}</span>
                <span className="rid-tag">( {s.label}, {s.label} )</span>
              </div>
            ))}
            <div className="col-sub">种子表去重来源（{report.seedTableSources.length}）</div>
            <div className="hint">
              {report.counters.nullSeedSkipped > 0
                ? `另有 ${report.counters.nullSeedSkipped} 个 NULL 种子单元格不能命名顶点，已跳过。`
                : '种子表中的每个非 NULL 来源都在这里；改请求只改本卡，不改种子表。'}
            </div>
            {report.seedTableSources.slice(0, 60).map((s) => (
              <div key={`seed-${s.key}`} className="seed-row dim">
                <span className="mono">{s.label}</span>
              </div>
            ))}
            {report.seedTableSources.length > 60 && <div className="hint">仅列前 60 个种子来源</div>}
          </div>
        </div>

        {/* Column 2: discovered relations by round */}
        <div className="reach-col wide">
          <div className="reach-col-head">
            当前已发现关系 (source,node)
            <span className="col-count">{fmtInt(cumulativeAfter(reveal))}</span>
          </div>
          <div className="reach-col-body">
            {visibleRounds.map((rd) => (
              <div key={rd.round} className="round-block">
                <div className="round-head">
                  <strong>第 {rd.round} 轮{rd.round === 0 ? '（种子基例）' : ''}</strong>
                  <span className="hint">
                    新增 {rd.added.length} · 合并 {rd.candidates} 次（重复吸收 {rd.duplicates}）· 访边 {rd.edgeVisits}
                  </span>
                </div>
                {rd.added.length === 0 && <div className="hint">本轮无新关系（收敛）</div>}
                {rd.added.slice(0, ROUND_FACT_CAP).map((f) => (
                  <button
                    key={f.key}
                    className={`fact-row ${selectedFactKey === f.key ? 'active' : ''}`}
                    onClick={() => openFact(f)}
                    title="点击查看这条关系的真实边见证"
                  >
                    <span className="mono">
                      {f.source.label} → {f.node.label}
                    </span>
                    <span className="hop-badge">{f.seed ? '0 步' : `${f.hops} 跳`}</span>
                  </button>
                ))}
                {rd.added.length > ROUND_FACT_CAP && (
                  <div className="hint">本轮其余 {rd.added.length - ROUND_FACT_CAP} 条见上方结果网格（可筛选/连接）</div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Column 3: producing edges */}
        <div className="reach-col">
          <div className="reach-col-head">产生关系的边</div>
          <div className="reach-col-body">
            {visibleRounds.map((rd) => {
              const edgeMap = new Map<string, ReachFact['via']>();
              for (const f of rd.added) if (f.via) edgeMap.set(f.via.id, f.via);
              const edges = [...edgeMap.values()].filter((e): e is NonNullable<typeof e> => Boolean(e));
              return (
                <div key={`edges-${rd.round}`} className="round-edge-group">
                  <div className="round-head">
                    <strong>第 {rd.round} 轮接入的边</strong>
                    <span className="hint">{edges.length} 条（本轮扫描 {rd.edgeVisits} 次，含重边/环上重复访问）</span>
                  </div>
                  {edges.length === 0 && <div className="hint">—（种子轮不使用边）</div>}
                  {edges.slice(0, EDGE_CAP).map((e) => (
                    <button
                      key={e!.id}
                      className="edge-chip-btn"
                      onClick={() => e!.base && locate(e!.base.tableId, e!.base.rid)}
                      title={e!.base ? `在边表 ${e!.base.tableId} 第 ${e!.base.rid} 行定位` : '该边来自派生输入，无基础行身份'}
                    >
                      <span className="edge-chip">
                        <span className="mono">
                          {cellLabel(e!.from.cell)}→{cellLabel(e!.to.cell)}
                        </span>
                        {e!.base ? <span className="rid-tag">#{e!.base.rid}</span> : null}
                      </span>
                    </button>
                  ))}
                  {edges.length > EDGE_CAP && <div className="hint">其余 {edges.length - EDGE_CAP} 条略</div>}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Performance script lab */}
      <div className="reach-lab">
        <div className="rp-head">
          <h4>多源策略剧本：512 节点链 → 先问 1 源 → 轮流 128 源 → 加稠密跨边</h4>
          <button className="mini primary" onClick={runScript} disabled={scriptRunning}>
            {scriptRunning ? '剧本计算中…' : script ? '▶ 重新运行剧本对比' : '▶ 运行双组织剧本对比'}
          </button>
          <button className="mini" onClick={onAddDenseEdges} title="向边表追加 512 条确定性跨边 i→(i+128) mod 512（真实改表并触发重算）">
            ➕ 给边表追加稠密跨边（512 条）
          </button>
          <button
            className="mini"
            disabled={!script}
            onClick={() => script && setLog((l) => [...l, script])}
          >
            记录本次剧本对比
          </button>
        </div>
        <div className="hint">
          剧本直接在本卡当前边表上跑两套组织：<strong>逐源遍历</strong>每次请求只遍历该源可达部分（多源会重复访边）；
          <strong>全闭包</strong>在首个请求时为全部顶点建闭包（承担所有源的关系与见证空间），后续 128 源只取行、恢复见证。
          数字全部来自引擎计数器；两种组织对同一请求序列返回的集合必须一致。剧本含上万条见证链恢复，点击运行后同步计算。
        </div>
        {scriptError && <div className="banner error">{scriptError}</div>}
        {!script && !scriptError && !scriptRunning && (
          <div className="banner info">
            点击“运行双组织剧本对比”记录当前图的真实账；内置「512 节点链 · 多源策略」示例的边数在预算内（{SCRIPT_EDGE_BUDGET} 边）。
          </div>
        )}
        {scriptRunning && <div className="banner warn">正在运行定点迭代与见证恢复计数，请稍候…</div>}
        {script && <ScriptTable script={script} />}
        {log.length > 0 && (
          <div className="script-log">
            <h5>剧本对比日志（{log.length} 次）</h5>
            {log.map((s, i) => (
              <div key={i} className="script-log-card">
                <div className="script-log-head">
                  <span>#{i + 1} {s.graphLabel}</span>
                  <span className={`status-pill ${s.setsEqual ? 'ok' : 'pending'}`}>
                    {s.setsEqual ? `两组织集合一致（${fmtInt(s.walkKeyCount)} 键）` : '集合不一致！'}
                  </span>
                </div>
                <ScriptTable script={s} compact />
              </div>
            ))}
          </div>
        )}
      </div>

      <details className="rp-how">
        <summary>这个面板怎么用（对应题目要求）</summary>
        <ol>
          <li>边表的两列在卡片配置里选为 from / to（必须非 NULL、同型）；种子表选一个来源列。</li>
          <li>在左侧卡片面板添加/删除请求起点，或点“固化种子表全部”；改变的只是请求，原边表一行不动。</li>
          <li>三栏并列种子、每轮已发现关系、产生它的边；用轮次按钮观察定点收敛，未跳到收敛前明确标注“尚未收敛”。</li>
          <li>点任意关系（或上方结果行）→ 见证链逐跳列出真实边与稳定行 id，可“在边表定位”或直接“删除此边”。</li>
          <li>到“表数据”页删除菱形的一条边（如 s→a），回到本面板看重核：s→t 仍可经 s→b→t 到达，见证会换成另一条路。</li>
          <li>本卡输出是固定身份的只读派生表 <span className="mono">reach.source / reach.node</span>，可继续接筛选、投影、连接；node 列不是原边表 to 列的行身份。</li>
        </ol>
      </details>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}

function OrgColumn({ title, org, accent }: { title: string; org: ReachScriptReport['walk']; accent: string }) {
  return (
    <div className={`script-org ${accent}`}>
      <div className="script-org-title">{title}</div>
      <table className="metrics-table">
        <tbody>
          <tr>
            <td>边访问合计</td>
            <td className="mono">{fmtInt(org.totalEdgeVisits)}</td>
          </tr>
          <tr>
            <td>闭包合并尝试</td>
            <td className="mono">{fmtInt(org.totalMergeAttempts)}</td>
          </tr>
          <tr>
            <td>重复吸收</td>
            <td className="mono">{fmtInt(org.totalMergeDuplicates)}</td>
          </tr>
          <tr>
            <td>去重新关系合计</td>
            <td className="mono">{fmtInt(org.totalNewRelations)}</td>
          </tr>
          <tr>
            <td>峰值驻留关系</td>
            <td className="mono">{fmtInt(org.peakResident)}</td>
          </tr>
          <tr>
            <td>驻留见证链接峰值</td>
            <td className="mono">{fmtInt(org.peakWitnessLinks)}</td>
          </tr>
          <tr>
            <td>见证恢复链数 / 跳数</td>
            <td className="mono">
              {fmtInt(org.totalWitnessChains)} / {fmtInt(org.totalWitnessHops)}
            </td>
          </tr>
          <tr>
            <td>返回键数（去重）</td>
            <td className="mono">{fmtInt(org.returnedKeys.length)}</td>
          </tr>
          <tr>
            <td>组织说明</td>
            <td className="hint">{org.closureReusedAfterFirst ? '首阶段建全闭包，后续阶段复用取行' : '每阶段独立遍历请求源'}</td>
          </tr>
          <tr>
            <td>累计耗时</td>
            <td className="mono">{fmtMs(org.elapsedMs)}</td>
          </tr>
        </tbody>
      </table>
      <div className="script-stages">
        {org.stages.map((s, i) => (
          <div key={i} className="script-stage">
            <span className="hint">{s.name}</span>
            <span className="mono">
              问 {s.asked} · 返回 {fmtInt(s.factsReturned)} · 访边 {fmtInt(s.edgeVisits)} · 合并 {fmtInt(s.mergeAttempts)} ·
              驻留峰值 {fmtInt(s.residentPeak)} · 恢复见证 {fmtInt(s.witnessChainsRecovered)}链/{fmtInt(s.witnessHopsRecovered)}跳
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ScriptTable({ script, compact = false }: { script: ReachScriptReport; compact?: boolean }) {
  return (
    <div className={`script-table-wrap ${compact ? 'compact' : ''}`}>
      <div className="script-eq">
        图：{script.graphLabel} · 顶点 {fmtInt(script.vertexCount)} · 边记录 {fmtInt(script.edgeCount)} ·
        <span className={`status-pill ${script.setsEqual ? 'ok' : 'pending'}`}>
          {script.setsEqual ? `同一请求序列两组织集合完全相同（${fmtInt(script.walkKeyCount)} 个键）` : '集合不一致'}
        </span>
      </div>
      <div className="script-orgs">
        <OrgColumn title="组织 A：逐请求源遍历（walk）" org={script.walk} accent="walk" />
        <OrgColumn title="组织 B：全图闭包后取源行（closure）" org={script.closure} accent="closure" />
      </div>
    </div>
  );
}
