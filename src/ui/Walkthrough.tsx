/**
 * A short guided walk-through for the required checks in this exercise, with
 * buttons that load the matching demo. Kept as data so it can't drift out of
 * sync with the demos.
 */

import { allDemos } from '../data/demos';
import { DemoBundle } from '../data/demos';

export interface WalkthroughStep {
  title: string;
  demoId: string;
  body: string;
}

export const WALKTHROUGH: WalkthroughStep[] = [
  {
    title: '① NULL 键与两种连接',
    demoId: 'null-keys',
    body:
      '左表键 1、1、NULL；右表键 1、1。内连接保留 2×2 = 4 个来源行对；左外连接额外给 NULL 键左行补 1 条 NULL（共 5 行）。把连接卡的类型切到左外连接再点第 5 行看“右侧：无匹配”。',
  },
  {
    title: '② WHERE 与 NULL',
    demoId: 'null-filter',
    body:
      '在左连接结果上右键 IS NULL：只剩那条补空行；换成右键 = NULL 则 0 行（比较遇 NULL 是 UNKNOWN，WHERE 只留 TRUE）。',
  },
  {
    title: '③ 袋重数与投影',
    demoId: 'bag',
    body:
      '键 1 有两行，右表也有两行 → 4 条结果；投影只保留键列后依然是 4 条，不会合并成 1 条。',
  },
  {
    title: '③b 题目小例：投影键仍是 4 个 1',
    demoId: 'key-project',
    body:
      '左 {1,1,NULL} × 右 {1,1} 内连 4 行；投影只有键列，结果仍是 4 行 1（袋语义不去重）。',
  },
  {
    title: '④ 三值逻辑',
    demoId: 'truth',
    body:
      '7 行仅保留 a OR b 为 TRUE 的 3 行；UNKNOWN 的行被丢弃而不是当成 FALSE。用下方的真值表逐格核对 AND / OR / NOT，再试着改成 a AND b 看保留行如何变化。',
  },
  {
    title: '⑤ 自连接别名',
    demoId: 'self-join',
    body:
      '同一张表接两次，输出列始终带 worker./boss. 别名，不会出现无法区分的两个 id。',
  },
  {
    title: '⑥ 空右表',
    demoId: 'empty-right',
    body:
      '右表 0 行：左连接给每个左行补一条右侧 NULL；没有任何比较能成立。',
  },
  {
    title: '⑦ 2500 × 2500 重复键',
    demoId: 'big',
    body:
      '先用“完整执行”跑完，记录建桶、比较、首批产出、驻留；再点“peek 前 20 行”从同一计划早停。未跑完前总行数显示“未定”。',
  },
  {
    title: '⑧ 正递归可达：环不会复制无穷行',
    demoId: 'reach-loop',
    body:
      '边 a→b、b→a、b→c，种子 a：结果恰好 (a,a)、(a,b)、(a,c)。递归面板按轮并列种子、已发现关系与产生边；点 (a,c) 可逐跳看到 a→b、b→c 两条真实边（含边表稳定行 id）。这是去重并定点，不是袋投影。',
  },
  {
    title: '⑨ 菱形双路：删一条边仍可达',
    demoId: 'reach-diamond',
    body:
      's→a→t 与 s→b→t 两条路。点 t 关系的见证链里“删除此边”（或到表数据页删 s→a / a→t），回到递归面板看重核横幅：旧见证消失但 (s,t) 仍在，引擎用另一条路恢复见证。',
  },
  {
    title: '⑩ 边界：孤点 / 自环 / 重边 / 互环 / 空种子',
    demoId: 'reach-cases',
    body:
      '种子 x、iso、p：重边 x→y 不增加重数，自环与 p↔q 被集合吸收，孤点 iso 只有零步 (iso,iso)。把种子来源卡改绑到空表 se 可验证空种子结果为 0 行。',
  },
  {
    title: '⑪ 512 链 + 128 源：两种组织的真实账',
    demoId: 'reach-chain',
    body:
      '卡片先只问源 0；递归面板剧本对同一请求序列跑“逐源遍历”和“全闭包后取源行”，记录边访问、闭包合并、关系驻留、见证恢复。点“追加稠密跨边”真实改表后复测；两组织集合始终一致。',
  },
  {
    title: '⑫ 递归结果回流筛选/连接',
    demoId: 'reach-derived',
    body:
      'reach.source / reach.node 是固定身份的只读派生列；WHERE reach.node = c 后再与节点表按 reach.node = nodes.id 内连，得到 c/target。改请求只改递归卡，不编辑原边。',
  },
];

interface Props {
  onDemo: (b: DemoBundle) => void;
}

export default function Walkthrough({ onDemo }: Props) {
  return (
    <div className="walkthrough">
      <h3>课堂检查清单</h3>
      <ol>
        {WALKTHROUGH.map((step) => {
          const demo = allDemos().find((d) => d.id === step.demoId);
          return (
            <li key={step.title}>
              <div className="walk-title">{step.title}</div>
              <div className="walk-body">{step.body}</div>
              {demo && (
                <button className="mini" onClick={() => onDemo(demo)}>
                  载入该示例
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
