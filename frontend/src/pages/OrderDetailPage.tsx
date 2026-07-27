import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import * as api from '../lib/api';
import { apiErrorMessage } from '../lib/api';
import { ErrorBanner, Spinner } from '../components/Feedback';
import { StatusBadge } from '../components/StatusBadge';
import { PipelineStep, type StepState } from '../components/Pipeline';
import type { OrderStatus } from '../lib/types';

const TERMINAL = new Set<OrderStatus>(['DELIVERED', 'CANCELLED']);

// Which manual PATCH /orders/:id/status advances the demo forward from
// a given state — mirrors order-service's own state machine
// (src/services/order.service.ts). PENDING -> CONFIRMED and
// CONFIRMED -> CANCELLED both happen automatically via the saga
// (driver.assigned / payment.refunded), so there's no manual button for
// those transitions here — only the steps nothing in this system's saga
// ever advances on its own (there's no restaurant/driver app in this
// project yet) get one.
const NEXT_STATUS: Partial<Record<OrderStatus, { label: string; status: OrderStatus }>> = {
  CONFIRMED: { label: 'Mark as preparing', status: 'PREPARING' },
  PREPARING: { label: 'Mark out for delivery', status: 'OUT_FOR_DELIVERY' },
  OUT_FOR_DELIVERY: { label: 'Mark delivered', status: 'DELIVERED' },
};

export function OrderDetailPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const queryClient = useQueryClient();

  const orderQuery = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => api.getOrder(orderId!),
    enabled: !!orderId,
    refetchInterval: (query) => (query.state.data && TERMINAL.has(query.state.data.status) ? false : 2000),
  });

  const isTerminal = orderQuery.data ? TERMINAL.has(orderQuery.data.status) : false;

  const paymentQuery = useQuery({
    queryKey: ['payment', orderId],
    queryFn: () => api.getTransaction(orderId!),
    enabled: !!orderId,
    refetchInterval: isTerminal ? false : 2000,
  });

  const assignmentQuery = useQuery({
    queryKey: ['assignment', orderId],
    queryFn: () => api.getAssignment(orderId!),
    enabled: !!orderId,
    refetchInterval: isTerminal ? false : 2000,
  });

  const advanceStatus = useMutation({
    mutationFn: (status: OrderStatus) => api.updateOrderStatus(orderId!, status),
    onSuccess: (order) => queryClient.setQueryData(['order', orderId], order),
  });

  if (orderQuery.isPending) return <Spinner />;
  if (orderQuery.error) return <ErrorBanner message={apiErrorMessage(orderQuery.error)} />;

  const order = orderQuery.data!;
  const transaction = paymentQuery.data;
  const assignment = assignmentQuery.data;
  const cancelled = order.status === 'CANCELLED';

  const paymentState: StepState = cancelled && !transaction ? 'failed' : transaction ? 'done' : 'active';
  const assignmentState: StepState = cancelled
    ? transaction
      ? 'failed'
      : 'pending'
    : assignment
      ? 'done'
      : transaction
        ? 'active'
        : 'pending';
  const preparingState: StepState = cancelled
    ? 'pending'
    : ['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)
      ? 'done'
      : order.status === 'CONFIRMED'
        ? 'active'
        : 'pending';
  const deliveryState: StepState = cancelled
    ? 'pending'
    : order.status === 'DELIVERED'
      ? 'done'
      : order.status === 'OUT_FOR_DELIVERY'
        ? 'active'
        : 'pending';

  const next = NEXT_STATUS[order.status];

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <Link to="/orders" className="text-sm text-neutral-500 hover:text-neutral-300">
        ← My orders
      </Link>

      <div className="mt-3 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-white">Order</h1>
          <p className="font-mono text-xs text-neutral-500">{order.id}</p>
        </div>
        <StatusBadge status={order.status} />
      </div>

      <div className="mt-8 grid grid-cols-1 gap-8 md:grid-cols-[1fr_320px]">
        <div>
          <h2 className="mb-4 text-sm font-medium uppercase tracking-wide text-neutral-500">Saga pipeline</h2>

          <PipelineStep title="Order placed" state="done" detail={new Date(order.createdAt).toLocaleString()} />
          <PipelineStep
            title="Payment"
            state={paymentState}
            detail={
              transaction
                ? `${transaction.status} · $${Number(transaction.amount).toFixed(2)} ${transaction.currency}`
                : cancelled
                  ? 'Never charged'
                  : 'Waiting for payment-service…'
            }
          />
          <PipelineStep
            title="Driver assigned"
            state={assignmentState}
            detail={
              assignment
                ? `Driver ${assignment.driver_id.slice(0, 8)}… · ${assignment.status}`
                : cancelled
                  ? transaction
                    ? 'No driver available — payment refunded'
                    : undefined
                  : 'Waiting for driver-matching-service…'
            }
          />
          <PipelineStep title="Preparing" state={preparingState} />
          <PipelineStep
            title={order.status === 'DELIVERED' ? 'Delivered' : 'Out for delivery'}
            state={deliveryState}
            isLast
          />

          {cancelled && (
            <div className="mt-2">
              <ErrorBanner message="This order was cancelled — driver-matching-service couldn't find an available driver, so payment-service issued a refund." />
            </div>
          )}

          {next && (
            <button
              onClick={() => advanceStatus.mutate(next.status)}
              disabled={advanceStatus.isPending}
              className="mt-2 rounded-md border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white transition hover:border-orange-500/40 disabled:opacity-50"
            >
              {advanceStatus.isPending ? 'Updating…' : next.label}
            </button>
          )}
          {advanceStatus.error && (
            <div className="mt-3">
              <ErrorBanner message={apiErrorMessage(advanceStatus.error)} />
            </div>
          )}
        </div>

        <div>
          <h2 className="mb-4 text-sm font-medium uppercase tracking-wide text-neutral-500">Items</h2>
          <div className="divide-y divide-white/5 rounded-xl border border-white/10 bg-white/5">
            {order.items.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="text-neutral-300">
                  {item.quantity}× {item.nameSnapshot}
                </span>
                <span className="text-neutral-400">${Number(item.priceSnapshot).toFixed(2)}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between px-1 text-sm">
            <span className="text-neutral-400">Total</span>
            <span className="font-semibold text-white">${Number(order.totalAmount).toFixed(2)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
