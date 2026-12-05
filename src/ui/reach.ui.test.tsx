import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { initStore, getActions } from '../state/store';
import App from '../App';
import { allDemos } from '../data/demos';

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  initStore();
});

afterEach(() => cleanup());

function loadDemo(id: string) {
  const d = allDemos().find((x) => x.id === id)!;
  act(() => {
    getActions().replaceBundle(d);
  });
  return d;
}

describe('reach panel (jsdom)', () => {
  beforeEach(() => {
    loadDemo('reach-loop');
  });

  it('shows the seed / relations / producing-edge columns and the canonical set', async () => {
    render(<App />);
    expect(await screen.findByText('递归可达过程')).toBeTruthy();
    expect(screen.getByText('种子 / 当前请求')).toBeTruthy();
    expect(screen.getByText('当前已发现关系 (source,node)')).toBeTruthy();
    expect(screen.getByText('产生关系的边')).toBeTruthy();
    // Canonical pairs are rendered in the round column.
    const body = document.body.textContent ?? '';
    expect(body).toContain('a → c');
    expect(body).toContain('a → b');
  });

  it('clicking the (a,c) grid row recovers the two-hop real-edge witness', async () => {
    render(<App />);
    await screen.findByText('递归可达过程');
    const rows = document.querySelectorAll('.grid-row');
    expect(rows.length).toBe(3);
    // Result order is (a,a),(a,b),(a,c); select the last.
    fireEvent.click(rows[2]);
    const pill = await screen.findByText(/2 跳 · 真实边见证/);
    expect(pill).toBeTruthy();
    const box = document.querySelector('.reach-witness')!;
    expect(box.textContent).toContain('a → b');
    expect(box.textContent).toContain('b → c');
    expect(box.textContent).toContain('稳定行 #3');
    // Each hop offers locate/delete actions against the real edge table.
    expect(box.querySelectorAll('button').length).toBeGreaterThanOrEqual(4);
  });

  it('the 512-chain script reports the two organizations’ real ledgers and agreement', async () => {
    loadDemo('reach-chain');
    render(<App />);
    await screen.findByText(/多源策略剧本/);
    // The heavy ledger (including witness recovery over tens of thousands of
    // facts) is an explicit action so ordinary edits stay responsive.
    fireEvent.click(screen.getByRole('button', { name: /运行双组织剧本对比/ }));
    const visits = await screen.findAllByText('57,791', {}, { timeout: 30000 });
    // Walk ledger: edge visits and merge attempts coincide (each scanned edge
    // yields one dedup-union candidate); stage1 511 + stage2 57,280 = 57,791.
    expect(visits).toHaveLength(2);
    // Closure builds all 512 sources: 131,328 facts (new relations + peak resident).
    expect(screen.getAllByText('131,328').length).toBeGreaterThanOrEqual(1);
    expect(document.body.textContent).toContain('两组织集合完全相同（57,408 个键）');
    // The dense-edge append control is wired.
    expect(screen.getByRole('button', { name: /追加稠密跨边/ })).toBeTruthy();
  }, 60000);

  it('deleting one diamond edge shows the re-check banner with rerouted witness', async () => {
    const d = loadDemo('reach-diamond');
    render(<App />);
    await screen.findByText('递归可达过程');
    const edgeTableId = d.tables[0].id; // diamond edge table (alias "d")
    act(() => {
      getActions().deleteTableRow(edgeTableId, 1); // delete s→a
    });
    expect(await screen.findByText(/改走其他路 1/)).toBeTruthy();
    expect(document.body.textContent).toContain('关系消失 1');
    // After deletion the (s,t) witness must be the surviving s→b→t path.
    const tRow = Array.from(document.querySelectorAll('.grid-row')).find((el) =>
      el.textContent?.includes('t'),
    );
    expect(tRow).toBeTruthy();
    if (tRow) fireEvent.click(tRow);
    const box = await screen.findByText(/真实边见证/);
    expect(box).toBeTruthy();
    const witnessBox = document.querySelector('.reach-witness')!;
    expect(witnessBox.textContent).toContain('s → b');
    expect(witnessBox.textContent).toContain('b → t');
    expect(witnessBox.textContent).not.toContain('s → a');
  });

  it('adds a reach card from the toolbox and opens its configuration editor', async () => {
    loadDemo('null-keys');
    render(<App />);
    await screen.findByText('关系运算编排台');
    const addBtn = screen.getByRole('button', { name: /递归可达/ });
    fireEvent.click(addBtn);
    expect(document.querySelector('.card.card-reach')).toBeTruthy();
    expect((await screen.findAllByText('正递归可达 R*')).length).toBeGreaterThanOrEqual(1);
    expect(document.body.textContent).toContain('边表顶点列');
    expect(document.body.textContent).toContain('当前提问的起点');
  });

  it('reach output flowing through filter and join still recovers the edge witness', async () => {
    loadDemo('reach-derived');
    render(<App />);
    await screen.findByText('输出结果');
    // Root is the join; exactly one joined row (a,c) + node c/target.
    const gridRow = document.querySelector('.grid-row') as HTMLElement | null;
    expect(gridRow).toBeTruthy();
    fireEvent.click(gridRow!);
    // The inspector resolves through join parents -> filter up -> reach row.
    expect(await screen.findByText(/2 跳 · 真实边见证/)).toBeTruthy();
    const box = document.querySelector('.reach-witness')!;
    expect(box.textContent).toContain('a → b');
    expect(box.textContent).toContain('b → c');
  });
});
