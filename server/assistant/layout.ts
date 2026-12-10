/**
 * Canvas clean-up after a turn. Claude usually gives components coordinates;
 * any it left without them go inside their boundary when it has a fixed box,
 * otherwise in a row below the existing diagram. Fixed boundary boxes then
 * grow to contain all their components, and data flows without connection
 * points get the sides that face each other (otherwise the canvas attaches
 * every flow to the first handle).
 */
import type { Boundary, Component, DataFlow, ThreatModel } from '../../src/types/threatModel';

// Matches the canvas's own approximation (flowTransformer).
const NODE_W = 140;
const NODE_H = 80;
const GAP_X = 60;
const GAP_Y = 60;
const PAD = 40;

const placed = (c: Component): c is Component & { x: number; y: number } => typeof c.x === 'number' && typeof c.y === 'number';
const boxed = (b: Boundary): b is Boundary & { x: number; y: number; width: number; height: number } =>
  [b.x, b.y, b.width, b.height].every((v) => typeof v === 'number');

/**
 * Give every component without a position one, fit boundary boxes, then pick
 * connection points. `before` is the model when the turn started: flows on a
 * component Claude moved get new points unless Claude set them. Mutates `model`.
 */
export function placeNewComponents(model: ThreatModel, before?: ThreatModel): void {
  placeUnplaced(model);
  fitBoundaries(model);
  if (before) resetMovedFlowPoints(model, before);
  assignFlowPoints(model);
}

function resetMovedFlowPoints(model: ThreatModel, before: ThreatModel): void {
  const was = new Map(before.components.map((c) => [c.ref, c]));
  const moved = new Set(
    model.components.filter((c) => { const o = was.get(c.ref); return o && (o.x !== c.x || o.y !== c.y); }).map((c) => c.ref),
  );
  if (moved.size === 0) return;
  const oldFlows = new Map((before.data_flows ?? []).map((f) => [f.ref, f]));
  for (const f of model.data_flows ?? []) {
    const o = oldFlows.get(f.ref);
    if (!o || !(moved.has(f.source) || moved.has(f.destination))) continue;
    if (f.source_point === o.source_point && f.destination_point === o.destination_point) {
      delete f.source_point;
      delete f.destination_point;
    }
  }
}

type Side = 'top' | 'right' | 'bottom' | 'left';
const SLOT_ORDER: Record<number, number[]> = { 1: [2], 2: [1, 3], 3: [1, 2, 3] };

/**
 * Give flows without source_point/destination_point the sides of their two
 * components that face each other. Flows sharing a side of a component are
 * spread over its three handles, ordered along that side, skipping handles
 * other flows already use. Mutates `model`.
 */
function assignFlowPoints(model: ThreatModel): void {
  const comps = new Map(model.components.filter(placed).map((c) => [c.ref, c]));
  const center = (c: Component & { x: number; y: number }) => ({ x: c.x + NODE_W / 2, y: c.y + NODE_H / 2 });
  const used = new Map<string, Set<number>>(); // `${ref}:${side}` -> slots taken
  const take = (ref: string, point: string | undefined) => {
    const m = point?.match(/^(top|right|bottom|left)-([123])$/);
    if (!m) return;
    const key = `${ref}:${m[1]}`;
    if (!used.has(key)) used.set(key, new Set());
    used.get(key)!.add(Number(m[2]));
  };
  for (const f of model.data_flows ?? []) {
    take(f.source, f.source_point);
    take(f.destination, f.destination_point);
  }

  // Collect the ends to place, grouped by component side.
  type End = { flow: DataFlow; field: 'source_point' | 'destination_point'; along: number };
  const groups = new Map<string, End[]>();
  for (const f of model.data_flows ?? []) {
    if (f.source_point && f.destination_point) continue;
    const a = comps.get(f.source);
    const b = comps.get(f.destination);
    if (!a || !b || a === b) continue;
    const ca = center(a);
    const cb = center(b);
    const dx = cb.x - ca.x;
    const dy = cb.y - ca.y;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const sideA: Side = horizontal ? (dx >= 0 ? 'right' : 'left') : dy >= 0 ? 'bottom' : 'top';
    const sideB: Side = horizontal ? (dx >= 0 ? 'left' : 'right') : dy >= 0 ? 'top' : 'bottom';
    const add = (ref: string, side: Side, end: End) => {
      const key = `${ref}:${side}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(end);
    };
    // Order along the side by where the other end is: left-to-right on top/bottom, top-to-bottom on left/right.
    if (!f.source_point) add(f.source, sideA, { flow: f, field: 'source_point', along: horizontal ? cb.y : cb.x });
    if (!f.destination_point) add(f.destination, sideB, { flow: f, field: 'destination_point', along: horizontal ? ca.y : ca.x });
  }

  for (const [key, ends] of groups) {
    const side = key.slice(key.lastIndexOf(':') + 1);
    const taken = used.get(key) ?? new Set<number>();
    const free = [1, 2, 3].filter((n) => !taken.has(n));
    const slots = free.length >= ends.length ? pick(free, ends.length) : [1, 2, 3];
    ends.sort((p, q) => p.along - q.along);
    ends.forEach((end, i) => {
      end.flow[end.field] = `${side}-${slots[Math.min(i, slots.length - 1)]}`;
    });
  }
}

/** Choose `n` of the free slots, preferring the middle for one and the ends for two. */
function pick(free: number[], n: number): number[] {
  if (free.length === 3) return SLOT_ORDER[n];
  if (n === 1 && free.includes(2)) return [2];
  return free.slice(0, n);
}

/** Grow fixed boundary boxes (never shrink them) so their placed components fit inside. */
function fitBoundaries(model: ThreatModel): void {
  for (const b of model.boundaries ?? []) {
    if (!boxed(b)) continue;
    const members = model.components.filter((c) => placed(c) && b.components?.includes(c.ref)) as Array<Component & { x: number; y: number }>;
    if (members.length === 0) continue;
    const left = Math.min(b.x, ...members.map((c) => c.x - PAD));
    const top = Math.min(b.y, ...members.map((c) => c.y - PAD));
    const right = Math.max(b.x + b.width, ...members.map((c) => c.x + NODE_W + PAD));
    const bottom = Math.max(b.y + b.height, ...members.map((c) => c.y + NODE_H + PAD));
    Object.assign(b, { x: left, y: top, width: right - left, height: bottom - top });
  }
}

function placeUnplaced(model: ThreatModel): void {
  const unplaced = model.components.filter((c) => !placed(c));
  if (unplaced.length === 0) return;

  const positioned = model.components.filter(placed);
  // Nothing is placed yet: let the canvas use its default layout.
  if (positioned.length === 0 && !(model.boundaries ?? []).some(boxed)) return;

  const rest: Component[] = [];
  for (const comp of unplaced) {
    const boundary = (model.boundaries ?? []).find((b) => boxed(b) && b.components?.includes(comp.ref));
    if (boundary && boxed(boundary)) placeInBoundary(model, boundary, comp);
    else rest.push(comp);
  }
  if (rest.length === 0) return;

  const all = model.components.filter(placed);
  const boxes = [
    ...all.map((c) => ({ x: c.x, y: c.y, r: c.x + NODE_W, b: c.y + NODE_H })),
    ...(model.boundaries ?? []).filter(boxed).map((b) => ({ x: b.x, y: b.y, r: b.x + b.width, b: b.y + b.height })),
  ];
  const left = boxes.length ? Math.min(...boxes.map((b) => b.x)) : 0;
  const bottom = boxes.length ? Math.max(...boxes.map((b) => b.b)) : 0;
  const perRow = 5;
  rest.forEach((comp, i) => {
    comp.x = left + (i % perRow) * (NODE_W + GAP_X);
    comp.y = bottom + GAP_Y * 2 + Math.floor(i / perRow) * (NODE_H + GAP_Y);
  });
}

function placeInBoundary(
  model: ThreatModel,
  boundary: Boundary & { x: number; y: number; width: number; height: number },
  comp: Component,
): void {
  const members = model.components.filter((c) => c !== comp && placed(c) && boundary.components?.includes(c.ref)) as Array<
    Component & { x: number; y: number }
  >;
  const bottom = members.length ? Math.max(...members.map((c) => c.y + NODE_H)) : boundary.y + PAD - GAP_Y;
  comp.x = boundary.x + PAD;
  comp.y = bottom + GAP_Y;
  boundary.width = Math.max(boundary.width, comp.x + NODE_W + PAD - boundary.x);
  boundary.height = Math.max(boundary.height, comp.y + NODE_H + PAD - boundary.y);
}
