/**
 * Canvas placement for components the assistant adds. Claude doesn't pick
 * coordinates: new components go inside their boundary when it has a fixed
 * box (which grows to fit), otherwise in a row below the existing diagram.
 */
import type { Boundary, Component, ThreatModel } from '../../src/types/threatModel';

// Matches the canvas's own approximation (flowTransformer).
const NODE_W = 140;
const NODE_H = 80;
const GAP_X = 60;
const GAP_Y = 60;
const PAD = 40;

const placed = (c: Component): c is Component & { x: number; y: number } => typeof c.x === 'number' && typeof c.y === 'number';
const boxed = (b: Boundary): b is Boundary & { x: number; y: number; width: number; height: number } =>
  [b.x, b.y, b.width, b.height].every((v) => typeof v === 'number');

/** Give every component without a position one. Mutates `model`. */
export function placeNewComponents(model: ThreatModel): void {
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
