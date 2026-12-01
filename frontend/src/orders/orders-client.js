import { api } from '../api.js';

export function ordersPath(base, { status, completed } = {}) {
  const params = new URLSearchParams();
  if (status && status !== 'All') params.set('status', status);
  if (completed !== undefined) params.set('completed', String(completed));
  return base + (params.size ? `?${params}` : '');
}

export function createOrdersClient(request = api) {
  return {
    listOrders: (filter, options) =>
      request(ordersPath('/orders', filter), options),
    getOrder: (id, options) =>
      request(`/orders/${encodeURIComponent(id)}`, options),
    listDeliveries: (filter, options) =>
      request(ordersPath('/manager/deliveries', filter), options),
  };
}

export const { listOrders, getOrder, listDeliveries } = createOrdersClient();
