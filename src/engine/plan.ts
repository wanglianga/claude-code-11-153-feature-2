/**
 * Plan graph types, schema inference, validation and pure graph edits.
 *
 * A plan is a small acyclic DAG of operator cards. Card positions are kept
 * separately in the UI layout map (never in the plan), so dragging a card
 * changes no operator's meaning: edges derive purely from `input`/`left`/`right`. Schemas are inferred bottom-up; every
 * derived column keeps an owner alias so equal names from both join sides are
 * always distinguishable.
 */

import { Expr, exprLabel, exprType, isBooleanExpr, ExprError, evalCell } from './expr';
import { ColType } from './values';
import { BaseTable, baseSchema } from './table';
import { BagRow, ColumnSpec, Relation } from './schema';
import type { ReachRequest, ReachStrategy } from './reach';

export type NodeId = string;

export interface SourceNode {
  id: NodeId;
  kind: 'source';
  tableId: string;
}

export interface FilterNode {
  id: NodeId;
  kind: 'filter';
  input: NodeId | null;
  predicate: Expr;
}

export interface ProjectNode {
  id: NodeId;
  kind: 'project';
  input: NodeId | null;
  columns: string[];
}

export type JoinKind = 'inner' | 'left';
export type JoinStrategy = 'hash' | 'nested';

export interface JoinNode {
  id: NodeId;
  kind: 'join';
  left: NodeId | null;
  right: NodeId | null;
  joinKind: JoinKind;
  strategy: JoinStrategy;
  /** Column keys in the left input schema. */
  leftKeys: string[];
  /** Column keys in the right input schema, same length as leftKeys. */
  rightKeys: string[];
  /** Optional aliases; applied even when display names would not collide. */
  leftAlias: string;
  rightAlias: string;
}

/**
 * Positive recursive reachability card. `edge` feeds a relation whose two
 * chosen columns are non-NULL same-type vertices; `seed` feeds the source
 * table. `requests` is the current question (a request only — it never edits
 * the seed/edge tables); an empty list means "ask every seed row".
 */
export interface ReachNode {
  id: NodeId;
  kind: 'reach';
  /** Edge relation node (two vertex columns). */
  edge: NodeId | null;
  /** Seed/source relation node (one source column). */
  seed: NodeId | null;
  /** ColumnSpec.key of the edge "from" vertex column. */
  edgeFromCol: string;
  /** ColumnSpec.key of the edge "to" vertex column. */
  edgeToCol: string;
  /** ColumnSpec.key of the seed source column. */
  seedCol: string;
  /** Physical organization: per-source traversal vs full closure then project. */
  strategy: ReachStrategy;
  /** Explicit requested sources; empty = all distinct seed-column values. */
  requests: ReachRequest[];
}

export type PlanNode = SourceNode | FilterNode | ProjectNode | JoinNode | ReachNode;

export interface Plan {
  nodes: PlanNode[];
  rootId: NodeId | null;
}

export const nodeKindLabel: Record<PlanNode['kind'], string> = {
  source: '来源表',
  filter: '筛选 σ',
  project: '投影 π',
  join: '连接 ⋈',
  reach: '正递归可达 R*',
};

export function nodeTitle(node: PlanNode, tables: BaseTable[]): string {
  switch (node.kind) {
    case 'source': {
      const t = tables.find((tb) => tb.id === node.tableId);
      return t ? `表 ${t.alias}` : '表 (缺失)';
    }
    case 'filter':
      return '筛选 σ';
    case 'project':
      return '投影 π';
    case 'join':
      return node.joinKind === 'left' ? '左外连接 ⟕' : '内连接 ⋈';
    case 'reach':
      return '正递归可达（去重并 + 见证）';
  }
}

export interface NodeInfo {
  node: PlanNode;
  /** Columns produced by this node (valid even when some refs are stale). */
  schema: ColumnSpec[];
  /** Schema of each connected input, per port. */
  inputSchemas: { port: InputPort; schema: ColumnSpec[] | null }[];
  error: string | null;
  consumers: NodeId[];
}

export type InputPort = 'in' | 'left' | 'right' | 'edge' | 'seed';

export function inputPorts(node: PlanNode): InputPort[] {
  if (node.kind === 'join') return ['left', 'right'];
  if (node.kind === 'reach') return ['edge', 'seed'];
  if (node.kind === 'filter' || node.kind === 'project') return ['in'];
  return [];
}

export function getInput(node: PlanNode, port: InputPort): NodeId | null {
  if (node.kind === 'join') return port === 'left' ? node.left : port === 'right' ? node.right : null;
  if (node.kind === 'reach') return port === 'edge' ? node.edge : port === 'seed' ? node.seed : null;
  if (node.kind === 'filter' || node.kind === 'project') return port === 'in' ? node.input : null;
  return null;
}

export function setInput(node: PlanNode, port: InputPort, value: NodeId | null): PlanNode {
  if (node.kind === 'join') {
    if (port === 'left') return { ...node, left: value };
    if (port === 'right') return { ...node, right: value };
    return node;
  }
  if (node.kind === 'reach') {
    if (port === 'edge') return { ...node, edge: value };
    if (port === 'seed') return { ...node, seed: value };
    return node;
  }
  if (node.kind === 'filter' || node.kind === 'project') {
    if (port === 'in') return { ...node, input: value };
  }
  return node;
}

export function consumersOf(plan: Plan): Map<NodeId, NodeId[]> {
  const map = new Map<NodeId, NodeId[]>();
  for (const n of plan.nodes) map.set(n.id, []);
  for (const n of plan.nodes) {
    for (const port of inputPorts(n)) {
      const src = getInput(n, port);
      if (src && map.has(src)) map.get(src)!.push(n.id);
    }
  }
  return map;
}

/**
 * Would feeding `from` into `target` create a cycle? That happens exactly when
 * `target` already sits upstream of `from` (from transitively depends on it),
 * so we walk upstream from `from` looking for `target`.
 */
export function createsCycle(plan: Plan, from: NodeId, target: NodeId): boolean {
  if (from === target) return true;
  const byId = new Map(plan.nodes.map((n) => [n.id, n]));
  const stack = [from];
  const seen = new Set<NodeId>();
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = byId.get(id);
    if (!n) continue;
    for (const port of inputPorts(n)) {
      const src = getInput(n, port);
      if (src) stack.push(src);
    }
  }
  return false;
}

export function topoOrder(plan: Plan): { order: PlanNode[]; cyclic: boolean; missing: NodeId[] } {
  const byId = new Map(plan.nodes.map((n) => [n.id, n]));
  const state = new Map<NodeId, 0 | 1 | 2>();
  const order: PlanNode[] = [];
  const missing: NodeId[] = [];
  let cyclic = false;
  const visit = (id: NodeId): void => {
    const st = state.get(id) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      cyclic = true;
      return;
    }
    const node = byId.get(id);
    if (!node) {
      missing.push(id);
      return;
    }
    state.set(id, 1);
    for (const port of inputPorts(node)) {
      const src = getInput(node, port);
      if (src) visit(src);
    }
    state.set(id, 2);
    order.push(node);
  };
  for (const n of plan.nodes) visit(n.id);
  return { order, cyclic, missing };
}

/**
 * Columns of a join output. Both sides always carry an alias (the card's
 * configured alias, defaulting to "l"/"r"), so same-named columns on the two
 * sides are always distinguishable in the output schema and expression picker.
 */
export function joinSideColumns(
  node: JoinNode,
  leftSchema: ColumnSpec[],
  rightSchema: ColumnSpec[],
): { left: ColumnSpec[]; right: ColumnSpec[]; collided: boolean } {
  const namesL = new Set(leftSchema.map((c) => c.base));
  const namesR = new Set(rightSchema.map((c) => c.base));
  const collided = [...namesL].some((n) => namesR.has(n));
  const leftAlias = node.leftAlias.trim() || 'l';
  const rightAlias = node.rightAlias.trim() || 'r';
  const make = (cols: ColumnSpec[], side: 'l' | 'r', alias: string): ColumnSpec[] =>
    cols.map((c, i) => ({
      key: `${node.id}#${side}${i}`,
      name: `${alias}.${c.base}`,
      owner: alias,
      base: c.base,
      type: c.type,
    }));
  return {
    left: make(leftSchema, 'l', leftAlias),
    right: make(rightSchema, 'r', rightAlias),
    collided,
  };
}

/** Infer every node's output schema and collect validation errors. */
export function compilePlan(tables: BaseTable[], plan: Plan): Map<NodeId, NodeInfo> {
  const byId = new Map(plan.nodes.map((n) => [n.id, n]));
  const consumers = consumersOf(plan);
  const infos = new Map<NodeId, NodeInfo>();
  const { order, cyclic, missing } = topoOrder(plan);

  const schemaOf = (id: NodeId | null): ColumnSpec[] | null => {
    if (!id) return null;
    return infos.get(id)?.schema ?? null;
  };

  for (const node of order) {
    const errors: string[] = [];
    const inputSchemas: NodeInfo['inputSchemas'] = [];
    let schema: ColumnSpec[] = [];

    if (cyclic) errors.push('计划中存在环，无法执行');
    if (missing.length) errors.push(`引用了不存在的卡片: ${missing.join(', ')}`);

    if (node.kind === 'source') {
      const table = tables.find((t) => t.id === node.tableId);
      if (!table) errors.push('来源表不存在');
      else schema = baseSchema(table);
    } else if (node.kind === 'filter') {
      const input = schemaOf(node.input);
      inputSchemas.push({ port: 'in', schema: input });
      if (!node.input) errors.push('未连接输入');
      else if (!input && !cyclic) errors.push('输入无效');
      if (input) {
        schema = input;
        const exprError = validateExpr(node.predicate, input);
        if (exprError) errors.push(exprError);
        // WHERE must be boolean-valued: a bare int/str column or literal is rejected.
        else if (!isBooleanExpr(node.predicate, input)) errors.push('WHERE 谓词必须是布尔表达式');
      }
    } else if (node.kind === 'project') {
      const input = schemaOf(node.input);
      inputSchemas.push({ port: 'in', schema: input });
      if (!node.input) errors.push('未连接输入');
      else if (!input && !cyclic) errors.push('输入无效');
      if (input) {
        const cols: ColumnSpec[] = [];
        for (const ref of node.columns) {
          const spec = input.find((c) => c.key === ref);
          if (!spec) errors.push(`投影列引用无效: ${ref}`);
          else cols.push({ ...spec });
        }
        // Zero retained columns is legal: bag({}) is the count of zero-arity
        // tuples, i.e. a list of (possibly repeated) empty rows. So we do not
        // force a column here.
        // Preserve bag multiplicity: each input row maps to exactly one output.
        schema = cols;
      }
    } else if (node.kind === 'join') {
      const left = schemaOf(node.left);
      const right = schemaOf(node.right);
      inputSchemas.push({ port: 'left', schema: left }, { port: 'right', schema: right });
      if (!node.left) errors.push('左输入未连接');
      if (!node.right) errors.push('右输入未连接');
      if (node.left && !left && !cyclic) errors.push('左输入无效');
      if (node.right && !right && !cyclic) errors.push('右输入无效');
      if (left && right) {
        if (node.leftKeys.length === 0 || node.leftKeys.length !== node.rightKeys.length) {
          errors.push('连接键数量不一致');
        }
        for (let i = 0; i < node.leftKeys.length; i++) {
          const lk = left.find((c) => c.key === node.leftKeys[i]);
          const rk = right.find((c) => c.key === node.rightKeys[i]);
          if (!lk) errors.push(`左连接键无效: ${node.leftKeys[i]}`);
          if (!rk) errors.push(`右连接键无效: ${node.rightKeys[i]}`);
          if (lk && rk && lk.type !== rk.type) {
            errors.push(`连接键类型不同: ${lk.type} vs ${rk.type}（不做隐式转换）`);
          }
        }
        const sideCols = joinSideColumns(node, left, right);
        schema = [...sideCols.left, ...sideCols.right];
      }
    } else if (node.kind === 'reach') {
      const edge = schemaOf(node.edge);
      const seed = schemaOf(node.seed);
      inputSchemas.push({ port: 'edge', schema: edge }, { port: 'seed', schema: seed });
      if (!node.edge) errors.push('边表输入未连接');
      if (!node.seed) errors.push('种子表输入未连接');
      if (node.edge && !edge && !cyclic) errors.push('边表输入无效');
      if (node.seed && !seed && !cyclic) errors.push('种子输入无效');
      let edgeFrom: ColumnSpec | undefined;
      let edgeTo: ColumnSpec | undefined;
      let seedCol: ColumnSpec | undefined;
      if (edge) {
        edgeFrom = edge.find((c) => c.key === node.edgeFromCol);
        edgeTo = edge.find((c) => c.key === node.edgeToCol);
        if (!node.edgeFromCol) errors.push('未选择边表起点列（from）');
        else if (!edgeFrom) errors.push(`边表起点列引用无效: ${node.edgeFromCol}`);
        if (!node.edgeToCol) errors.push('未选择边表终点列（to）');
        else if (!edgeTo) errors.push(`边表终点列引用无效: ${node.edgeToCol}`);
        if (edgeFrom && edgeTo && edgeFrom.key === edgeTo.key) {
          errors.push('边表两列必须是两个不同的列');
        }
        if (edgeFrom && edgeTo && edgeFrom.type !== edgeTo.type) {
          errors.push(`边表两列类型不同: ${edgeFrom.type} vs ${edgeTo.type}（顶点必须同型）`);
        }
      }
      if (seed) {
        seedCol = seed.find((c) => c.key === node.seedCol);
        if (!node.seedCol) errors.push('未选择种子来源列');
        else if (!seedCol) errors.push(`种子列引用无效: ${node.seedCol}`);
        if (edgeFrom && seedCol && edgeFrom.type !== seedCol.type) {
          errors.push(`种子列类型 ${seedCol.type} 与边表顶点类型 ${edgeFrom.type} 不同（不做隐式转换）`);
        }
      }
      // Fixed output identity: the derived relation always exposes
      // reach.source / reach.node with node ids of the same vertex type. The
      // `node` column is a derived reachability endpoint, NOT the edge table's
      // own `to` column identity (different key/owner/provenance).
      const vertexType: ColType = edgeFrom?.type ?? seedCol?.type ?? 'int';
      schema = [
        { key: `${node.id}#source`, name: 'reach.source', owner: 'reach', base: 'source', type: vertexType },
        { key: `${node.id}#node`, name: 'reach.node', owner: 'reach', base: 'node', type: vertexType },
      ];
    }

    const ownConsumers = consumers.get(node.id) ?? [];
    // Multiple consumers are allowed; each consumer opens its own cursor and
    // all of that branch's work is charged again in the metrics.
    infos.set(node.id, {
      node,
      schema,
      inputSchemas,
      error: errors.length ? errors.join('；') : null,
      consumers: ownConsumers,
    });
  }

  // Nodes unreachable from the cyclic check still need entries.
  for (const node of plan.nodes) {
    if (!infos.has(node.id)) {
      infos.set(node.id, {
        node,
        schema: [],
        inputSchemas: [],
        error: cyclic ? '计划中存在环，无法执行' : '输入无效',
        consumers: consumers.get(node.id) ?? [],
      });
    }
  }
  return infos;
}

/** Validate an expression against an input schema. Returns first error text. */
export function validateExpr(expr: Expr, schema: ColumnSpec[]): string | null {
  try {
    validateExprInner(expr, schema);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function validateExprInner(expr: Expr, schema: ColumnSpec[]): void {
  switch (expr.kind) {
    case 'col': {
      if (!schema.some((c) => c.key === expr.ref)) throw new ExprError(`未知列引用 "${expr.ref}"`);
      return;
    }
    case 'lit': {
      const ctx = { schema, row: { rid: 0, values: [] } };
      const cell = evalCell(expr, ctx);
      // A typed NULL literal is valid; anything else must match the type.
      if (cell.t !== 'null' && cell.t !== expr.type) {
        throw new ExprError(`字面量 "${expr.raw}" 不是 ${expr.type}`);
      }
      return;
    }
    case 'cmp': {
      const lt = exprType(expr.left, schema);
      const rt = exprType(expr.right, schema);
      validateExprInner(expr.left, schema);
      validateExprInner(expr.right, schema);
      if (lt !== rt) throw new ExprError(`比较两侧类型不同: ${lt} vs ${rt}（不做隐式转换）`);
      if (lt === 'bool' && expr.op !== '=' && expr.op !== '<>') {
        throw new ExprError('布尔值只支持 = 与 <> 比较');
      }
      return;
    }
    case 'and':
    case 'or':
      for (const item of expr.items) {
        if (!isBooleanExpr(item, schema)) throw new ExprError('AND/OR 的每个分支必须是布尔表达式');
        validateExprInner(item, schema);
      }
      return;
    case 'not':
      if (!isBooleanExpr(expr.item, schema)) throw new ExprError('NOT 需要布尔表达式');
      validateExprInner(expr.item, schema);
      return;
    case 'isNull':
    case 'isNotNull':
      validateExprInner(expr.item, schema);
      return;
  }
}

/**
 * Nodes reachable upstream from the root. Disconnected drafting cards are
 * allowed to be incomplete; only the executed subplan must be error-free.
 */
export function reachableFromRoot(plan: Plan): Set<NodeId> {
  const out = new Set<NodeId>();
  const byId = new Map(plan.nodes.map((n) => [n.id, n]));
  if (!plan.rootId) return out;
  const stack = [plan.rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    const node = byId.get(id);
    if (!node) continue;
    for (const port of inputPorts(node)) {
      const src = getInput(node, port);
      if (src) stack.push(src);
    }
  }
  return out;
}

/** Explain the plan's validity for UI (root must exist and be error-free). */
export function planStatus(
  plan: Plan,
  infos: Map<NodeId, NodeInfo>,
): { ok: false; error: string } | { ok: true; info: NodeInfo } {
  if (plan.nodes.length === 0) return { ok: false, error: '画布为空，请先添加卡片' };
  if (!plan.rootId) return { ok: false, error: '尚未指定输出卡片' };
  const info = infos.get(plan.rootId);
  if (!info) return { ok: false, error: '输出卡片不存在' };
  const reachable = reachableFromRoot(plan);
  // Validate the executed subplan; unreachable drafting cards are ignored.
  for (const id of reachable) {
    const i = infos.get(id);
    if (!i) return { ok: false, error: `卡片 ${id} 不存在` };
    if (i.error) return { ok: false, error: `卡片 ${id}：${i.error}` };
  }
  return { ok: true, info };
}

/** Human summary on each card. */
export function describeNode(node: PlanNode, infos: Map<NodeId, NodeInfo>, tables: BaseTable[]): string {
  switch (node.kind) {
    case 'source': {
      const t = tables.find((tb) => tb.id === node.tableId);
      return t ? `${t.columns.length} 列 · ${t.rows.length} 行` : '表缺失';
    }
    case 'filter': {
      const schema = infos.get(node.id)?.inputSchemas[0]?.schema ?? [];
      return `WHERE ${exprLabel(node.predicate, schema ?? [])}`;
    }
    case 'project': {
      const schema = infos.get(node.id)?.inputSchemas[0]?.schema ?? [];
      if (!node.columns.length) return '未选择列';
      const names = node.columns.map((ref) => schema?.find((c) => c.key === ref)?.name ?? ref);
      return names.join(', ');
    }
    case 'join': {
      const leftSchema = infos.get(node.id)?.inputSchemas.find((s) => s.port === 'left')?.schema;
      const rightSchema = infos.get(node.id)?.inputSchemas.find((s) => s.port === 'right')?.schema;
      const parts = node.leftKeys.map((l, i) => {
        const lk = leftSchema?.find((c) => c.key === l)?.name ?? '?';
        const rk = rightSchema?.find((c) => c.key === node.rightKeys[i])?.name ?? '?';
        return `${lk} = ${rk}`;
      });
      const strat = node.strategy === 'hash' ? '右侧建桶哈希' : '逐行嵌套';
      const aliases =
        node.leftAlias || node.rightAlias
          ? ` · 别名 ${node.leftAlias || '（原）'} / ${node.rightAlias || '（原）'}`
          : '';
      return `${node.joinKind === 'left' ? 'LEFT' : 'INNER'} ON ${parts.join(' AND ') || '（未设键）'} · ${strat}${aliases}`;
    }
    case 'reach': {
      const edgeSchema = infos.get(node.id)?.inputSchemas.find((s) => s.port === 'edge')?.schema ?? [];
      const seedSchema = infos.get(node.id)?.inputSchemas.find((s) => s.port === 'seed')?.schema ?? [];
      const fromName = edgeSchema.find((c) => c.key === node.edgeFromCol)?.name ?? '?';
      const toName = edgeSchema.find((c) => c.key === node.edgeToCol)?.name ?? '?';
      const seedName = seedSchema.find((c) => c.key === node.seedCol)?.name ?? '?';
      const org = node.strategy === 'closure' ? '全闭包后取源行' : '逐源遍历';
      const ask = node.requests.length ? `请求 ${node.requests.length} 源` : '请求=种子表全部';
      return `边 ${fromName} → ${toName} · 种子 ${seedName} · ${org} · ${ask}`;
    }
  }
}

/** Relation view of a compiled node schema with empty rows (for pickers). */
export function emptyRelation(schema: ColumnSpec[]): Relation {
  return { schema, rows: [] };
}

/** Type-safe helper used by the UI when creating a comparison literal. */
export function literalForType(type: ColType): string {
  return type === 'int' ? '0' : type === 'bool' ? 'true' : '';
}

export function rowDigest(relation: Relation, row: BagRow, limit = 3): string {
  return row.values
    .slice(0, limit)
    .map((v) => (v.t === 'null' ? 'NULL' : v.t === 'int' ? v.v.toString() : v.t === 'str' ? v.v : v.v ? 'true' : 'false'))
    .join(' · ');
}
