// Turns the state of a branch into the list of things that need attention.
// Pure: the API feeds in what it read from the database, this decides what is
// worth a bell notification, how urgent, and where to go to deal with it.

export type Severity = 'critical' | 'warning' | 'info';

export interface Alert {
  /** stable per kind, so the app can tell a refresh from a new alert */
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  /** how many things this alert covers */
  count: number;
  /** a few examples, most urgent first */
  items: string[];
  /** the screen where it gets handled */
  view: 'inventory' | 'procurement' | 'transfers' | 'settings';
}

export interface BatchInput {
  productId: number;
  productName: string;
  batchNumber: string;
  quantity: number;
  expiryDate: Date;
}
export interface ProductReorderInput {
  productId: number;
  productName: string;
  reorderLevel: number;
}
export interface TransferInput {
  productName: string;
  quantity: number;
  status: string; // REQUESTED | DISPATCHED
  direction: 'outgoing' | 'incoming';
}
export interface PurchaseOrderInput {
  poNumber: string;
  supplierName: string;
  status: string; // SUBMITTED | ORDERED
  expectedDeliveryDate: Date | null;
}

export interface AlertInput {
  now: Date;
  batches: BatchInput[];
  /** products to watch for reordering (only ones that have been stocked at this branch) */
  products: ProductReorderInput[];
  transfers: TransferInput[];
  purchaseOrders: PurchaseOrderInput[];
  /** only Admin/Manager can approve a purchase order */
  canApprovePurchaseOrders: boolean;
}

export const EXPIRING_SOON_DAYS = 30;
export const EXPIRING_URGENT_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const MAX_ITEMS = 5;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Whole days from today until the expiry date: negative once it has passed, 0 on the last good day. */
export function daysUntil(expiry: Date, now: Date): number {
  return Math.round((startOfDay(expiry).getTime() - startOfDay(now).getTime()) / DAY);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pick = (lines: string[]) => (lines.length > MAX_ITEMS ? [...lines.slice(0, MAX_ITEMS), `and ${lines.length - MAX_ITEMS} more`] : lines);
const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

export function buildAlerts(input: AlertInput): Alert[] {
  const { now, batches, products, transfers, purchaseOrders } = input;
  const alerts: Alert[] = [];

  // ---- expiry: only stock that is actually on the shelf
  const onShelf = batches.filter((b) => b.quantity > 0);
  const withDays = onShelf.map((b) => ({ ...b, days: daysUntil(b.expiryDate, now) }));

  const expired = withDays.filter((b) => b.days < 0).sort((a, b) => a.days - b.days);
  if (expired.length > 0) {
    const units = expired.reduce((n, b) => n + b.quantity, 0);
    alerts.push({
      id: 'expired',
      severity: 'critical',
      title: `${plural(expired.length, 'batch', 'batches')} expired`,
      detail: `${plural(units, 'unit')} still in stock past the expiry date — remove from sale`,
      count: expired.length,
      items: pick(expired.map((b) => `${b.productName} · batch ${b.batchNumber} · ${plural(b.quantity, 'unit')} · expired ${plural(-b.days, 'day')} ago`)),
      view: 'inventory',
    });
  }

  const urgent = withDays.filter((b) => b.days >= 0 && b.days <= EXPIRING_URGENT_DAYS).sort((a, b) => a.days - b.days);
  if (urgent.length > 0) {
    alerts.push({
      id: 'expiring-urgent',
      severity: 'critical',
      title: `${plural(urgent.length, 'batch', 'batches')} expiring within ${EXPIRING_URGENT_DAYS} days`,
      detail: 'Sell, return to the supplier or mark down now',
      count: urgent.length,
      items: pick(urgent.map((b) => `${b.productName} · batch ${b.batchNumber} · ${plural(b.quantity, 'unit')} · ${b.days === 0 ? 'expires today' : `${plural(b.days, 'day')} left`}`)),
      view: 'inventory',
    });
  }

  const soon = withDays.filter((b) => b.days > EXPIRING_URGENT_DAYS && b.days <= EXPIRING_SOON_DAYS).sort((a, b) => a.days - b.days);
  if (soon.length > 0) {
    alerts.push({
      id: 'expiring-soon',
      severity: 'warning',
      title: `${plural(soon.length, 'batch', 'batches')} expiring within ${EXPIRING_SOON_DAYS} days`,
      detail: 'Plan to sell these first',
      count: soon.length,
      items: pick(soon.map((b) => `${b.productName} · batch ${b.batchNumber} · ${plural(b.quantity, 'unit')} · ${plural(b.days, 'day')} left`)),
      view: 'inventory',
    });
  }

  // ---- reorder: what can still be SOLD (expired stock doesn't count)
  const sellable = new Map<number, number>();
  for (const b of withDays) if (b.days >= 0) sellable.set(b.productId, (sellable.get(b.productId) ?? 0) + b.quantity);

  const out = products.filter((p) => (sellable.get(p.productId) ?? 0) === 0).sort((a, b) => a.productName.localeCompare(b.productName));
  const low = products
    .filter((p) => {
      const q = sellable.get(p.productId) ?? 0;
      return q > 0 && q <= p.reorderLevel;
    })
    .sort((a, b) => (sellable.get(a.productId)! - a.reorderLevel) - (sellable.get(b.productId)! - b.reorderLevel));

  if (out.length > 0) {
    alerts.push({
      id: 'out-of-stock',
      severity: 'critical',
      title: `${plural(out.length, 'product')} out of stock`,
      detail: 'Nothing left to sell — reorder',
      count: out.length,
      items: pick(out.map((p) => `${p.productName} · reorder level ${p.reorderLevel}`)),
      view: 'inventory',
    });
  }
  if (low.length > 0) {
    alerts.push({
      id: 'reorder',
      severity: 'warning',
      title: `${plural(low.length, 'product')} at or below reorder level`,
      detail: 'Time to reorder',
      count: low.length,
      items: pick(low.map((p) => `${p.productName} · ${sellable.get(p.productId)} left · reorder level ${p.reorderLevel}`)),
      view: 'inventory',
    });
  }

  // ---- transfers
  const awaitingReceipt = transfers.filter((t) => t.status === 'DISPATCHED' && t.direction === 'incoming');
  if (awaitingReceipt.length > 0) {
    alerts.push({
      id: 'transfers-incoming',
      severity: 'warning',
      title: `${plural(awaitingReceipt.length, 'transfer')} on the way to this branch`,
      detail: 'Receive them when they arrive',
      count: awaitingReceipt.length,
      items: pick(awaitingReceipt.map((t) => `${t.productName} · ${plural(t.quantity, 'unit')}`)),
      view: 'transfers',
    });
  }
  const awaitingApproval = transfers.filter((t) => t.status === 'REQUESTED');
  if (awaitingApproval.length > 0) {
    alerts.push({
      id: 'transfers-requested',
      severity: 'info',
      title: `${plural(awaitingApproval.length, 'transfer request')} awaiting approval`,
      detail: 'Approve or reject',
      count: awaitingApproval.length,
      items: pick(awaitingApproval.map((t) => `${t.productName} · ${plural(t.quantity, 'unit')} · ${t.direction === 'outgoing' ? 'asked of this branch' : 'requested by this branch'}`)),
      view: 'transfers',
    });
  }

  // ---- purchase orders
  const overdue = purchaseOrders
    .filter((po) => po.status === 'ORDERED' && po.expectedDeliveryDate && daysUntil(po.expectedDeliveryDate, now) < 0)
    .sort((a, b) => a.expectedDeliveryDate!.getTime() - b.expectedDeliveryDate!.getTime());
  if (overdue.length > 0) {
    alerts.push({
      id: 'po-overdue',
      severity: 'warning',
      title: `${plural(overdue.length, 'purchase order')} overdue`,
      detail: 'Past the expected delivery date and not yet received',
      count: overdue.length,
      items: pick(overdue.map((po) => `${po.poNumber} · ${po.supplierName} · ${plural(-daysUntil(po.expectedDeliveryDate!, now), 'day')} late`)),
      view: 'procurement',
    });
  }
  const toApprove = purchaseOrders.filter((po) => po.status === 'SUBMITTED');
  if (input.canApprovePurchaseOrders && toApprove.length > 0) {
    alerts.push({
      id: 'po-approval',
      severity: 'info',
      title: `${plural(toApprove.length, 'purchase order')} awaiting approval`,
      detail: 'Review and approve',
      count: toApprove.length,
      items: pick(toApprove.map((po) => `${po.poNumber} · ${po.supplierName}`)),
      view: 'procurement',
    });
  }

  return alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
