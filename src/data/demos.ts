/**
 * Built-in demo content. Each demo bundles base tables plus a plan; plans and
 * table layouts are plain data so they can be round-tripped through IndexedDB.
 *
 * All plans here are exercised by the local engine only; no database answers
 * are pre-baked anywhere in this file.
 */

import { intCell, strCell, boolCell, NULL_CELL, Cell } from '../engine/values';
import { BaseTable, createBaseTable, setBaseRows } from '../engine/table';
import { Expr, exprCol, exprLit, exprCmp, exprOr, exprIsNull } from '../engine/expr';
import { Plan, PlanNode } from '../engine/plan';

export interface CardPos {
  x: number;
  y: number;
}

export interface DemoBundle {
  id: string;
  title: string;
  blurb: string;
  tables: BaseTable[];
  plan: Plan;
  layout: Record<string, CardPos>;
}

const I = (n: number | string): Cell => intCell(BigInt(n));
const S = (s: string): Cell => strCell(s);
const B = (b: boolean): Cell => boolCell(b);

function seeded<T>(seed: number): () => number {
  // Deterministic 32-bit LCG: demos are reproducible across sessions.
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function source(id: string, table: BaseTable): PlanNode {
  return { id, kind: 'source', tableId: table.id };
}

/** Small left/right pair used by the NULL-key walk-through. */
export function nullKeyDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)], [NULL_CELL]]);
  const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)]]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'join1',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'nested',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
    ],
    rootId: 'join1',
  };
  return {
    id: 'null-keys',
    title: 'NULL 键：内连 4 行 / 左连 5 行',
    blurb: '左表键 1,1,NULL；右表键 1,1。初始为内连接（4 行）；把连接卡切到“左外连接”即得 5 行，第 5 行右侧为补空。NULL 不进入相等匹配。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, join1: { x: 380, y: 150 } },
  };
}

export function nullFilterDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)], [NULL_CELL]]);
  const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)]]);
  const predicate: Expr = exprIsNull(exprCol('jl#r0'));
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jl',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'left',
        strategy: 'nested',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
      { id: 'flt', kind: 'filter', input: 'jl', predicate },
    ],
    rootId: 'flt',
  };
  return {
    id: 'null-filter',
    title: '左连接 + WHERE r.id IS NULL',
    blurb: '只有那条“无匹配补空”的左行保留；把谓词改成 r.id = NULL 则一行都不剩（UNKNOWN 不是 TRUE）。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jl: { x: 360, y: 150 }, flt: { x: 680, y: 150 } },
  };
}

/**
 * The exact walk-through from the brief: inner-join the 3-row / 2-row pair and
 * project only the key. The result is 4 rows of `1`, not a single row.
 */
export function keyProjectDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)], [NULL_CELL]]);
  const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)]]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
      { id: 'pj', kind: 'project', input: 'jn', columns: ['jn#l0'] },
    ],
    rootId: 'pj',
  };
  return {
    id: 'key-project',
    title: '投影键：4 个 1 仍是 4 行',
    blurb: '左 {1,1,NULL} × 右 {1,1} 内连 4 行；只投影键列后仍是 4 行 1（袋不去重）。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jn: { x: 360, y: 150 }, pj: { x: 680, y: 150 } },
  };
}

export function bagDemo(): DemoBundle {
  const L = setBaseRows(
    createBaseTable('e', [
      { name: 'id', type: 'int' },
      { name: 'tag', type: 'str' },
    ]),
    [[I(1), S('a')], [I(1), S('a')], [I(2), S('b')]],
  );
  const R = setBaseRows(createBaseTable('p', [{ name: 'id', type: 'int' }, { name: 'name', type: 'str' }]), [
    [I(1), S('x')],
    [I(1), S('y')],
    [I(2), S('z')],
  ]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['e.id'],
        rightKeys: ['p.id'],
        leftAlias: 'e',
        rightAlias: 'p',
      },
      { id: 'pj', kind: 'project', input: 'jn', columns: ['jn#l0', 'jn#r1'] },
    ],
    rootId: 'pj',
  };
  return {
    id: 'bag',
    title: '袋语义：重复行与投影重数',
    blurb: '两行 (1,a) 是不同记录；连接按每个来源行对产出；投影只选列，不会把重复并成一行。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jn: { x: 360, y: 150 }, pj: { x: 680, y: 150 } },
  };
}

export function truthDemo(): DemoBundle {
  const T = setBaseRows(
    createBaseTable('t', [
      { name: 'a', type: 'bool' },
      { name: 'b', type: 'bool' },
    ]),
    [
      [B(true), B(true)],
      [B(true), B(false)],
      [B(false), B(true)],
      [B(false), B(false)],
      [NULL_CELL, B(false)],
      [B(false), NULL_CELL],
      [NULL_CELL, NULL_CELL],
    ],
  );
  // a OR b over bool columns. Rows where the result is UNKNOWN are dropped by
  // WHERE (only TRUE survives) — and they are not silently treated as FALSE.
  const predicate = exprOr(
    exprCmp('=', exprCol('t.a'), exprLit('bool', 'true')),
    exprCmp('=', exprCol('t.b'), exprLit('bool', 'true')),
  );
  const plan: Plan = {
    nodes: [
      source('srcT', T),
      { id: 'flt', kind: 'filter', input: 'srcT', predicate },
    ],
    rootId: 'flt',
  };
  return {
    id: 'truth',
    title: '三值逻辑：WHERE (a AND b)',
    blurb: '对比右侧三值真值表：FALSE AND UNKNOWN 为 FALSE（保留过滤），但 TRUE AND UNKNOWN 为 UNKNOWN（被丢弃）。',
    tables: [T],
    plan,
    layout: { srcT: { x: 40, y: 150 }, flt: { x: 360, y: 150 } },
  };
}

export function selfJoinDemo(): DemoBundle {
  const P = setBaseRows(
    createBaseTable('emp', [
      { name: 'id', type: 'int' },
      { name: 'boss', type: 'int' },
    ]),
    [[I(1), NULL_CELL], [I(2), I(1)], [I(3), I(1)], [I(4), I(2)], [NULL_CELL, I(2)]],
  );
  const plan: Plan = {
    nodes: [
      source('srcA', P),
      source('srcB', P),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcA',
        right: 'srcB',
        joinKind: 'inner',
        strategy: 'nested',
        leftKeys: ['emp.boss'],
        rightKeys: ['emp.id'],
        leftAlias: 'worker',
        rightAlias: 'boss',
      },
    ],
    rootId: 'jn',
  };
  return {
    id: 'self-join',
    title: '自连接：左右同名列必须带别名',
    blurb: '同一张 emp 表接两次；输出列是 worker.* 与 boss.*，不会出现两个 emp.id 无法区分。',
    tables: [P],
    plan,
    layout: { srcA: { x: 40, y: 40 }, srcB: { x: 40, y: 260 }, jn: { x: 360, y: 150 } },
  };
}

export function emptyRightDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(2)], [NULL_CELL]]);
  const R = createBaseTable('r', [{ name: 'id', type: 'int' }, { name: 'k', type: 'str' }]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'left',
        strategy: 'hash',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
    ],
    rootId: 'jn',
  };
  return {
    id: 'empty-right',
    title: '空右表：左连接给每个左行补 NULL',
    blurb: '右表 0 行：左表的 3 行（含 NULL 键）各保留一条、右侧全 NULL。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jn: { x: 360, y: 150 } },
  };
}

/**
 * Two 2,500-row tables sharing a 5-value key with heavy duplication. A complete
 * inner join outputs 5 × 500 × 500 = 1,250,000 rows; the card compares a full
 * run against a 20-row peek of the same plan.
 */
export function bigDemo(): DemoBundle {
  // Exactly 500 rows per key on each side: a full inner join emits
  // 5 × 500 × 500 = 1,250,000 rows, deterministic and easy to audit.
  const keys = [I(7), I(11), I(13), I(19), I(23)];
  const pick = (i: number) => keys[i % keys.length];
  const L = setBaseRows(
    createBaseTable('bigL', [
      { name: 'id', type: 'int' },
      { name: 'payload', type: 'str' },
    ]),
    Array.from({ length: 2500 }, (_, i) => [pick(i), S(`L${i}`)]),
  );
  const R = setBaseRows(
    createBaseTable('bigR', [
      { name: 'id', type: 'int' },
      { name: 'payload', type: 'str' },
    ]),
    Array.from({ length: 2500 }, (_, i) => [pick(i), S(`R${i}`)]),
  );
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['bigL.id'],
        rightKeys: ['bigR.id'],
        leftAlias: 'L',
        rightAlias: 'R',
      },
    ],
    rootId: 'jn',
  };
  return {
    id: 'big',
    title: '两张大表：2500 × 2500 重复键',
    blurb: '完整执行与“只看前 20 行”是同一计划。对比建桶、比较、首批产出与驻留；不全跑完时总行数显示“未定”。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 300 }, jn: { x: 400, y: 170 } },
  };
}

/**
 * Canonical positive-recursion walk-through from the brief: edges a→b, b→a,
 * b→c and a single seed a. Dedup union fixed point yields exactly
 * (a,a),(a,b),(a,c); the a↔b cycle never creates infinite paths.
 */
export function reachLoopDemo(): DemoBundle {
  const G = setBaseRows(
    createBaseTable('g', [
      { name: 'src', type: 'str' },
      { name: 'dst', type: 'str' },
    ]),
    [[S('a'), S('b')], [S('b'), S('a')], [S('b'), S('c')]],
  );
  const SD = setBaseRows(createBaseTable('sd', [{ name: 's', type: 'str' }]), [[S('a')]]);
  const plan: Plan = {
    nodes: [
      source('srcG', G),
      source('srcSeed', SD),
      {
        id: 'rc1',
        kind: 'reach',
        edge: 'srcG',
        seed: 'srcSeed',
        edgeFromCol: 'g.src',
        edgeToCol: 'g.dst',
        seedCol: 'sd.s',
        strategy: 'walk',
        requests: [{ key: 's:a', label: 'a' }],
      },
    ],
    rootId: 'rc1',
  };
  return {
    id: 'reach-loop',
    title: '正递归可达：a↔b 成环 + b→c，种子 a',
    blurb:
      '去重并定点：只有 (a,a) 零步、(a,b) 一跳、(a,c) 两跳；环上的重复扩展被集合并吸收。点关系可逐跳追查真实边见证。',
    tables: [G, SD],
    plan,
    layout: { srcG: { x: 40, y: 60 }, srcSeed: { x: 40, y: 300 }, rc1: { x: 420, y: 170 } },
  };
}

/**
 * Diamond with two disjoint paths s→a→t and s→b→t. Deleting either first hop
 * (or either last hop) leaves the other path intact — the required
 * "delete one edge, still reachable" exercise with re-check and re-witness.
 */
export function reachDiamondDemo(): DemoBundle {
  const G = setBaseRows(
    createBaseTable('d', [
      { name: 'src', type: 'str' },
      { name: 'dst', type: 'str' },
    ]),
    [
      [S('s'), S('a')],
      [S('s'), S('b')],
      [S('a'), S('t')],
      [S('b'), S('t')],
    ],
  );
  const SD = setBaseRows(createBaseTable('ds', [{ name: 's', type: 'str' }]), [[S('s')]]);
  const plan: Plan = {
    nodes: [
      source('srcD', G),
      source('srcDS', SD),
      {
        id: 'rcD',
        kind: 'reach',
        edge: 'srcD',
        seed: 'srcDS',
        edgeFromCol: 'd.src',
        edgeToCol: 'd.dst',
        seedCol: 'ds.s',
        strategy: 'walk',
        requests: [{ key: 's:s', label: 's' }],
      },
    ],
    rootId: 'rcD',
  };
  return {
    id: 'reach-diamond',
    title: '菱形双路：删一条边仍可达（见证重核练习）',
    blurb:
      's 到 t 有 s→a→t 与 s→b→t 两条真实路径。在下方见证链里点“删除此边”（或到表数据页删行），面板会重核：旧见证消失但 t 仍可达，并恢复另一条边链。',
    tables: [G, SD],
    plan,
    layout: { srcD: { x: 40, y: 60 }, srcDS: { x: 40, y: 320 }, rcD: { x: 420, y: 170 } },
  };
}

/** Edge-case kitchen sink: self-loop, duplicate edges, isolated seed, mutual cycle. */
export function reachCasesDemo(): DemoBundle {
  const G = setBaseRows(
    createBaseTable('gx', [
      { name: 'src', type: 'str' },
      { name: 'dst', type: 'str' },
    ]),
    [
      [S('x'), S('x')], // self-loop
      [S('x'), S('y')], // edge 1
      [S('x'), S('y')], // duplicate edge row (new stable rid, same pair)
      [S('y'), S('z')],
      [S('p'), S('q')],
      [S('q'), S('p')], // mutual cycle
    ],
  );
  const SD = setBaseRows(
    createBaseTable('sx', [{ name: 's', type: 'str' }]),
    [[S('x')], [S('iso')], [S('p')]], // iso is an isolated seed
  );
  const SE = createBaseTable('se', [{ name: 's', type: 'str' }]); // empty seed table
  const plan: Plan = {
    nodes: [
      source('srcGX', G),
      source('srcSX', SD),
      source('srcSE', SE),
      {
        id: 'rcX',
        kind: 'reach',
        edge: 'srcGX',
        seed: 'srcSX',
        edgeFromCol: 'gx.src',
        edgeToCol: 'gx.dst',
        seedCol: 'sx.s',
        strategy: 'walk',
        requests: [], // ask every seed row: x, iso, p
      },
    ],
    rootId: 'rcX',
  };
  return {
    id: 'reach-cases',
    title: '边界合集：孤点 / 自环 / 重边 / 互环 / 空种子表',
    blurb:
      '种子 x、iso、p：x 经重边与自环仍只得到 (x,x),(x,y),(x,z)；iso 只有零步 (iso,iso)；p↔q 互环收敛为 (p,p),(p,q)。把递归卡的种子来源卡改绑到空表 se（或在卡片面板操作）可验证空种子 → 0 行。',
    tables: [G, SD, SE],
    plan,
    layout: { srcGX: { x: 40, y: 40 }, srcSX: { x: 40, y: 260 }, srcSE: { x: 40, y: 440 }, rcX: { x: 440, y: 220 } },
  };
}

/** Empty seed table: the fixed point still converges immediately to 0 pairs. */
export function reachEmptyDemo(): DemoBundle {
  const G = setBaseRows(
    createBaseTable('ge', [
      { name: 'src', type: 'str' },
      { name: 'dst', type: 'str' },
    ]),
    [[S('a'), S('b')], [S('b'), S('c')]],
  );
  const SD = createBaseTable('se0', [{ name: 's', type: 'str' }]); // 0 seed rows
  const plan: Plan = {
    nodes: [
      source('srcGE', G),
      source('srcSE0', SD),
      {
        id: 'rcE',
        kind: 'reach',
        edge: 'srcGE',
        seed: 'srcSE0',
        edgeFromCol: 'ge.src',
        edgeToCol: 'ge.dst',
        seedCol: 'se0.s',
        strategy: 'walk',
        requests: [],
      },
    ],
    rootId: 'rcE',
  };
  return {
    id: 'reach-empty',
    title: '空种子：没有来源就没有任何 (source,node)',
    blurb: '边表有 a→b→c，但种子表 0 行：0 步基例为空，定点立刻收敛，结果 0 行；面板仍展示轮次与计数器（边表已物化但不触发扩展）。',
    tables: [G, SD],
    plan,
    layout: { srcGE: { x: 40, y: 80 }, srcSE0: { x: 40, y: 280 }, rcE: { x: 420, y: 170 } },
  };
}

/**
 * The performance scenario from the brief: a 512-node chain (511 edges), a
 * 128-source seed table (0..127), and the card initially asks exactly one
 * source (0). The ReachPanel lab then runs the 1-source → 128-rotation sequence
 * under both organizations and can append 512 deterministic dense cross edges.
 */
export function reachChainDemo(): DemoBundle {
  const N = 512;
  const edges: Cell[][] = [];
  for (let i = 0; i < N - 1; i++) edges.push([I(i), I(i + 1)]);
  const G = setBaseRows(
    createBaseTable('chainE', [
      { name: 'src', type: 'int' },
      { name: 'dst', type: 'int' },
    ]),
    edges,
  );
  const seeds: Cell[][] = [];
  for (let i = 0; i < 128; i++) seeds.push([I(i)]);
  const SD = setBaseRows(createBaseTable('chainS', [{ name: 's', type: 'int' }]), seeds);
  const plan: Plan = {
    nodes: [
      source('srcChainE', G),
      source('srcChainS', SD),
      {
        id: 'rcChain',
        kind: 'reach',
        edge: 'srcChainE',
        seed: 'srcChainS',
        edgeFromCol: 'chainE.src',
        edgeToCol: 'chainE.dst',
        seedCol: 'chainS.s',
        strategy: 'walk',
        requests: [{ key: 'i:0', label: '0' }],
      },
    ],
    rootId: 'rcChain',
  };
  return {
    id: 'reach-chain',
    title: '512 节点链：先问 1 源，再轮流 128 源 + 稠密跨边',
    blurb:
      '递归面板下半部的剧本用真实计数器对比逐源遍历与全图闭包：链上 1 源成本、128 源重复访边、闭包首问承担 512 源全部关系与见证空间；点“追加稠密跨边”后按新图复测。两组织集合始终一致。',
    tables: [G, SD],
    plan,
    layout: { srcChainE: { x: 40, y: 60 }, srcChainS: { x: 40, y: 320 }, rcChain: { x: 460, y: 180 } },
  };
}

/** Reach output flows back into filter + join as a fixed-identity read-only derived table. */
export function reachDerivedDemo(): DemoBundle {
  const G = setBaseRows(
    createBaseTable('g2', [
      { name: 'src', type: 'str' },
      { name: 'dst', type: 'str' },
    ]),
    [[S('a'), S('b')], [S('b'), S('a')], [S('b'), S('c')]],
  );
  const SD = setBaseRows(createBaseTable('sd2', [{ name: 's', type: 'str' }]), [[S('a')]]);
  const N = setBaseRows(
    createBaseTable('nodes', [
      { name: 'id', type: 'str' },
      { name: 'kind', type: 'str' },
    ]),
    [[S('a'), S('seed')], [S('b'), S('cycle')], [S('c'), S('target')]],
  );
  const plan: Plan = {
    nodes: [
      source('srcG2', G),
      source('srcS2', SD),
      source('srcN', N),
      {
        id: 'rc2',
        kind: 'reach',
        edge: 'srcG2',
        seed: 'srcS2',
        edgeFromCol: 'g2.src',
        edgeToCol: 'g2.dst',
        seedCol: 'sd2.s',
        strategy: 'walk',
        requests: [{ key: 's:a', label: 'a' }],
      },
      {
        id: 'flt2',
        kind: 'filter',
        input: 'rc2',
        predicate: exprCmp('=', exprCol('rc2#node'), exprLit('str', 'c')),
      },
      {
        id: 'jn2',
        kind: 'join',
        left: 'flt2',
        right: 'srcN',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['rc2#node'],
        rightKeys: ['nodes.id'],
        leftAlias: 'rc',
        rightAlias: 'n',
      },
    ],
    rootId: 'jn2',
  };
  return {
    id: 'reach-derived',
    title: '递归结果回流：reach.node 接筛选与连接',
    blurb:
      '可达卡输出是固定两列身份 reach.source / reach.node 的只读派生表；先 WHERE reach.node = c 得 (a,c)，再与节点表按 reach.node = nodes.id 内连，得到 c/target。node 列的身份是派生端点，不是边表 g2.dst 的原行身份。',
    tables: [G, SD, N],
    plan,
    layout: {
      srcG2: { x: 40, y: 40 },
      srcS2: { x: 40, y: 240 },
      srcN: { x: 40, y: 440 },
      rc2: { x: 380, y: 120 },
      flt2: { x: 700, y: 120 },
      jn2: { x: 1020, y: 120 },
    },
  };
}

/** Clone helper so each demo instance holds independent table identities. */
export function cloneBundle(bundle: DemoBundle): DemoBundle {
  return JSON.parse(JSON.stringify(bundle, (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v)), (_k, v) =>
    typeof v === 'object' && v && '__bigint' in v ? BigInt(v.__bigint) : v,
  ) as DemoBundle;
}

export function allDemos(): DemoBundle[] {
  return [
    nullKeyDemo(),
    nullFilterDemo(),
    bagDemo(),
    keyProjectDemo(),
    truthDemo(),
    selfJoinDemo(),
    emptyRightDemo(),
    bigDemo(),
    reachLoopDemo(),
    reachDiamondDemo(),
    reachCasesDemo(),
    reachEmptyDemo(),
    reachChainDemo(),
    reachDerivedDemo(),
  ];
}

export const TRUTH_TABLE: Array<{ a: 'T' | 'F' | 'U'; b: 'T' | 'F' | 'U'; and: string; or: string; not: string }> = [
  { a: 'T', b: 'T', and: 'TRUE', or: 'TRUE', not: 'FALSE' },
  { a: 'T', b: 'F', and: 'FALSE', or: 'TRUE', not: 'FALSE' },
  { a: 'T', b: 'U', and: 'UNKNOWN', or: 'TRUE', not: 'FALSE' },
  { a: 'F', b: 'T', and: 'FALSE', or: 'TRUE', not: 'TRUE' },
  { a: 'F', b: 'F', and: 'FALSE', or: 'FALSE', not: 'TRUE' },
  { a: 'F', b: 'U', and: 'FALSE', or: 'UNKNOWN', not: 'TRUE' },
  { a: 'U', b: 'T', and: 'UNKNOWN', or: 'TRUE', not: 'UNKNOWN' },
  { a: 'U', b: 'F', and: 'FALSE', or: 'UNKNOWN', not: 'UNKNOWN' },
  { a: 'U', b: 'U', and: 'UNKNOWN', or: 'UNKNOWN', not: 'UNKNOWN' },
];
