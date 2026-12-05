// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { intCell, strCell, Cell } from './values';
import { BaseTable, createBaseTable, setBaseRows } from './table';
import { Plan } from './plan';
import { executePlan } from './executor';
import { allDemos } from '../data/demos';
import {
  buildChainScenario,
  buildDenseCrossEdges,
  diffReachReports,
  evaluateReach,
  factKeyOf,
  runReachScript,
  ReachReport,
  RawEdge,
  RawSeed,
} from './reach';

const S = (s: string): Cell => strCell(s);
const I = (n: number | bigint): Cell => intCell(BigInt(n));

function strEdges(pairs: Array<[string, string]>, tableId = 'g'): RawEdge[] {
  return pairs.map(([a, b], i) => ({
    rowRid: i + 1,
    base: { tableId, rid: i + 1 },
    from: S(a),
    to: S(b),
  }));
}

function strSeeds(values: string[], tableId = 'sd'): RawSeed[] {
  return values.map((v, i) => ({ rowRid: i + 1, base: { tableId, rid: i + 1 }, cell: S(v) }));
}

function mustReport(outcome: ReturnType<typeof evaluateReach>): ReachReport {
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome;
}

function pairSet(r: ReachReport): Set<string> {
  return new Set(r.resultFacts.map((f) => `${f.source.label}→${f.node.label}`));
}

describe('positive recursive reachability semantics', () => {
  it('the brief example a→b, b→a, b→c with seed a yields exactly 3 pairs', () => {
    const r = mustReport(
      evaluateReach({
        edgeType: 'str',
        seedType: 'str',
        edges: strEdges([
          ['a', 'b'],
          ['b', 'a'],
          ['b', 'c'],
        ]),
        seeds: strSeeds(['a']),
        requests: [{ key: 's:a', label: 'a' }],
        strategy: 'walk',
      }),
    );
    expect([...pairSet(r)].sort()).toEqual(['a→a', 'a→b', 'a→c']);
    expect(r.resultFacts).toHaveLength(3);
    expect(r.counters.derivedFacts).toBe(2);
    expect(r.counters.seedFacts).toBe(1);
    // The cycle extension (b→a back to the seed) is absorbed by the dedup union.
    expect(r.counters.mergeDuplicates).toBe(1);
    expect(r.converged).toBe(true);
  });

  it('every non-seed fact carries a finite witness of real edges with stable ids', () => {
    const r = mustReport(
      evaluateReach({
        edgeType: 'str',
        seedType: 'str',
        edges: strEdges([
          ['a', 'b'],
          ['b', 'a'],
          ['b', 'c'],
        ]),
        seeds: strSeeds(['a']),
        requests: [{ key: 's:a', label: 'a' }],
        strategy: 'walk',
      }),
    );
    const ac = r.facts.get(factKeyOf('s:a', 's:c'))!;
    expect(ac.hops).toBe(2);
    const chain = r.witnessChain(ac.key);
    expect(chain.map((e) => `${e.from.label}→${e.to.label}`)).toEqual(['a→b', 'b→c']);
    expect(chain.map((e) => e.edgeRef)).toEqual(['g#1', 'g#3']);
    // The one-hop fact witness is the exact producing edge.
    const ab = r.facts.get(factKeyOf('s:a', 's:b'))!;
    expect(r.witnessChain(ab.key).map((e) => e.edgeRef)).toEqual(['g#1']);
    // Seed self has an empty (zero-step) witness.
    const aa = r.facts.get(factKeyOf('s:a', 's:a'))!;
    expect(aa.seed).toBe(true);
    expect(r.witnessChain(aa.key)).toEqual([]);
  });

  it('self-loops, duplicate edges, isolated seeds and mutual cycles stay finite and deduped', () => {
    const r = mustReport(
      evaluateReach({
        edgeType: 'str',
        seedType: 'str',
        edges: strEdges([
          ['x', 'x'], // self-loop
          ['x', 'y'],
          ['x', 'y'], // duplicate pair, distinct row identity
          ['y', 'z'],
          ['p', 'q'],
          ['q', 'p'], // mutual cycle
        ], 'gx'),
        seeds: strSeeds(['x', 'iso', 'p'], 'sx'),
        requests: [], // empty request list => all seed rows
        strategy: 'walk',
      }),
    );
    expect([...pairSet(r)].sort()).toEqual(['iso→iso', 'p→p', 'p→q', 'x→x', 'x→y', 'x→z']);
    expect(r.counters.duplicateEdgeRows).toBe(1);
    // Six edge records are all scanned (the duplicate row is real work), but the
    // relation set never gains multiplicity.
    expect(r.counters.edgeVisits).toBe(6);
    expect(r.facts.size).toBe(6);
  });

  it('empty seed table produces an empty result and a converged round-0 report', () => {
    const r = mustReport(
      evaluateReach({
        edgeType: 'str',
        seedType: 'str',
        edges: strEdges([
          ['a', 'b'],
          ['b', 'c'],
        ]),
        seeds: [],
        requests: [],
        strategy: 'walk',
      }),
    );
    expect(r.resultFacts).toEqual([]);
    expect(r.counters.seedFacts).toBe(0);
    expect(r.counters.newRelations).toBe(0);
    expect(r.rounds[0].added).toEqual([]);
    expect(r.converged).toBe(true);
  });

  it('NULL edge vertices and mismatched types are rejected honestly', () => {
    const nullEdge = evaluateReach({
      edgeType: 'str',
      seedType: 'str',
      edges: [
        { rowRid: 1, from: S('a'), to: { t: 'null' } as Cell },
        ...strEdges([['b', 'c']]).slice(1),
      ],
      seeds: strSeeds(['a']),
      requests: [{ key: 's:a', label: 'a' }],
      strategy: 'walk',
    });
    expect(nullEdge.ok).toBe(false);
    if (!nullEdge.ok) expect(nullEdge.error).toContain('NULL');

    const typeMismatch = evaluateReach({
      edgeType: 'int',
      seedType: 'str',
      edges: [{ rowRid: 1, from: I(1), to: I(2) }],
      seeds: strSeeds(['a']),
      requests: [{ key: 's:a', label: 'a' }],
      strategy: 'walk',
    });
    expect(typeMismatch.ok).toBe(false);
    if (!typeMismatch.ok) expect(typeMismatch.error).toContain('类型');
  });

  it('walk and closure organizations return the same set for the same request', () => {
    // Clean 8-node chain with exactly the 5 requested sources as seed rows.
    const edges: RawEdge[] = Array.from({ length: 7 }, (_, i) => ({
      rowRid: i + 1,
      from: I(i),
      to: I(i + 1),
    }));
    const seeds: RawSeed[] = [0, 1, 2, 3, 4].map((i) => ({ rowRid: i + 1, cell: I(i) }));
    const reqs = [0, 1, 2, 3, 4].map((i) => ({ key: `i:${i}`, label: String(i) }));
    const base = { edgeType: 'int' as const, seedType: 'int' as const, edges, seeds, requests: reqs };
    const walk = mustReport(evaluateReach({ ...base, strategy: 'walk' }));
    const closure = mustReport(evaluateReach({ ...base, strategy: 'closure' }));
    const wk = walk.resultFacts.map((f) => f.key).sort();
    const ck = closure.resultFacts.map((f) => f.key).sort();
    expect(ck).toEqual(wk);
    // Closure seeds every one of the 8 chain vertices: 8*9/2 = 36 facts, 28 visits.
    expect(closure.facts.size).toBe(36);
    expect(closure.counters.edgeVisits).toBe(28);
    // Walk only pays for the 5 asked sources: 30 facts, 25 visits.
    expect(walk.facts.size).toBe(wk.length);
    expect(walk.facts.size).toBe(30);
    expect(walk.counters.edgeVisits).toBe(25);
    expect(walk.counters.edgeVisits).toBeLessThan(closure.counters.edgeVisits);
  });
});

describe('edit re-check (insert keeps evidence, delete re-routes)', () => {
  function diamond(): { before: ReachReport; edges: RawEdge[]; seeds: RawSeed[] } {
    const edges = strEdges(
      [
        ['s', 'a'],
        ['s', 'b'],
        ['a', 't'],
        ['b', 't'],
      ],
      'd',
    );
    const seeds = strSeeds(['s'], 'ds');
    const before = mustReport(
      evaluateReach({ edgeType: 'str', seedType: 'str', edges, seeds, requests: [{ key: 's:s', label: 's' }], strategy: 'walk' }),
    );
    return { before, edges, seeds };
  }

  it('deleting one diamond edge reroutes s→t through the other path', () => {
    const { before, edges, seeds } = diamond();
    // Delete s→a (the first edge row, stable rid 1).
    const afterEdges = edges.filter((e) => e.base?.rid !== 1);
    const after = mustReport(
      evaluateReach({ edgeType: 'str', seedType: 'str', edges: afterEdges, seeds, requests: [{ key: 's:s', label: 's' }], strategy: 'walk' }),
    );
    const recheck = diffReachReports(before, after);
    expect(recheck.edgesRemoved.map((e) => e.edgeRef)).toEqual(['d#1']);
    expect(recheck.removed.map((f) => f.key)).toContain(factKeyOf('s:s', 's:a'));
    const reroutedT = recheck.rerouted.find((r) => r.key === factKeyOf('s:s', 's:t'));
    expect(reroutedT).toBeTruthy();
    expect(reroutedT!.oldHops).toBe(2);
    expect(reroutedT!.newHops).toBe(2);
    // The new witness is exactly the surviving s→b→t path.
    const chain = after.witnessChain(factKeyOf('s:s', 's:t'));
    expect(chain.map((e) => e.edgeRef)).toEqual(['d#2', 'd#4']);
    expect(pairSet(after)).toEqual(new Set(['s→s', 's→b', 's→t']));
  });

  it('deleting the last hop a→t still leaves s→b→t', () => {
    const { before, edges, seeds } = diamond();
    const afterEdges = edges.filter((e) => e.base?.rid !== 3); // a→t is edge row rid 3
    const after = mustReport(
      evaluateReach({ edgeType: 'str', seedType: 'str', edges: afterEdges, seeds, requests: [{ key: 's:s', label: 's' }], strategy: 'walk' }),
    );
    const recheck = diffReachReports(before, after);
    expect(recheck.rerouted.some((r) => r.key === factKeyOf('s:s', 's:t'))).toBe(true);
    expect(after.witnessChain(factKeyOf('s:s', 's:t')).map((e) => e.edgeRef)).toEqual(['d#2', 'd#4']);
  });

  it('inserting a shortcut keeps every old witness as existing evidence', () => {
    const chain4: RawEdge[] = [0, 1, 2].map((i) => ({
      rowRid: i + 1,
      base: { tableId: 'c', rid: i + 1 },
      from: I(i),
      to: I(i + 1),
    }));
    const seeds: RawSeed[] = [{ rowRid: 1, base: { tableId: 'cs', rid: 1 }, cell: I(0) }];
    const req = [{ key: 'i:0', label: '0' }];
    const before = mustReport(evaluateReach({ edgeType: 'int', seedType: 'int', edges: chain4, seeds, requests: req, strategy: 'walk' }));
    const withShortcut = [...chain4, { rowRid: 9, base: { tableId: 'c', rid: 9 }, from: I(0), to: I(3) }];
    const after = mustReport(evaluateReach({ edgeType: 'int', seedType: 'int', edges: withShortcut, seeds, requests: req, strategy: 'walk' }));
    const recheck = diffReachReports(before, after);
    expect(recheck.edgesAdded).toHaveLength(1);
    expect(recheck.removed).toHaveLength(0);
    expect(recheck.rerouted).toHaveLength(0);
    expect(recheck.keptEvidence).toBe(4); // (0,0)..(0,3) old chains all still present
  });
});

describe('multi-source performance script (real counters)', () => {
  it('512 chain: 1 source then 128 rotating sources, walk vs closure ledger', () => {
    const sc = buildChainScenario(512);
    const script = runReachScript({
      graphLabel: '512-chain',
      edgeType: 'int',
      edges: sc.edges,
      seeds: sc.seeds,
      stages: [sc.stage1, sc.stage2],
    });
    expect(script.setsEqual).toBe(true);
    expect(script.walkKeyCount).toBe(57408); // sources 0..127 reachable pairs
    // Stage 1 (source 0 alone): 511 edge visits along the chain.
    expect(script.walk.stages[0].edgeVisits).toBe(511);
    expect(script.walk.stages[0].factsReturned).toBe(512);
    // Stage 2 (sources 0..127): sum_{s=0..127}(511-s) = 57,280 repeated visits.
    expect(script.walk.stages[1].edgeVisits).toBe(57280);
    expect(script.walk.totalEdgeVisits).toBe(57791);
    expect(script.walk.peakResident).toBe(57408);
    // Closure builds ALL 512 sources on stage 1: 131,328 facts, 130,816 visits.
    expect(script.closure.stages[0].edgeVisits).toBe(130816);
    expect(script.closure.stages[0].newRelations).toBe(131328);
    expect(script.closure.peakResident).toBe(131328);
    expect(script.closure.peakWitnessLinks).toBe(130816);
    // Later stages only select rows and recover witnesses: zero graph visits.
    expect(script.closure.stages[1].edgeVisits).toBe(0);
    expect(script.closure.stages[1].factsReturned).toBe(57408);
    expect(script.closure.closureReusedAfterFirst).toBe(true);
    // Witness recovery really traverses chains (source 0 alone sums to 130,816 hops).
    expect(script.closure.stages[0].witnessHopsRecovered).toBe(130816);
    expect(script.walk.stages[1].witnessChainsRecovered).toBe(57408);
  });

  it('after adding dense cross edges both organizations still agree and terminate', () => {
    const sc = buildChainScenario(512);
    const dense = buildDenseCrossEdges(512, 128);
    const script = runReachScript({
      graphLabel: 'chain+dense',
      edgeType: 'int',
      edges: [...sc.edges, ...dense],
      seeds: sc.seeds,
      stages: [sc.stage1, sc.stage2],
    });
    expect(script.setsEqual).toBe(true);
    expect(script.edgeCount).toBe(1023);
    expect(script.walk.totalEdgeVisits).toBeGreaterThan(57791);
    expect(script.closure.peakResident).toBeLessThanOrEqual(512 * 512);
    // Dense shortcuts create alternative paths / cycle absorption.
    expect(script.walk.totalMergeDuplicates).toBeGreaterThan(0);
  });
});

describe('reach card integration through the executor and demos', () => {
  function reachPlan(demoId: string): { tables: BaseTable[]; plan: Plan } {
    const d = allDemos().find((x) => x.id === demoId)!;
    return { tables: d.tables, plan: d.plan };
  }

  it('reach-loop demo executes to the canonical 3 rows with reports and witnesses', () => {
    const { tables, plan } = reachPlan('reach-loop');
    const edgeTableId = tables[0].id; // the edge table's generated stable id (alias "g")
    const out = executePlan(tables, plan, { limit: null });
    expect(out.error).toBeNull();
    expect(out.complete).toBe(true);
    expect(out.totalRows).toBe(3);
    expect(out.rootSchema.map((c) => c.name)).toEqual(['reach.source', 'reach.node']);
    const report = out.reachReports['rc1']!;
    expect(report).toBeTruthy();
    expect(out.rows).toHaveLength(3);
    expect(out.rows.every((r) => r.reach != null && r.values.length === 2)).toBe(true);
    const cRow = out.rows.find((r) => {
      const cell = r.values[1];
      return cell.t === 'str' && cell.v === 'c';
    })!;
    const chain = report.witnessChain(cRow.reach!.factKey);
    expect(chain.map((e) => e.edgeRef)).toEqual([`${edgeTableId}#1`, `${edgeTableId}#3`]);
    // Fixed field identity: output keys are card-derived, never the edge table's keys.
    expect(out.rootSchema[0].key).toBe('rc1#source');
    expect(out.rootSchema[1].key).toBe('rc1#node');
    expect(out.rootSchema.every((c) => !c.key.startsWith('g.'))).toBe(true);
  });

  it('a peek run still computes the complete reach report (totals stay unknown for rows)', () => {
    const { tables, plan } = reachPlan('reach-chain');
    const peek = executePlan(tables, plan, { limit: 20 });
    expect(peek.complete).toBe(false);
    expect(peek.totalRows).toBeNull();
    expect(peek.totalRowsEmitted).toBe(20);
    const report = peek.reachReports['rcChain']!;
    expect(report).toBeTruthy();
    // The card asks only source 0, whose chain reach is all 512 nodes.
    expect(report.resultFacts).toHaveLength(512);
    expect(report.counters.edgeVisits).toBe(511);
  });

  it('reach-derived demo flows through filter and join into one joined row', () => {
    const { tables, plan } = reachPlan('reach-derived');
    const out = executePlan(tables, plan, { limit: null });
    expect(out.error).toBeNull();
    expect(out.totalRows).toBe(1);
    const row = out.rows[0];
    // Output schema is join output: rc.source/rc.node plus n.id/n.kind.
    const names = out.rootSchema.map((c) => c.name);
    expect(names).toContain('rc.node');
    expect(names).toContain('n.kind');
    const kindIdx = names.indexOf('n.kind');
    expect(row.values[kindIdx].t).toBe('str');
    expect((row.values[kindIdx] as { v: string }).v).toBe('target');
  });

  it('diamond and edge-case demos execute without error', () => {
    for (const id of ['reach-diamond', 'reach-cases']) {
      const d = allDemos().find((x) => x.id === id)!;
      const out = executePlan(d.tables, d.plan, { limit: null });
      expect(out.error, `${id}: ${out.error}`).toBeNull();
    }
    const cases = allDemos().find((x) => x.id === 'reach-cases')!;
    const out = executePlan(cases.tables, cases.plan, { limit: null });
    expect(out.totalRows).toBe(6);
    const empty = allDemos().find((x) => x.id === 'reach-empty')!;
    const emptyOut = executePlan(empty.tables, empty.plan, { limit: null });
    expect(emptyOut.error).toBeNull();
    expect(emptyOut.totalRows).toBe(0);
    expect(emptyOut.reachReports[empty.plan.rootId!].resultFacts).toEqual([]);
  });

  it('compile validation rejects misconfigured reach cards', () => {
    const G = setBaseRows(
      createBaseTable('g', [
        { name: 'src', type: 'str' },
        { name: 'dst', type: 'int' },
      ]),
      [[S('a'), I(1)]],
    );
    const SD = setBaseRows(createBaseTable('sd', [{ name: 's', type: 'str' }]), [[S('a')]]);
    const plan: Plan = {
      nodes: [
        { id: 'srcG', kind: 'source', tableId: G.id },
        { id: 'srcS', kind: 'source', tableId: SD.id },
        {
          id: 'rc',
          kind: 'reach',
          edge: 'srcG',
          seed: 'srcS',
          edgeFromCol: 'g.src',
          edgeToCol: 'g.dst',
          seedCol: 'sd.s',
          strategy: 'walk',
          requests: [],
        },
      ],
      rootId: 'rc',
    };
    // compilePlan is exercised through executePlan; the card error surfaces in compiled info.
    const out = executePlan([G, SD], plan, { limit: null });
    expect(out.compiled.get('rc')!.error).toContain('类型不同');
  });

  it('every built-in demo including the new reach ones compiles under a 50-row peek', () => {
    for (const d of allDemos()) {
      const out = executePlan(d.tables, d.plan, { limit: 50 });
      expect(out.error, `${d.id}: ${out.error}`).toBeNull();
    }
  });
});
