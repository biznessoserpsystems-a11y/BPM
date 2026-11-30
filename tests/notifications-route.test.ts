import { describe, it, expect, beforeAll } from 'vitest';
import { db, createTestContext, createTestProduct, createTestBatch, createTestUserWithRole, type TestContext, type TestUser } from './fixtures';
import { makeRequest, jsonOf } from './request-helpers';
import { GET as notifications } from '../src/app/api/v1/notifications/route';

const inDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(0, 0, 0, 0);
  return d;
};

describe('notifications API', () => {
  let ctx: TestContext;
  let cashier: TestUser;

  beforeAll(async () => {
    ctx = await createTestContext('notify');
    cashier = await createTestUserWithRole(ctx, 'EMPLOYEE', 'notify-emp');
    const mk = async (brandName: string, reorderLevel: number) => {
      const p = await createTestProduct(ctx, { brandName });
      await db.product.update({ where: { id: p.id }, data: { reorderLevel } });
      return p.id;
    };
    const expired = await mk('Expired Syrup', 0);
    const urgent = await mk('Urgent Tabs', 0);
    const low = await mk('Low Cream', 20);
    const gone = await mk('Gone Drops', 10);
    await mk('Never Stocked', 10); // catalogue only: must NOT be reported as out of stock
    const healthy = await mk('Healthy Caps', 10);

    await createTestBatch(ctx, expired, { quantity: 30, expiryDate: inDays(-4) });
    await createTestBatch(ctx, urgent, { quantity: 12, expiryDate: inDays(3) });
    await createTestBatch(ctx, low, { quantity: 8, expiryDate: inDays(300) });
    await createTestBatch(ctx, gone, { quantity: 0, expiryDate: inDays(300) });
    await createTestBatch(ctx, healthy, { quantity: 100, expiryDate: inDays(300) });
  });

  const get = (caller: TestUser, branchId = ctx.branchId) =>
    notifications(makeRequest(`/api/v1/notifications?branchId=${branchId}`, { token: caller.token }));

  it('reports expired, urgent expiry, out of stock and reorder, and leaves out what is fine or never stocked', async () => {
    const res = await get(ctx.admin);
    expect(res.status).toBe(200);
    const r = await jsonOf(res);
    const by = Object.fromEntries(r.alerts.map((a: { id: string }) => [a.id, a]));
    expect(by.expired.items[0]).toContain('Expired Syrup');
    expect(by['expiring-urgent'].items[0]).toContain('Urgent Tabs');
    expect(by['out-of-stock'].items.join(' ')).toContain('Gone Drops');
    expect(by['out-of-stock'].items.join(' ')).not.toContain('Never Stocked');
    expect(by.reorder.items[0]).toContain('Low Cream');
    expect(JSON.stringify(r.alerts)).not.toContain('Healthy Caps');
    expect(r.criticalCount).toBeGreaterThanOrEqual(3);
  });

  it('an alert goes away once the problem is fixed', async () => {
    const stock = await createTestProduct(ctx, { brandName: 'Fixable Gel' });
    const batch = await createTestBatch(ctx, stock.id, { quantity: 3, expiryDate: inDays(300) });
    await db.product.update({ where: { id: stock.id }, data: { reorderLevel: 10 } });
    let r = await jsonOf(await get(ctx.admin));
    expect(JSON.stringify(r.alerts)).toContain('Fixable Gel');
    await db.productBatch.update({ where: { id: batch.id }, data: { quantityInStock: 50 } });
    r = await jsonOf(await get(ctx.admin));
    expect(JSON.stringify(r.alerts)).not.toContain('Fixable Gel');
  });

  it("a cashier gets their branch's alerts but not purchase-order approvals; another branch or company is refused", async () => {
    const supplier = await db.supplier.create({ data: { companyId: ctx.companyId, name: 'Notify Supplier', phone: '0200000000' } });
    await db.purchaseOrder.create({
      data: { poNumber: `PO-NT-${ctx.suffix}`, branchId: ctx.branchId, supplierId: supplier.id, status: 'SUBMITTED', requestedByUserId: ctx.admin.id },
    });
    const admin = await jsonOf(await get(ctx.admin));
    expect(admin.alerts.map((a: { id: string }) => a.id)).toContain('po-approval');
    const emp = await jsonOf(await get(cashier));
    expect(emp.alerts.map((a: { id: string }) => a.id)).not.toContain('po-approval');
    expect(emp.alerts.map((a: { id: string }) => a.id)).toContain('expired');

    const other = await createTestContext('notify-other');
    expect((await get(ctx.admin, other.branchId)).status).not.toBe(200);
  });

  it('needs a branch', async () => {
    expect((await notifications(makeRequest('/api/v1/notifications', { token: ctx.admin.token }))).status).not.toBe(200);
  });
});
