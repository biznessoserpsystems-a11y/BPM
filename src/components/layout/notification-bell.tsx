'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertOctagon, AlertTriangle, Bell, CheckCircle2, Info, RefreshCw } from 'lucide-react';
import { usePharmacyStore } from '@/lib/store';
import { fetchJson } from '@/lib/fetch-json';
import { useModuleAccess } from '@/hooks/use-module-access';
import type { Alert, Severity } from '@/lib/notifications';
import { backupAlerts, type BackupHealth } from '@/lib/backup-health';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

interface NotificationsResponse {
  alerts: Alert[];
  criticalCount: number;
  totalCount: number;
}

const STYLE: Record<Severity, { icon: typeof Info; box: string; icon_: string }> = {
  critical: { icon: AlertOctagon, box: 'border-rose-200 bg-rose-50/70', icon_: 'text-rose-600' },
  warning: { icon: AlertTriangle, box: 'border-amber-200 bg-amber-50/70', icon_: 'text-amber-600' },
  info: { icon: Info, box: 'border-sky-200 bg-sky-50/70', icon_: 'text-sky-600' },
};

/**
 * The bell in the header: expired and expiring stock, products to reorder,
 * transfers and purchase orders waiting on someone. It is worked out live for
 * the selected branch, refreshes every few minutes, and an alert disappears as
 * soon as the problem is dealt with. Clicking one opens the screen that fixes it.
 */
export function NotificationBell() {
  const { selectedBranchId, setView, user } = usePharmacyStore();
  const isAdmin = user?.roleName === 'ADMIN';
  const { canView } = useModuleAccess();
  const [open, setOpen] = useState(false);

  const { data, isFetching, refetch } = useQuery<NotificationsResponse>({
    queryKey: ['notifications', selectedBranchId],
    queryFn: () => fetchJson<NotificationsResponse>(`/api/v1/notifications?branchId=${selectedBranchId}`),
    enabled: !!selectedBranchId,
    refetchInterval: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
  });

  // Admins also hear about the server's own health: failed or out-of-date
  // backups, a nearly full disk. (Nothing is returned off the server bundle.)
  const { data: backup } = useQuery<{ enabled: boolean; health?: BackupHealth }>({
    queryKey: ['backup-status'],
    queryFn: () => fetchJson<{ enabled: boolean; health?: BackupHealth }>('/api/v1/system/backup-status'),
    enabled: isAdmin,
    refetchInterval: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const systemAlerts = backup?.enabled && backup.health ? backupAlerts(backup.health) : [];

  // Only what this person can actually open (Portal Access can hide a module).
  const alerts = [...systemAlerts, ...(data?.alerts ?? [])]
    .filter((a) => canView(a.view))
    .sort((a, b) => ({ critical: 0, warning: 1, info: 2 })[a.severity] - ({ critical: 0, warning: 1, info: 2 })[b.severity]);
  const critical = alerts.filter((a) => a.severity === 'critical').length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative h-8 w-8 text-muted-foreground" title="Notifications" aria-label={`Notifications${alerts.length ? `, ${alerts.length} need attention` : ''}`}>
          <Bell className="h-4 w-4" />
          {alerts.length > 0 && (
            <span className={cn('absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white', critical > 0 ? 'bg-rose-600' : 'bg-amber-500')}>
              {alerts.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <div>
            <p className="text-sm font-semibold">Needs attention</p>
            <p className="text-[11px] text-muted-foreground">{alerts.length === 0 ? 'Nothing right now' : `${alerts.length} item${alerts.length === 1 ? '' : 's'}${critical ? ` · ${critical} urgent` : ''}`}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => refetch()} title="Refresh" aria-label="Refresh notifications">
            <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
          </Button>
        </div>
        <ScrollArea className="max-h-[26rem]">
          {alerts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
              <CheckCircle2 className="h-6 w-6 text-brand-600" />
              All clear — no expiry, stock or approval issues.
            </div>
          ) : (
            <ul className="space-y-2 p-2">
              {alerts.map((a) => {
                const s = STYLE[a.severity];
                const Icon = s.icon;
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      className={cn('w-full rounded-lg border p-2.5 text-left transition-colors hover:brightness-95', s.box)}
                      onClick={() => {
                        setView(a.view);
                        setOpen(false);
                      }}
                    >
                      <div className="flex items-start gap-2">
                        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', s.icon_)} />
                        <div className="min-w-0">
                          <p className="text-sm font-medium leading-snug">{a.title}</p>
                          <p className="text-[11px] text-muted-foreground">{a.detail}</p>
                          <ul className="mt-1.5 space-y-0.5">
                            {a.items.map((line) => (
                              <li key={line} className="truncate text-[11px] text-foreground/80">• {line}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
