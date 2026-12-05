/**
 * Small read-only list of a card's input ports with disconnect buttons.
 * Shared by the operator card editors (filter/project/join/reach).
 */

import { InputPort, PlanNode, getInput } from '../engine/plan';

const PORT_LABEL: Record<InputPort, string> = {
  in: '输入',
  left: '左侧',
  right: '右侧',
  edge: '边表',
  seed: '种子表',
};

interface Props {
  node: PlanNode;
  ports: InputPort[];
  onDisconnect: (port: InputPort) => void;
}

export default function InputLinks({ node, ports, onDisconnect }: Props) {
  return (
    <div className="input-links">
      {ports.map((p) => {
        const from = getInput(node, p);
        return (
          <span key={p} className="input-link">
            <span className="hint">{PORT_LABEL[p]}：</span>
            {from ? (
              <>
                <span className="mono">{from}</span>
                <button className="mini danger" onClick={() => onDisconnect(p)} title="断开这条输入连线">
                  断开
                </button>
              </>
            ) : (
              <span className="hint">未连接</span>
            )}
          </span>
        );
      })}
    </div>
  );
}
