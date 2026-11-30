import { describe, it, expect } from 'vitest';
import { buildAlerts, daysUntil, type AlertInput } from '../src/lib/notifications';

const now = new Date(2026, 10, 30, 22, 8); // 30 Nov 2026, late evening
const day = (offset: number) => new Date(2026, 10, 30 + offset);

const base: AlertInput = { now, batches: [], products: [], transfers: [], purchaseOrders: [], canApprovePurchaseOrders: true };
const batch = (productId: number, name: string, expiry: Date, quantity = 10, batchNumber = `B${productId}`) => ({ productId, productName: name, batchNumber, quantity, expiryDate: expiry });
const ids = (input: Partial<AlertInput>) => buildAlerts({ ...base, ...input }).map((a) => a.id);

describe('days until expiry', () => {
  it('counts calendar days, and the last good day is 0 whatever the time', () => {
    expect(daysUntil(day(0), now)).toBe(0);
    expect(daysUntil(day(1), now)).toBe(1);
    expect(daysUntil(day(-1), now)).toBe(-1);
    expect(daysUntil(new Date(2026, 11, 30), now)).toBe(30);
  });
});

describe('expiry alerts', () => {
  it('separates expired, expiring within a week, and expiring within a month', () => {
    const batches = [batch(1, 'Old', day(-3)), batch(2, 'Urgent', day(5)), batch(3, 'Soon', day(20)), batch(4, 'Fine', day(120))];
    const alerts = buildAlerts({ ...base, batches, products: [] });
    expect(alerts.map((a) => [a.id, a.severity, a.count])).toEqual([
      ['expired', 'critical', 1], ['expiring-urgent', 'critical', 1], ['expiring-soon', 'warning', 1],
    ]);
    expect(alerts[0].items[0]).toContain('expired 3 days ago');
    expect(alerts[1].items[0]).toContain('5 days left');
  });
  it('a batch expiring today is still sellable but urgent, not expired', () => {
    const [a] = buildAlerts({ ...base, batches: [batch(1, 'Today', day(0))] });
    expect(a.id).toBe('expiring-urgent');
    expect(a.items[0]).toContain('expires today');
  });
  it('ignores batches with nothing left on the shelf', () => {
    expect(ids({ batches: [batch(1, 'Gone', day(-10), 0), batch(2, 'Gone too', day(3), 0)] })).toEqual([]);
  });
  it('lists the worst first and caps the examples', () => {
    const batches = Array.from({ length: 8 }, (_, i) => batch(i + 1, `P${i + 1}`, day(-(i + 1))));
    const [a] = buildAlerts({ ...base, batches });
    expect(a.count).toBe(8);
    expect(a.items).toHaveLength(6);
    expect(a.items[0]).toContain('P8'); // 8 days expired is worse than 1
    expect(a.items[5]).toBe('and 3 more');
  });
});

describe('reorder alerts', () => {
  const products = [
    { productId: 1, productName: 'Paracetamol', reorderLevel: 20 },
    { productId: 2, productName: 'Amoxicillin', reorderLevel: 10 },
    { productId: 3, productName: 'Vitamin C', reorderLevel: 5 },
  ];
  it('flags out of stock (critical) and at-or-below reorder level (warning), not healthy stock', () => {
    const batches = [batch(1, 'Paracetamol', day(200), 15), batch(3, 'Vitamin C', day(200), 50)];
    const alerts = buildAlerts({ ...base, batches, products });
    expect(alerts.map((a) => [a.id, a.severity, a.count])).toEqual([['out-of-stock', 'critical', 1], ['reorder', 'warning', 1]]);
    expect(alerts[0].items[0]).toContain('Amoxicillin');
    expect(alerts[1].items[0]).toContain('Paracetamol · 15 left');
  });
  it('stock that is expired does not count as available', () => {
    const batches = [batch(1, 'Paracetamol', day(-2), 500), batch(2, 'Amoxicillin', day(100), 50), batch(3, 'Vitamin C', day(100), 50)];
    const out = buildAlerts({ ...base, batches, products }).find((a) => a.id === 'out-of-stock')!;
    expect(out.items[0]).toContain('Paracetamol');
  });
  it('exactly at the reorder level counts as needing reorder', () => {
    expect(ids({ batches: [batch(3, 'Vitamin C', day(100), 5)], products: [products[2]] })).toEqual(['reorder']);
  });
});

describe('transfers and purchase orders', () => {
  it('tells apart transfers on their way here (warning) from requests awaiting approval (info)', () => {
    const alerts = buildAlerts({
      ...base,
      transfers: [
        { productName: 'Gauze', quantity: 40, status: 'DISPATCHED', direction: 'incoming' },
        { productName: 'Gauze', quantity: 5, status: 'DISPATCHED', direction: 'outgoing' }, // already sent by us: nothing to do
        { productName: 'Saline', quantity: 12, status: 'REQUESTED', direction: 'outgoing' },
      ],
    });
    expect(alerts.map((a) => [a.id, a.severity, a.count])).toEqual([['transfers-incoming', 'warning', 1], ['transfers-requested', 'info', 1]]);
    expect(alerts[0].view).toBe('transfers');
  });
  it('flags overdue deliveries, and approvals only for people who can approve', () => {
    const purchaseOrders = [
      { poNumber: 'PO-1', supplierName: 'Ernest Chemists', status: 'ORDERED', expectedDeliveryDate: day(-4) },
      { poNumber: 'PO-2', supplierName: 'Kinapharma', status: 'ORDERED', expectedDeliveryDate: day(3) },
      { poNumber: 'PO-3', supplierName: 'Kinapharma', status: 'ORDERED', expectedDeliveryDate: null },
      { poNumber: 'PO-4', supplierName: 'Ayrton', status: 'SUBMITTED', expectedDeliveryDate: null },
    ];
    const manager = buildAlerts({ ...base, purchaseOrders });
    expect(manager.map((a) => [a.id, a.count])).toEqual([['po-overdue', 1], ['po-approval', 1]]);
    expect(manager[0].items[0]).toContain('PO-1 · Ernest Chemists · 4 days late');
    expect(buildAlerts({ ...base, purchaseOrders, canApprovePurchaseOrders: false }).map((a) => a.id)).toEqual(['po-overdue']);
  });
});

describe('ordering and the all-clear', () => {
  it('puts urgent things first', () => {
    const alerts = buildAlerts({
      ...base,
      transfers: [{ productName: 'X', quantity: 1, status: 'REQUESTED', direction: 'outgoing' }],
      batches: [batch(1, 'Old', day(-1)), batch(2, 'Soon', day(20))],
    });
    expect(alerts.map((a) => a.severity)).toEqual(['critical', 'warning', 'info']);
  });
  it('is empty when nothing needs attention', () => {
    expect(buildAlerts({ ...base, batches: [batch(1, 'Fine', day(300), 100)], products: [{ productId: 1, productName: 'Fine', reorderLevel: 10 }] })).toEqual([]);
  });
});
