import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { handleApiError } from '@/lib/api-error';
import { PharmacyServiceError } from '@/lib/errors';
import { getAuthPayload, isAuthError } from '@/lib/auth';
import { canAccessBranch } from '@/lib/branch-access';
import { buildAlerts } from '@/lib/notifications';

// Everything at one branch that needs attention right now — the bell in the header.
//
//   GET /api/v1/notifications?branchId=BR-1
//
// Worked out fresh on every call from the live data (nothing is stored), so it
// can never be out of date or "stuck": fix the problem and the alert is gone.
export async function GET(request: NextRequest) {
  try {
    const auth = getAuthPayload(request);
    if (isAuthError(auth)) return auth;

    const branchId = request.nextUrl.searchParams.get('branchId');
    if (!branchId) throw new PharmacyServiceError('branchId query parameter is required');
    if (!(await canAccessBranch(db, auth, branchId))) {
      throw new PharmacyServiceError("You do not have access to this branch's data");
    }

    const [batches, transfers, purchaseOrders] = await Promise.all([
      db.productBatch.findMany({
        where: { branchId, product: { companyId: auth.companyId } },
        select: {
          productId: true,
          batchNumber: true,
          quantityInStock: true,
          expiryDate: true,
          product: { select: { brandName: true, reorderLevel: true } },
        },
      }),
      db.interBranchTransfer.findMany({
        where: {
          status: { in: ['REQUESTED', 'DISPATCHED'] },
          OR: [{ sourceBranchId: branchId }, { destinationBranchId: branchId }],
        },
        select: { status: true, requestedQty: true, approvedQty: true, sourceBranchId: true, destinationBranchId: true, product: { select: { brandName: true } } },
      }),
      db.purchaseOrder.findMany({
        where: { branchId, status: { in: ['SUBMITTED', 'ORDERED'] } },
        select: { poNumber: true, status: true, expectedDeliveryDate: true, supplier: { select: { name: true } } },
      }),
    ]);

    // Products that have ever been stocked here are the ones worth reordering;
    // a catalogue item this branch never carried is not "out of stock".
    const products = new Map<number, { productId: number; productName: string; reorderLevel: number }>();
    for (const b of batches) {
      products.set(b.productId, { productId: b.productId, productName: b.product.brandName, reorderLevel: b.product.reorderLevel });
    }

    const alerts = buildAlerts({
      now: new Date(),
      batches: batches.map((b) => ({
        productId: b.productId,
        productName: b.product.brandName,
        batchNumber: b.batchNumber,
        quantity: b.quantityInStock,
        expiryDate: b.expiryDate,
      })),
      products: [...products.values()],
      transfers: transfers.map((t) => ({
        productName: t.product.brandName,
        quantity: t.status === 'DISPATCHED' && t.approvedQty > 0 ? t.approvedQty : t.requestedQty,
        status: t.status,
        direction: t.destinationBranchId === branchId ? 'incoming' : 'outgoing',
      })),
      purchaseOrders: purchaseOrders.map((po) => ({
        poNumber: po.poNumber,
        supplierName: po.supplier.name,
        status: po.status,
        expectedDeliveryDate: po.expectedDeliveryDate,
      })),
      canApprovePurchaseOrders: auth.roleName === 'ADMIN' || auth.roleName === 'MANAGER',
    });

    return NextResponse.json({
      branchId,
      alerts,
      criticalCount: alerts.filter((a) => a.severity === 'critical').length,
      totalCount: alerts.length,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
