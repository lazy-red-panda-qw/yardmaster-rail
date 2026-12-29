import type { WaitEdge } from '../types.js';

export interface Deadlock {
  agents: string[];
  waits: WaitEdge[];
}

/** Iterative Tarjan SCCs over a caller-supplied snapshot of live waits. */
export function detectDeadlocks(edges: readonly WaitEdge[]) {
  const waits = [...new Map(edges.map((e) => [JSON.stringify([e.waiter, e.holder, e.resource]), { ...e }])).values()];
  const adjacent = new Map<string, string[]>();
  for (const { waiter, holder } of waits) {
    const out = adjacent.get(waiter) ?? [];
    out.push(holder);
    adjacent.set(waiter, out);
  }
  const index = new Map<string, number>(), low = new Map<string, number>();
  const active = new Set<string>(), stack: string[] = [];
  const cycles: Deadlock[] = [];
  const component = new Map<string, Deadlock>();
  const enter = (id: string) => {
    low.set(id, index.size);
    index.set(id, index.size);
    stack.push(id);
    active.add(id);
    return { id, next: 0 };
  };
  for (const root of adjacent.keys()) {
    if (index.has(root)) continue;
    const frames = [enter(root)];
    while (frames.length) {
      const top = frames[frames.length - 1];
      const id = top.id;
      const next = adjacent.get(id)?.[top.next++];
      if (next !== undefined) {
        if (!index.has(next)) frames.push(enter(next));
        else if (active.has(next)) low.set(id, Math.min(low.get(id)!, index.get(next)!));
        continue;
      }
      frames.pop();
      if (frames.length) {
        const parent = frames[frames.length - 1].id;
        low.set(parent, Math.min(low.get(parent)!, low.get(id)!));
      }
      if (index.get(id) !== low.get(id)) continue;
      const agents = [];
      while (stack.length) {
        const member = stack.pop()!;
        active.delete(member);
        agents.push(member);
        if (member === id) break;
      }
      if (agents.length > 1 || adjacent.get(id)?.includes(id)) {
        const cycle: Deadlock = { agents: agents.sort(), waits: [] };
        cycles.push(cycle);
        for (const agent of agents) component.set(agent, cycle);
      }
    }
  }
  for (const w of waits) {
    const cycle = component.get(w.waiter);
    if (cycle && cycle === component.get(w.holder)) cycle.waits.push(w);
  }
  return { waits, cycles };
}
